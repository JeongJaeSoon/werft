import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  SessionId,
  WaitHeldReason,
  WaitId,
} from "@werft-ai/contracts";
import type { DueWait, WaitReading } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresRetiredPushes } from "../action/retired-pushes.ts";
import { dbNow } from "../db-clock.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import {
  createPostgresAgentBudgetStore,
  createPostgresSessionShareStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentCallerLimits,
  agents,
  agentUsage,
  memberships,
  pendingRequests,
  providerRefusals,
  sessionCleanups,
  sessions,
  turns,
} from "../schema.ts";
import { createPostgresSessionCleanup } from "../sessions/cleanup-sweep.ts";
import { standingRefusals } from "../sessions/standing-refusals.ts";
import { slackSessionCleanupNotices } from "../surface/session-cleanup-notice.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { idOf } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import {
  armedWait,
  askedPush,
  checksSeen,
  endTurn,
  pushNotMade,
  requestedPush,
  setWaitBudget,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitPastEnd,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { getWait, moveWait, type SessionWait } from "./wait-store.ts";

/**
 * A wait armed in a session, from the read of GitHub that is due to the turn
 * the server queues for it: once for one thing that happened, never for
 * someone who could not ask now, and not lost when a pass stops partway.
 */

const LEASE_MS = 120_000;
const NOTHING = { woken: 0, held: 0, ended: 0, waiting: 0, failed: 0 };

const MERGE = {
  kind: "pr_merged" as const,
  repositoryId: "acme/api",
  pullRequestNumber: 412,
};
const mergeSeen: WaitReading = {
  kind: "happened",
  seen: { kind: "pr_merged", pullRequestNumber: 412 },
  facts: { merged: true },
  baseline: {},
  ignored: [],
};

let client: PGlite;
let db: Database;
let world: WaitWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const claim = () =>
  createPostgresWaitReadStore(db).claimDue({ limit: 10, leaseMs: LEASE_MS });

async function claimed(id: WaitId): Promise<DueWait> {
  const due = (await claim()).find((wait) => wait.id === id);
  if (due === undefined) throw new Error("the wait is not due");
  return due;
}

/** Reads the wait, which saw `reading`. */
async function read(id: WaitId, reading: WaitReading = checksSeen()) {
  await waitDue(db, id);
  await createPostgresWaitReadStore(db).record(await claimed(id), reading);
}

const errors: unknown[] = [];
const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => errors.push(error));

async function waitOf(id: WaitId) {
  const wait = await getWait(db, world.workspaceId, id);
  if (wait === null) throw new Error("the wait is not there");
  return wait;
}

/** The wait's events, oldest first: how each ended. */
const eventsOf = async (id: WaitId) =>
  (
    await createPostgresInboundEventStore(db).listOfWaits(
      world.workspaceId,
      [id],
      50,
    )
  )
    .reverse()
    .map(({ state, reason }) => (reason === null ? state : reason));

const lastTurn = async (sessionId = world.sessionId) => {
  const turn = (await turnsOf(db, sessionId)).at(-1);
  if (turn === undefined) throw new Error("the session has no turn");
  return turn;
};
const endLastTurn = async (
  status: Parameters<typeof endTurn>[3],
  reason?: string,
) =>
  endTurn(
    db,
    world.sessionId,
    (await lastTurn()).sequence,
    status,
    reason ?? null,
  );

/** The woken turn arms the wait again and ends. */
async function armedAgain(id: WaitId) {
  const { sequence } = await lastTurn();
  await armedWait(db, world, {
    byWokenTurn: true,
    place: { sessionId: world.sessionId, armedTurnSequence: sequence },
  });
  await endLastTurn("completed");
  expect((await waitOf(id)).state).toBe("waiting");
}

/** An owner sets the agent's budget to one that takes its own work. */
async function raiseBudget({ asker, workspaceId, agentId }: WaitWorld) {
  const set = await createPostgresAgentBudgetStore(db).set({
    principal: asker,
    workspaceId,
    agentId,
    limit: { costUsd: 10 },
    receiptId: randomUUID(),
    agentAdmins: false,
  });
  expect(set.outcome).toBe("set");
}

const setAgent = (status: "active" | "paused") =>
  db.update(agents).set({ status }).where(eq(agents.id, world.agentId));
const stopWorkspace = (stopped: boolean) =>
  db.execute(sql`
    UPDATE workspaces
    SET settings = settings || jsonb_build_object('kill_switch', ${stopped}::boolean)
    WHERE id = ${world.workspaceId}::uuid`);
const leaveWorkspace = () =>
  db
    .delete(memberships)
    .where(
      and(
        eq(memberships.workspaceId, world.workspaceId),
        eq(memberships.userId, idOf(world.asker)),
      ),
    );

describe("waking", () => {
  test("a wait whose checks finished queues one turn that carries its asker's request on", async () => {
    const id = await armedWait(db, world);
    await read(id, checksSeen(["lint"]));
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });

    const [first, woken, ...more] = await turnsOf(db, world.sessionId);
    expect(more).toEqual([]);
    expect(woken).toMatchObject({
      sequence: 2,
      status: "queued",
      requesterKind: "agent",
      requesterId: world.agentId,
      sentByPerson: false,
      requesterAuth: {
        method: "wait",
        wait_id: id,
        root: {
          requester_kind: "user",
          requester_id: first?.requesterId,
        },
        carried_from: { turn: "1", reason: "wait" },
      },
    });
    expect(woken?.message).toContain("lint");
    expect(woken?.message).toContain("fix what the checks say");
    expect(woken?.message).not.toContain("failure_shape");
    expect(await waitOf(id)).toMatchObject({ state: "waking", wakeCount: 1 });
    const { open, ended } = await createPostgresInboundEventStore(db).ofWait(
      world.workspaceId,
      id,
    );
    expect({ open, ended }).toEqual({ open: null, ended: 1 });
    const [queued] = await db
      .select()
      .from(schema.unassignedSessions)
      .where(eq(schema.unassignedSessions.sessionId, world.sessionId));
    expect(queued).toBeDefined();

    // Nothing more comes of the same thing while its turn has not ended.
    expect(await wake()).toEqual(NOTHING);
    expect(await claim()).toEqual([]);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
  });

  test("a woken turn that ends without arming again is the wait's end", async () => {
    const id = await armedWait(db, world);
    await read(id);
    await wake();
    await endLastTurn("completed");
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect(await waitOf(id)).toMatchObject({
      state: "ended",
      endReason: "done",
    });
  });

  test("one armed again waits on, and the same commit's checks are a new event", async () => {
    const id = await armedWait(db, world);
    const seen = checksSeen();
    await read(id, seen);
    await wake();
    await armedAgain(id);
    expect(await wake()).toEqual(NOTHING);
    await read(id, seen);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await eventsOf(id)).toEqual(["delivered", "delivered"]);
    expect((await lastTurn()).requesterAuth).toMatchObject({
      root: { requester_kind: "user", requester_id: idOf(world.asker) },
      carried_from: { turn: "2", reason: "wait" },
    });
  });

  test("a call a person refused stays refused in the turns a wait wakes, until a person writes", async () => {
    const start = Date.now() - 60_000;
    /** The last turn, handed to its worker that many seconds in. */
    const handedOver = async (seconds: number) => {
      const turn = await lastTurn();
      await db
        .update(turns)
        .set({ deliveryStartedAt: new Date(start + seconds * 1_000) })
        .where(eq(turns.id, turn.id));
      return turn;
    };
    const asked = await handedOver(0);
    await db
      .update(turns)
      .set({ sentByPerson: true })
      .where(eq(turns.id, asked.id));
    const inputHash = "c".repeat(64);
    await db.insert(pendingRequests).values({
      requestId: `req_${randomUUID()}`,
      sessionId: world.sessionId,
      turnId: asked.id,
      attemptId: "a1",
      kind: "permission",
      payload: {
        kind: "permission",
        tool: "Bash",
        input: {},
        classifier: { verdict: "blocked", reason: "risky" },
      },
      inputHash,
      expiresAt: new Date(start + 3_600_000),
      answer: { kind: "permission", decision: "deny" },
      answeredAt: new Date(start + 1_000),
    });
    const refused = [{ input_hash: inputHash, outcome: "denied" as const }];

    const id = await armedWait(db, world);
    for (const seconds of [10, 20]) {
      await read(id);
      expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
      const woken = await handedOver(seconds);
      expect(woken.requesterAuth).toMatchObject({ method: "wait" });
      expect(await standingRefusals(db, woken)).toEqual(refused);
      await armedAgain(id);
    }

    await sendInput(db, world.asker, world.sessionId, "go ahead now");
    const written = await lastTurn();
    await db
      .update(turns)
      .set({ sentByPerson: true })
      .where(eq(turns.id, written.id));
    expect(await standingRefusals(db, await handedOver(30))).toBeUndefined();
  });

  test("two waits of one session wake one turn at a time", async () => {
    const first = await armedWait(db, world);
    const second = await armedWait(db, world, { target: MERGE });
    await read(first);
    await read(second, mergeSeen);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await wake()).toEqual(NOTHING);
    await endLastTurn("completed");
    await wake();
    expect((await waitOf(first)).state).toBe("ended");
    expect((await waitOf(second)).state).toBe("waking");
  });
});

test("a session's wait for a Slack reply is not read from GitHub", async () => {
  await armedWait(db, world, {
    target: { kind: "slack_reply", slackThreadKey: "A1:C1:1700000000.1" },
  });
  expect(await claim()).toEqual([]);
});

test("work moved to a code channel waits on for an asker who is only in the channel it came from", async () => {
  const conversation = randomUUID();
  await client.exec("SET session_replication_role = replica");
  await db.execute(sql`
    INSERT INTO code_channels (id, workspace_id, agent_id, session_id,
      installation_id, origin_link_id, origin_channel_id, origin_thread_ts,
      origin_private, requested_slack_user_id, locale, state, channel_id,
      conversation_id, link_id, opened_at)
    VALUES (${randomUUID()}, ${world.workspaceId}, ${world.agentId},
      ${world.sessionId}, ${randomUUID()}, ${randomUUID()}, 'C0ORIGIN',
      '900.1', true, 'U1', 'en', 'open', 'C0CODE', ${conversation},
      ${randomUUID()}, now())`);
  await client.exec("SET session_replication_role = origin");
  expect(
    await createPostgresSessionShareStore(db).privateChannels(
      world.workspaceId,
      world.sessionId,
    ),
  ).toMatchObject([{ channelId: "C0CODE" }]);
  const id = await armedWait(db, world);
  await waitDue(db, id);
  expect((await claimed(id)).asker?.channelIds).toEqual([]);
});

describe("a pass that stops partway", () => {
  test("a read whose server died is due again after its lease, and its late answer writes nothing", async () => {
    const id = await armedWait(db, world);
    const dead = await claimed(id);
    expect(await claim()).toEqual([]);
    await waitDue(db, id);
    const next = await claimed(id);
    const store = createPostgresWaitReadStore(db);
    await store.record(dead, checksSeen());
    await store.endAskerGone(dead);
    expect(await eventsOf(id)).toEqual([]);
    expect((await waitOf(id)).state).toBe("waiting");
    await store.record(next, checksSeen());
    expect(await eventsOf(id)).toEqual(["received"]);
  });

  test("a wake that fails leaves no turn, wakes the others and is done by the next pass", async () => {
    const id = await armedWait(db, world);
    await read(id);
    const other = { ...world, sessionId: await waitSession(db, world) };
    const fine = await armedWait(db, other);
    await read(fine);
    await db.execute(
      sql.raw(`
        CREATE FUNCTION test_cut_wake() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'the server died'; END $$`),
    );
    await db.execute(
      sql.raw(`
        CREATE TRIGGER test_cut_wake BEFORE UPDATE ON agent_waits FOR EACH ROW
        WHEN (NEW.state = 'waking' AND NEW.id = '${id}')
        EXECUTE FUNCTION test_cut_wake()`),
    );
    errors.length = 0;
    expect(await wake()).toEqual({ ...NOTHING, woken: 1, failed: 1 });
    expect(errors).toHaveLength(1);
    expect((await waitOf(fine)).state).toBe("waking");
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
    expect(await eventsOf(id)).toEqual(["received"]);

    await db.execute(sql.raw("DROP TRIGGER test_cut_wake ON agent_waits"));
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
  });
});

describe("what a read leaves", () => {
  const inMs = (id: WaitId) =>
    waitOf(id).then(
      async ({ nextCheckAt }) =>
        (nextCheckAt?.getTime() ?? 0) - (await dbNow(db)).getTime(),
    );

  test("nothing yet: the next check and the new baseline, and each review it passed over once", async () => {
    const id = await armedWait(db, world);
    const ignored = [
      { reviewId: "9", reason: "not_a_person" as const, facts: {} },
    ];
    const baseline = { submitted_at: 5, review_id: 9 };
    const reading = {
      kind: "not_yet" as const,
      againInMs: 60_000,
      baseline,
      ignored,
    };
    await read(id, reading);
    expect(await inMs(id)).toBeGreaterThan(50_000);
    expect(await inMs(id)).toBeLessThanOrEqual(60_000);
    expect((await waitOf(id)).baseline).toEqual(baseline);
    expect(await eventsOf(id)).toEqual(["not_a_person"]);
    expect(await wake()).toEqual(NOTHING);
  });

  test("no answer: only the next check", async () => {
    const id = await armedWait(db, world, { baseline: { review_id: 7 } });
    await read(id, { kind: "unread", againInMs: 300_000 });
    expect(await inMs(id)).toBeGreaterThan(290_000);
    expect((await waitOf(id)).baseline).toEqual({ review_id: 7 });
    expect(await eventsOf(id)).toEqual([]);
  });
});

describe("a wait an earlier version armed on a push of its session", () => {
  type Push = Awaited<ReturnType<typeof askedPush>>;
  const on = (
    { intentId, branch }: Push,
    pullRequestNumber: number | null = null,
    overrides: Partial<Parameters<typeof armedWait>[2]> = {},
  ) =>
    armedWait(db, world, {
      target: {
        kind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber,
        push: { intentId, branch },
      } as SessionWait["target"],
      ...overrides,
    });
  /** What the pass is to read of the wait, one of a push recorded at once. */
  async function look(id: WaitId) {
    await waitDue(db, id);
    const due = (await claim()).find((wait) => wait.id === id);
    if (due?.look.at === "push") {
      await createPostgresWaitReadStore(db).record(due, due.look.reading);
    }
    return due?.look;
  }
  const opened = (push: Push, prVerifiedNumber: number) =>
    requestedPush(db, push, {
      state: "pushed",
      prState: "opened",
      prVerifiedNumber,
    });

  test("pushed, reserved and waited on in one turn: once open it has its number, and its failed checks wake one turn", async () => {
    const push = await askedPush(db, world.sessionId);
    const id = await on(push);
    const { expiresAt } = await waitOf(id);
    expect((await look(id))?.at).toBe("push");
    const { nextCheckAt } = await waitOf(id);
    const inMs = Number(nextCheckAt) - Number(await dbNow(db));
    expect(inMs).toBeGreaterThan(5_000);
    expect(inMs).toBeLessThanOrEqual(15_000);
    expect(await wake()).toEqual(NOTHING);

    await opened(push, 9);
    expect(await look(id)).toEqual({
      at: "github",
      target: {
        kind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber: 9,
      },
      baseline: {},
      unasked: false,
    });
    expect(await waitOf(id)).toMatchObject({
      target: { pullRequestNumber: 9 },
      expiresAt,
    });
    await read(id, checksSeen(["lint"]));
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect((await lastTurn()).message).toContain("lint");
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
  });

  test("a push that failed wakes one turn that is told why", async () => {
    const push = await askedPush(db, world.sessionId);
    const id = await on(push);
    await requestedPush(db, push, {
      state: "failed",
      pushError: { refusal: "head_moved" },
    });
    await look(id);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await wake()).toEqual(NOTHING);
    const woken = await lastTurn();
    expect(woken.sequence).toBe(2);
    expect(woken.message).toContain('"push_failure":"head_moved"');
  });

  test("one whose push or pull request the update ended wakes a turn that hears so", async () => {
    for (const stands of [
      null,
      { state: "requested" },
      { state: "pushed", prState: "due" },
    ]) {
      world = { ...world, sessionId: await waitSession(db, world) };
      const push = await askedPush(db, world.sessionId);
      if (stands !== null) await requestedPush(db, push, stands);
      const id = await on(push);
      await createPostgresRetiredPushes(db).endWaiting();
      await look(id);
      expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
      expect((await lastTurn()).message).toContain(
        '"push_failure":"server_updated"',
      );
    }
  });

  test("a pull request that will not open wakes it as well, and held for the budget it goes on with the same event", async () => {
    const push = await askedPush(db, world.sessionId);
    const id = await on(push);
    await requestedPush(db, push, { state: "pushed", prState: "failed" });
    await setWaitBudget(db, world, null);
    await look(id);
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    await raiseBudget(world);
    await wake();
    await look(id);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await eventsOf(id)).toEqual(["delivered"]);
  });

  test("the turn that pushes stopped by a person or broken off ends it, and no turn starts by itself", async () => {
    for (const number of [null, 412]) {
      for (const status of ["interrupted", "failed"] as const) {
        world = { ...world, sessionId: await waitSession(db, world) };
        const push = await askedPush(db, world.sessionId);
        const id = await on(push, number);
        await endLastTurn(status);
        await pushNotMade(
          db,
          push,
          "cancelled",
          "turn_ended_without_checkpoint",
        );
        expect(await look(id)).toBeUndefined();
        expect((await waitOf(id)).endReason).toBe("push_cancelled");
        expect(await wake()).toEqual(NOTHING);
        expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
      }
    }
  });

  test("a turn that completed with nothing to push from wakes it", async () => {
    const push = await askedPush(db, world.sessionId);
    const id = await on(push);
    await pushNotMade(db, push, "cancelled", "turn_ended_without_checkpoint");
    await look(id);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
  });

  test("on an open pull request, a failed push is told as that: the old commit's checks are not read", async () => {
    const push = await askedPush(db, world.sessionId);
    const id = await on(push, 412);
    expect(await look(id)).toMatchObject({ at: "push" });
    await requestedPush(db, push, { state: "failed" });
    expect(await look(id)).toMatchObject({
      at: "push",
      reading: { kind: "push_failed", facts: { pull_request_number: 412 } },
    });
    await wake();
    const { message } = await lastTurn();
    expect(message).toContain("did not go through");
    expect(message).not.toContain("checks finished");
  });

  test.each([
    ["the one on the push", 2, 1],
    ["the one on the number", 1, 2],
  ])(
    "two waits that come to one pull request: %s, armed later, stays, and the pass goes on",
    async (_, pushTurn, numberTurn) => {
      await sendInput(db, world.asker, world.sessionId, "go on");
      await endLastTurn("completed");
      const armedIn = (armedTurnSequence: number) => ({
        place: { sessionId: world.sessionId, armedTurnSequence },
      });
      const push = await askedPush(db, world.sessionId);
      const byPush = await on(push, null, armedIn(pushTurn));
      const byNumber = await armedWait(db, world, armedIn(numberTurn));
      const other = await armedWait(db, {
        ...world,
        sessionId: await waitSession(db, world),
      });
      await read(byNumber);
      await opened(push, 412);
      await waitDue(db, byPush);
      await waitDue(db, other);
      const pushStays = pushTurn > numberTurn;
      expect((await claim()).map(({ id }) => id).sort()).toEqual(
        (pushStays ? [byPush, other] : [other]).sort(),
      );
      const [stays, ends] = pushStays ? [byPush, byNumber] : [byNumber, byPush];
      expect(await waitOf(stays)).toMatchObject({
        state: "waiting",
        target: { pullRequestNumber: 412 },
      });
      expect(await waitOf(ends)).toMatchObject({
        state: "ended",
        endReason: "cancelled_by_agent",
        toldAt: null,
      });
      expect(await eventsOf(byNumber)).toEqual([
        pushStays ? "superseded" : "received",
      ]);
    },
  );

  test("its session closing first ends it", async () => {
    const id = await on(await askedPush(db, world.sessionId));
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, world.sessionId));
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(id)).endReason).toBe("place_gone");
  });
});

describe("the four things that stop a wait", () => {
  test("the same checks failing three times hold it, until a person writes", async () => {
    const id = await armedWait(db, world);
    // All on one commit, so only the count of events tells them apart.
    const commit = randomUUID();
    const failing = checksSeen(["lint", "test"], commit);
    for (const _ of [1, 2]) {
      await read(id, failing);
      expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
      await armedAgain(id);
    }
    await read(id, checksSeen(["test", "lint"], commit));
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    expect(await waitOf(id)).toMatchObject({
      state: "held",
      heldReason: "same_failure",
      nextCheckAt: null,
    });
    expect(await turnsOf(db, world.sessionId)).toHaveLength(3);
    expect(await wake()).toEqual(NOTHING);

    await sendInput(db, world.asker, world.sessionId, "I fixed the runner");
    // The person's own turn goes first.
    expect(await wake()).toEqual(NOTHING);
    await endLastTurn("completed");
    expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
    await read(id, failing);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await eventsOf(id)).toEqual([
      "delivered",
      "delivered",
      "superseded",
      "delivered",
    ]);
    expect((await waitOf(id)).failureShapes).toHaveLength(1);
  });

  test("woken turns failing the same way three times hold it too", async () => {
    // A merge says nothing of failures, so only the turns' own count.
    const id = await armedWait(db, world, { target: MERGE });
    for (const _ of [1, 2, 3]) {
      await read(id, mergeSeen);
      expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
      await endLastTurn("failed", "engine_crashed");
      expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
    }
    await read(id, mergeSeen);
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    expect((await waitOf(id)).heldReason).toBe("same_failure");
  });

  test("a budget that takes no more of the agent's work holds it until a person raises it", async () => {
    const id = await armedWait(db, world);
    await setWaitBudget(db, world, null);
    const seen = checksSeen(["lint"]);
    await read(id, seen);
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    const held = await waitOf(id);
    expect(held).toMatchObject({ state: "held", heldReason: "budget" });
    expect(held.nextCheckAt?.getTime()).toBeLessThanOrEqual(
      held.expiresAt.getTime(),
    );
    expect(await eventsOf(id)).toEqual(["received"]);
    expect(await wake()).toEqual(NOTHING);

    // Looked at again when a month starts: still closed, so held on.
    await waitDue(db, id);
    expect(await wake()).toEqual(NOTHING);
    expect((await waitOf(id)).nextCheckAt).toEqual(held.nextCheckAt);

    await raiseBudget(world);
    expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
    // The same thing read again is the same event, going on.
    await read(id, seen);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await eventsOf(id)).toEqual(["delivered"]);
  });

  test("another agent's budget being raised judges none of this one's waits", async () => {
    const id = await armedWait(db, world);
    await setWaitBudget(db, world, null);
    await read(id);
    await wake();
    const { workspaceId } = world;
    const release = await makeFixtureRelease(db, { workspaceId });
    const agentId = (await releaseAgent(db, release)).agentId as AgentId;
    for (const other of [await waitWorld(db), { ...world, agentId }]) {
      await setWaitBudget(db, other, null);
      await raiseBudget(other);
      expect((await waitOf(id)).nextCheckAt?.getTime()).toBeGreaterThan(
        (await dbNow(db)).getTime(),
      );
    }
  });

  test("a budget raised brings forward no wait but those it holds now", async () => {
    const later = new Date((await dbNow(db)).getTime() + 3_600_000);
    const heldFor = async (
      reason: WaitHeldReason,
      pullRequestNumber: number,
    ) => {
      const id = await armedWait(db, world, {
        target: { ...MERGE, pullRequestNumber },
      });
      const move = { to: "held", reason, nextCheckAt: later } as const;
      await moveWait(db, world.workspaceId, id, { ...move, now: later });
      return id;
    };
    const failing = await heldFor("same_failure", 1);
    // Held for the budget once, and waiting again.
    const resumed = await heldFor("budget", 2);
    const goesOn = { to: "waiting", nextCheckAt: later } as const;
    await moveWait(db, world.workspaceId, resumed, goesOn);
    await setWaitBudget(db, world, null);
    await raiseBudget(world);
    for (const id of [failing, resumed]) {
      expect((await waitOf(id)).nextCheckAt).toEqual(later);
    }
  });

  test("its end date ends it, happened or not, held or not", async () => {
    const idle = await armedWait(db, world);
    await waitDue(db, idle);
    await waitPastEnd(db, idle);
    expect(await claim()).toEqual([]);
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(idle)).endReason).toBe("expired");

    const held = await armedWait(db, world);
    await setWaitBudget(db, world, null);
    await read(held);
    await wake();
    await setWaitBudget(db, world, 10);
    await waitPastEnd(db, held);
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(held)).endReason).toBe("expired");
    expect(await eventsOf(held)).toEqual(["expired"]);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
  });
});

describe("a session long unused", () => {
  /** The session's last use is a hundred days ago. */
  async function leftAlone() {
    const days = sql`now() - interval '100 days'`;
    await db.execute(sql`
      UPDATE sessions SET created_at = ${days}, last_turn_at = ${days}`);
    await db.execute(sql`
      UPDATE turns SET status = 'completed', created_at = ${days},
        started_at = ${days}, ended_at = ${days}`);
  }
  /** One run of the cleanup, and where it left the session. */
  async function cleaned() {
    await db.execute(sql`
      UPDATE session_cleanup_sweep SET last_run_at = now() - interval '2 hours'`);
    await createPostgresSessionCleanup(
      db,
      slackSessionCloseParticipation,
      slackSessionCleanupNotices,
    ).apply(30);
    const [row] = await db
      .select({ state: sessionCleanups.state })
      .from(sessionCleanups)
      .where(eq(sessionCleanups.sessionId, world.sessionId));
    return row?.state ?? "none";
  }
  const put = (state: "notified" | "deleted" | "restored") =>
    seedSessionCleanup(db, { ...world, state });

  test("is neither told nor hidden while a wait of it is open, and is told once that ended", async () => {
    await leftAlone();
    const id = await armedWait(db, world);
    expect(await cleaned()).toBe("none");
    await put("notified");
    expect(await cleaned()).toBe("notified");
    await waitPastEnd(db, id);
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect(await cleaned()).toBe("deleted");
  });

  test("woken first, it is in use: the cleanup lets its notice go", async () => {
    await leftAlone();
    await read(await armedWait(db, world));
    await put("notified");
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await cleaned()).not.toBe("deleted");
    expect((await lastTurn()).status).toBe("queued");
  });

  test("hidden first, it is not woken; restored, it is woken at once with what happened meanwhile", async () => {
    const id = await armedWait(db, world);
    await put("deleted");
    await read(id);
    expect(await wake()).toEqual(NOTHING);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
    expect(await eventsOf(id)).toEqual(["received"]);
    await put("restored");
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await eventsOf(id)).toEqual(["delivered"]);
  });

  test("hidden, a wait held for the budget stays held when the budget is raised, and goes on once restored", async () => {
    const id = await armedWait(db, world);
    await setWaitBudget(db, world, null);
    await read(id);
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    await put("deleted");
    await raiseBudget(world);
    expect(await wake()).toEqual(NOTHING);
    await put("restored");
    expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
  });

  test("hidden past the wait's end date, the wait ends and restoring it starts nothing", async () => {
    const id = await armedWait(db, world);
    await read(id);
    await put("deleted");
    await waitPastEnd(db, id);
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(id)).endReason).toBe("expired");
    await put("restored");
    expect(await wake()).toEqual(NOTHING);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
  });
});

describe("a provider that refuses", () => {
  const OTHER = { connectionId: "other-connection", model: "claude-other-9" };
  const HELD = { connectionId: TEST_CONNECTION_ID, model: TEST_MODEL };
  type Call = { connectionId: string; model: string };

  /** No model: the connection's key is refused, for every model of it. */
  const refuses = async (connectionId: string, model?: string) => {
    const now = await dbNow(db);
    await db.insert(providerRefusals).values({
      connectionId,
      model: model ?? "",
      status: model === undefined ? 401 : 403,
      firstRefusedAt: now,
      lastRefusedAt: now,
    });
  };
  /** The agent's settings name another connection and model since. */
  const agentMoved = (of = world) =>
    activatedRelease(
      db,
      of.releaseId,
      { model: OTHER.model },
      { connectionId: OTHER.connectionId },
    );
  const onSession = (set: Partial<typeof sessions.$inferInsert>) =>
    db.update(sessions).set(set).where(eq(sessions.id, world.sessionId));

  test("its connection refused queues no turn and says nothing; the wait goes on once it is over", async () => {
    const id = await armedWait(db, world);
    await read(id);
    await refuses(TEST_CONNECTION_ID);
    for (const _ of [1, 2]) expect((await wake()).woken).toBe(0);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
    expect(await waitOf(id)).toMatchObject({
      state: "waiting",
      heldReason: null,
    });
    expect(await eventsOf(id)).toEqual(["received"]);

    await db.delete(providerRefusals);
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
    expect(await eventsOf(id)).toEqual(["delivered"]);
  });

  test("the same thing read again and again while it is refused wakes the agent once when it is over", async () => {
    const id = await armedWait(db, world);
    const reading = checksSeen(["lint"]);
    await refuses(TEST_CONNECTION_ID);
    for (const _ of [1, 2, 3]) {
      await read(id, reading);
      expect((await wake()).woken).toBe(0);
    }
    expect(await eventsOf(id)).toEqual(["received"]);

    await db.delete(providerRefusals);
    expect((await wake()).woken).toBe(1);
    expect((await wake()).woken).toBe(0);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
    expect(await waitOf(id)).toMatchObject({ state: "waking", wakeCount: 1 });
  });

  test("a wait whose connection stays refused still ends on its date", async () => {
    const id = await armedWait(db, world);
    await read(id);
    await refuses(TEST_CONNECTION_ID);
    await waitPastEnd(db, id);
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(id)).endReason).toBe("expired");
  });

  test("another session's refused connection holds only that one's wake", async () => {
    const other = await waitWorld(db);
    await agentMoved(other);
    for (const at of [world, other]) await read(await armedWait(db, at));
    await refuses(OTHER.connectionId);
    expect((await wake()).woken).toBe(1);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
    expect(await turnsOf(db, other.sessionId)).toHaveLength(1);
  });

  /** Only a refusal of exactly what the next turn calls holds the wake. */
  const callsOnly = async (called: Call, not: Call) => {
    const id = await armedWait(db, world);
    await read(id);
    for (const model of [undefined, called.model]) {
      await refuses(called.connectionId, model);
      expect((await wake()).woken).toBe(0);
      await db.delete(providerRefusals);
    }
    await refuses(called.connectionId, "claude-neither-1");
    if (not.connectionId === called.connectionId) {
      await refuses(not.connectionId, not.model);
    } else {
      await refuses(not.connectionId);
    }
    expect((await wake()).woken).toBe(1);
  };

  test("a session on its agent's settings is judged by its own connection and model", () =>
    callsOnly(HELD, OTHER));

  test("settings the agent has since are judged, for the next turn takes them", async () => {
    await agentMoved();
    await callsOnly(OTHER, HELD);
  });

  test("a model its asker chose stays with the session on the agent's new settings", async () => {
    await onSession(sessionPinColumns("claude-chosen-3"));
    await agentMoved();
    await callsOnly(
      { ...OTHER, model: "claude-chosen-3" },
      { ...OTHER, model: OTHER.model },
    );
  });

  test("a preview session keeps the release it tries", async () => {
    await onSession({ preview: true });
    await agentMoved();
    await callsOnly(HELD, OTHER);
  });

  test("a session that could not take the new settings is judged by those it holds", async () => {
    await onSession({
      releaseUnappliedId: await agentMoved(),
      releaseUnappliedReason: "engine_changed",
    });
    await callsOnly(HELD, OTHER);
  });
});

describe("who and where", () => {
  test("a wait whose asker left the workspace is not read, and wakes nothing read before", async () => {
    const unread = await armedWait(db, world);
    await leaveWorkspace();
    expect(await claim()).toEqual([]);
    expect(await waitOf(unread)).toMatchObject({
      state: "ended",
      endReason: "asker_gone",
    });

    world = await waitWorld(db);
    const seen = await armedWait(db, world);
    await read(seen);
    await leaveWorkspace();
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(seen)).endReason).toBe("asker_gone");
    expect(await eventsOf(seen)).toEqual(["asker_gone"]);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
  });

  test("a caller limit set since on the channel the work was asked in ends a wait a woken turn armed again", async () => {
    await db
      .update(turns)
      .set({ callerChannel: "C0OPS" })
      .where(eq(turns.sessionId, world.sessionId));
    const id = await armedWait(db, world);
    await read(id);
    await wake();
    await armedAgain(id);
    await db
      .insert(agentUsage)
      .values({ agentId: world.agentId, workspaceId: world.workspaceId })
      .onConflictDoNothing();
    await db.insert(agentCallerLimits).values({
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      toolsDeny: ["Bash"],
      targetKind: "channel",
      channelId: "C0OPS",
    });
    await waitDue(db, id);
    expect(await claim()).toEqual([]);
    expect((await waitOf(id)).endReason).toBe("asker_gone");
  });

  test("a due wait tells who asked and the private channels its session sits behind", async () => {
    const id = await armedWait(db, world);
    expect((await claimed(id)).asker).toEqual({
      userId: idOf(world.asker),
      channelIds: [],
    });
  });

  test("nothing is written on a wait named with another workspace", async () => {
    const id = await armedWait(db, world);
    const other = await waitWorld(db);
    const due = { ...(await claimed(id)), workspaceId: other.workspaceId };
    const store = createPostgresWaitReadStore(db);
    await store.record(due, checksSeen());
    await store.endAskerGone(due);
    expect((await waitOf(id)).state).toBe("waiting");
    expect(await eventsOf(id)).toEqual([]);
  });

  test("a closed session's wait ends", async () => {
    const id = await armedWait(db, world);
    await read(id);
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, world.sessionId));
    expect(await wake()).toEqual({ ...NOTHING, ended: 1 });
    expect((await waitOf(id)).endReason).toBe("place_gone");
    expect(await eventsOf(id)).toEqual(["target_ended"]);
  });

  test("a wait of a session stopped on a deleted source ends for that, past its last check or not", async () => {
    const id = await armedWait(db, world);
    const past = await armedWait(db, world, { target: MERGE });
    await db
      .update(sessions)
      .set({ sourceDeletedAt: new Date() })
      .where(eq(sessions.id, world.sessionId));
    await db
      .update(schema.agentWaits)
      .set({
        createdAt: new Date(Date.now() - 2_000),
        expiresAt: new Date(Date.now() - 1_000),
      })
      .where(eq(schema.agentWaits.id, past));
    expect(await wake()).toEqual({ ...NOTHING, ended: 2 });
    expect((await waitOf(id)).endReason).toBe("place_gone");
    expect((await waitOf(past)).endReason).toBe("place_gone");
  });

  test.each([
    ["the agent paused", () => setAgent("paused"), () => setAgent("active")],
    [
      "the workspace stopped",
      () => stopWorkspace(true),
      () => stopWorkspace(false),
    ],
  ])(
    "%s: a wait armed before is neither read nor woken, and is both once it runs again",
    async (_, stop, release) => {
      const seen = await armedWait(db, world);
      await read(seen);
      const unread = await armedWait(db, world, { target: MERGE });
      await stop();
      expect(await claim()).toEqual([]);
      expect(await wake()).toEqual(NOTHING);
      expect((await waitOf(unread)).state).toBe("waiting");

      await release();
      expect((await claim()).map((wait) => wait.id)).toEqual([unread]);
      expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    },
  );

  test.each([
    ["the agent pausing", "UPDATE agents SET status = 'paused'"],
    [
      "the workspace stopping",
      `UPDATE workspaces SET settings = settings || '{"kill_switch": true}'`,
    ],
  ])("%s while a pass goes on wakes no more in it", async (_, stop) => {
    const first = await armedWait(db, world);
    await read(first);
    const next = await armedWait(db, {
      ...world,
      sessionId: await waitSession(db, world),
    });
    await read(next);
    await db.execute(
      sql.raw(`
        CREATE FUNCTION test_stop() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN ${stop}; RETURN NEW; END $$`),
    );
    await db.execute(
      sql.raw(`
        CREATE TRIGGER test_stop AFTER UPDATE ON agent_waits FOR EACH ROW
        WHEN (NEW.state = 'waking') EXECUTE FUNCTION test_stop()`),
    );
    expect(await wake()).toEqual({ ...NOTHING, woken: 1 });
    const states = [await waitOf(first), await waitOf(next)];
    expect(states.map(({ state }) => state).sort()).toEqual([
      "waiting",
      "waking",
    ]);
  });

  test.each([
    ["a turn cut off", () => endLastTurn("interrupted")],
    ["a turn of unknown outcome", () => endLastTurn("outcome_unknown")],
    [
      "a person having taken it over",
      () =>
        db
          .update(sessions)
          .set({ takeoverRequiredAt: new Date() })
          .where(eq(sessions.id, world.sessionId)),
    ],
  ])(
    "%s holds the wait, and a person carrying on has it judged again",
    async (_, stop) => {
      const id = await armedWait(db, world);
      await read(id);
      await stop();
      expect(await wake()).toEqual({ ...NOTHING, held: 1 });
      expect((await waitOf(id)).heldReason).toBe("work_stopped");
      expect(await wake()).toEqual(NOTHING);

      await db
        .update(sessions)
        .set({ takeoverRequiredAt: null })
        .where(eq(sessions.id, world.sessionId));
      await sendInput(db, world.asker, world.sessionId, "carry on");
      expect(await wake()).toEqual(NOTHING);
      await endLastTurn("completed");
      expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
    },
  );

  test("a turn that waits for a person's answer holds the wait until it is answered", async () => {
    const id = await armedWait(db, world);
    await read(id);
    await sendInput(db, world.asker, world.sessionId, "do this");
    await endLastTurn("needs_input");
    expect(await wake()).toEqual({ ...NOTHING, held: 1 });
    expect((await waitOf(id)).heldReason).toBe("work_stopped");
    expect(await wake()).toEqual(NOTHING);
    await endLastTurn("completed");
    expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
  });

  test("a woken turn a stop took back or cut off holds the wait", async () => {
    for (const [status, reason] of [
      ["cancelled", "stop_requested"],
      ["interrupted", "error_during_execution"],
      ["outcome_unknown", null],
    ] as const) {
      const sessionId: SessionId = await waitSession(db, world);
      world = { ...world, sessionId };
      const id = await armedWait(db, world);
      await read(id);
      await wake();
      await endLastTurn(status, reason ?? undefined);
      expect(await wake()).toEqual({ ...NOTHING, held: 1 });
      expect((await waitOf(id)).heldReason).toBe("work_stopped");
      expect(await wake()).toEqual(NOTHING);
    }
  });
});
