import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type RegisterPendingRequest,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  type Caller,
  createAuthorizationPolicy,
  createPendingRequestService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresManagingTeamStore,
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  expireParkedGroups,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  events,
  pendingRequests,
  receipts,
  sessions,
  slackOutbox,
  turnContinuations,
  turns,
} from "../schema.ts";
import {
  answerAs,
  PERMISSION,
  QUESTION,
  seenBy,
} from "../testing/asking-session.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import {
  acting,
  idOf,
  joinTeam,
  newTeam,
  newWorkspaceAdmin,
  person,
} from "../testing/people.ts";
import { databasePolicy } from "../testing/policy.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession } from "../testing/sessions.ts";
import { sampleAppSessionCatalog } from "../testing/spec-pins.ts";
import { parkDueRequests } from "./timed-park.ts";

// A change of an agent's managing team cancels what its sessions wait on a
// person for. The sessions go on.

const CANCELLED = "managing_team_changed";
const PASS = { limit: 100, dryRun: false };

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

/** A session whose turn asks, and a team its agent can be handed to. */
async function asking() {
  const owner = await newWorkspaceAdmin(db);
  const gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    authorization: createAuthorizationPolicy(),
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
      timedPark: async () => ({
        parkAfterMs: 300_000,
        parkedTtlMs: 604_800_000,
      }),
    },
  });
  const worker = await claimedSession(db, gateway, owner);
  await seenBy(db, worker.sessionId, owner);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const scope = { ...worker.scope, turn_id: next.input.turn_id };
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, worker.sessionId));
  if (!release) throw new Error("no agent");
  const { agentId } = release;
  const team = await newTeam(db, owner);
  const newcomer = await person(db, owner.ownerId, "member");
  await joinTeam(db, owner, team, newcomer);

  const ask = async (request: RegisterPendingRequest["request"]) => {
    const requestId = `req_${randomUUID()}`;
    await gateway.registerPending(worker.principal, {
      ...scope,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request,
      checkpoint: {
        revision: 0,
        manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${scope.attempt_id}/${randomUUID().replaceAll("-", "")}/manifest.json`,
        manifest_sha256: "c".repeat(64),
        answers_through: 0,
      },
      timed_park: true,
    });
    return requestId;
  };
  return {
    ...worker,
    owner,
    newcomer,
    agentId,
    ask,
    /** The clock parks the turn, and its worker is gone. */
    async park(requestId: string) {
      await db
        .update(pendingRequests)
        .set({ parkAt: new Date(Date.now() - 1_000) })
        .where(eq(pendingRequests.requestId, requestId));
      await parkDueRequests(db, PASS);
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: worker.executionId,
        now: new Date(),
      });
      expect((await row(requestId)).parkedAt).not.toBeNull();
    },
    async change() {
      const receiptId = randomUUID();
      const result = await createPostgresManagingTeamStore(db).set({
        actor: acting(owner),
        receiptId,
        agentId,
        teamId: team,
        keep: {},
      });
      if (result.outcome !== "set") throw new Error(result.outcome);
      const [receipt] = await db
        .select({ result: receipts.result })
        .from(receipts)
        .where(eq(receipts.id, receiptId));
      return (receipt?.result as { cancelled_requests: number })
        .cancelled_requests;
    },
    poll: (settled: string[] = []) =>
      gateway.pendingControl(worker.principal, {
        ...scope,
        answers_after: 0,
        settled: settled.map((request_id) => ({
          request_id,
          outcome: "cancelled" as const,
        })) as never,
      }),
  };
}

async function row(requestId: string) {
  const [found] = await db
    .select()
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  if (!found) throw new Error("no row");
  return found;
}

const answer = (by: Caller, sessionId: string, requestId: string) =>
  answerAs(db, by, sessionId, {
    request_id: requestId,
    kind: "permission",
    decision: "allow",
  });

const stagesOf = async (sessionId: string) =>
  (
    await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.sessionId, sessionId),
          sql`${events.payload} ->> 'subtype' = 'input_wait'`,
        ),
      )
      .orderBy(asc(events.id))
  ).map(({ payload }) => {
    const data = payload as { stage: string; request_ids: string[] };
    return [data.stage, data.request_ids];
  });

const listed = async (by: Caller, sessionId: string) => {
  const list = await createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  }).listPendingRequests(by, sessionId);
  return {
    open: list.items.map((item) => item.request_id),
    cancelled: (list.cancelled ?? []).map((item) => [
      item.request_id,
      item.closed_reason,
      item.answerable,
    ]),
  };
};

describe("a request of a running turn", () => {
  test("[보안] is cancelled: it takes no answer, its worker is told until it settles it, and the turn goes on", async () => {
    const turn = await asking();
    const requestId = await turn.ask(PERMISSION);
    expect((await turn.poll()).cancelled).toBeUndefined();
    expect(await turn.change()).toBe(1);

    expect(await answer(turn.owner, turn.sessionId, requestId)).toBe(
      `REQUEST_EXPIRED:${CANCELLED}`,
    );
    const told = await turn.poll();
    expect(told.cancelled).toEqual([
      {
        request_id: requestId,
        message: expect.stringContaining("managing team changed"),
      },
    ]);
    // Told again, in case the first answer was lost.
    expect((await turn.poll()).cancelled).toHaveLength(1);
    expect((await turn.poll([requestId])).cancelled).toBeUndefined();
    expect((await row(requestId)).settledAt).not.toBeNull();

    const [session] = await db
      .select({ admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, turn.sessionId));
    const [running] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, turn.sessionId));
    expect([session?.admission, running?.status]).toEqual([
      "active",
      "running",
    ]);
  });

  test("the session shows it cancelled with why, in its list and its events, and its receipt says so", async () => {
    const turn = await asking();
    const requestId = await turn.ask(QUESTION);
    await turn.change();
    expect(await listed(turn.owner, turn.sessionId)).toEqual({
      open: [],
      cancelled: [[requestId, CANCELLED, false]],
    });
    expect(await stagesOf(turn.sessionId)).toEqual([
      ["team_changed", [requestId]],
    ]);
    const answers = await db
      .select({ status: receipts.status, result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.operation, "answer"),
          sql`${receipts.targetRef}->>'request_id' = ${requestId}`,
        ),
      );
    expect(answers).toEqual([
      { status: "failed", result: { reason_code: CANCELLED } },
    ]);
  });

  test("whoever asked is told in the thread, once however many it waited on", async () => {
    const turn = await asking();
    await fixtureSessionThread(db, turn.sessionId);
    await turn.ask(PERMISSION);
    await turn.ask(QUESTION);
    expect(await turn.change()).toBe(2);
    const lines = await db
      .select({ body: slackOutbox.body })
      .from(slackOutbox)
      .where(sql`${slackOutbox.dedupeKey} LIKE 'requests-cancelled:%'`);
    expect(lines).toHaveLength(1);
    const said = JSON.stringify(lines[0]?.body);
    expect(
      Object.values(SLACK_NOTICE_MESSAGES).some((messages) =>
        said.includes(messages.requestsCancelledTeamChanged),
      ),
    ).toBe(true);
  });

  test.each([
    ["up in the thread", "1.5", 0],
    ["never posted", null, 1],
  ] as const)("its card %s: the thread is told %p %p", async (_, ts, told) => {
    const turn = await asking();
    const { linkId } = await fixtureSessionThread(db, turn.sessionId);
    const requestId = await turn.ask(PERMISSION);
    await db.execute(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, thread_ts, session_id,
        session_link_id, body, dedupe_key, status, slack_ts)
      SELECT gen_random_uuid(), l.workspace_id, l.agent_id, a.id,
        l.installation_id, 'input_notice', l.channel_id, l.thread_id,
        l.session_id, l.id, '{"text": "card", "blocks": []}',
        ${`prompt:${linkId}:${requestId}`}, ${ts === null ? "pending" : "sent"},
        ${ts}
      FROM session_links l JOIN slack_apps a ON a.agent_id = l.agent_id
      WHERE l.id = ${linkId}::uuid`);
    await turn.change();
    const lines = await db
      .select({ id: slackOutbox.id })
      .from(slackOutbox)
      .where(
        and(
          eq(slackOutbox.sessionId, turn.sessionId),
          sql`${slackOutbox.dedupeKey} LIKE 'requests-cancelled:%'`,
        ),
      );
    expect(lines).toHaveLength(told);
  });

  test("one answered before the change stands, and a session that waits on nothing is told nothing", async () => {
    const turn = await asking();
    const requestId = await turn.ask(PERMISSION);
    expect(await answer(turn.owner, turn.sessionId, requestId)).toBe("ok");
    expect(await turn.change()).toBe(0);
    const { answers, cancelled } = await turn.poll();
    expect(answers.map((one) => one.answer.request_id)).toEqual([requestId]);
    expect(cancelled).toBeUndefined();
    expect(await stagesOf(turn.sessionId)).toEqual([]);
  });

  test("one asked after the change waits as before, for those who manage the agent now", async () => {
    const turn = await asking();
    await turn.change();
    const requestId = await turn.ask(PERMISSION);
    expect((await turn.poll()).cancelled).toBeUndefined();
    expect(await listed(turn.owner, turn.sessionId)).toEqual({
      open: [requestId],
      cancelled: [],
    });
    expect(await answer(turn.owner, turn.sessionId, requestId)).toBe("ok");
  });
});

describe("a request of a parked turn", () => {
  const continuations = (turnRowId: number) =>
    db
      .select({ message: turns.message })
      .from(turnContinuations)
      .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
      .where(eq(turnContinuations.parkedTurnId, turnRowId));

  test("[보안] is cancelled for good: no answer is taken, and the session stays paused for the next message", async () => {
    const turn = await asking();
    const requestId = await turn.ask(PERMISSION);
    await turn.park(requestId);
    expect(await turn.change()).toBe(1);
    expect(await row(requestId)).toMatchObject({
      settledOutcome: "expired",
      settledReason: CANCELLED,
    });
    expect(await answer(turn.owner, turn.sessionId, requestId)).toBe(
      `REQUEST_EXPIRED:${CANCELLED}`,
    );
    expect(await listed(turn.owner, turn.sessionId)).toEqual({
      open: [],
      cancelled: [[requestId, CANCELLED, false]],
    });
    const [session] = await db
      .select({
        admission: sessions.admissionState,
        reason: sessions.pauseReason,
      })
      .from(sessions)
      .where(eq(sessions.id, turn.sessionId));
    expect(session).toEqual({
      admission: "paused",
      reason: "awaiting_input",
    });
    expect(await continuations((await row(requestId)).turnId)).toEqual([]);
  });

  test("[보안] one that expired and was held for an answer is cancelled too", async () => {
    const turn = await asking();
    const requestId = await turn.ask(PERMISSION);
    await turn.park(requestId);
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, requestId));
    await expireParkedGroups(db, PASS);
    expect((await row(requestId)).settledOutcome).toBe("expired");
    expect(await turn.change()).toBe(1);
    expect(await answer(turn.owner, turn.sessionId, requestId)).toBe(
      `REQUEST_EXPIRED:${CANCELLED}`,
    );
  });

  test("beside one answered already, the turn goes on at once with that answer and the other denied", async () => {
    const turn = await asking();
    const answered = await turn.ask(PERMISSION);
    const open = await turn.ask(PERMISSION);
    await turn.park(answered);
    expect((await row(open)).parkedAt).not.toBeNull();
    expect(await answer(turn.owner, turn.sessionId, answered)).toBe("ok");
    expect(await turn.change()).toBe(1);
    expect((await row(answered)).answer).toMatchObject({ kind: "permission" });
    const [carried, ...more] = await continuations((await row(open)).turnId);
    expect(more).toEqual([]);
    expect(carried?.message).toContain("Your Bash call: allowed.");
    expect(carried?.message).toContain(
      "Your Bash call: the agent's managing team changed before anyone answered, so it is denied.",
    );
  });
});

test("another agent's request is left waiting", async () => {
  const turn = await asking();
  const other = await asking();
  const requestId = await other.ask(PERMISSION);
  await turn.ask(PERMISSION);
  expect(await turn.change()).toBe(1);
  expect((await row(requestId)).resolvedAt).toBeNull();
  expect(idOf(other.owner)).not.toBe(idOf(turn.owner));
});
