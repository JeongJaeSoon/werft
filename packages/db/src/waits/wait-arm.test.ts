import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId, WaitId } from "@werft-ai/contracts";
import type { WaitArmRequest } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAuditLogReader } from "../access-control/audit-events.ts";
import { dbNow } from "../db-clock.ts";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import {
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentWaits,
  catalogRepositories,
  sessionOutcomes,
  sessionPushes,
  turns,
} from "../schema.ts";
import { idOf } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  checksSeen,
  endTurn,
  setWaitBudget,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";
import { cancelWait, getWait } from "./wait-store.ts";

/**
 * A wait as the session's own agent arms and takes it back: for the person
 * the running turn is for, with a budget to go on from, and never past the
 * end date or the count of failures a person's turn left it.
 */

const DAY = 86_400_000;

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

const store = () => createPostgresWaitArmStore(db);

/** Has the session's newest turn run, asked by `as` when given. */
async function running(
  as: Partial<typeof turns.$inferInsert> = {},
  sessionId: SessionId = world.sessionId,
) {
  const attemptId = randomUUID();
  await db
    .update(turns)
    .set({ status: "running", attemptId, ...as })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(
          turns.sequence,
          sql`(SELECT max(sequence) FROM turns WHERE session_id = ${sessionId}::uuid)`,
        ),
      ),
    );
  return { sessionId, attemptId };
}

const request = (
  pullRequestNumber = 412,
  overrides: Partial<WaitArmRequest> = {},
): WaitArmRequest => ({
  id: randomUUID() as WaitId,
  target: { kind: "pr_checks", repositoryId: "web", pullRequestNumber },
  reading: { againInMs: 60_000, baseline: {} },
  note: "fix what the checks say",
  until: null,
  ...overrides,
});

const rows = () => db.select().from(agentWaits).orderBy(agentWaits.createdAt);

async function onlyWait() {
  const [wait, ...more] = await rows();
  expect(more).toEqual([]);
  if (wait === undefined) throw new Error("no wait");
  return wait;
}

/** The wait's checks fail once its turn ended, and the turn it wakes runs. */
async function wokenBy(id: string) {
  const { armedTurnSequence } = await onlyWait();
  if (armedTurnSequence === null) throw new Error("not a session's wait");
  await endTurn(db, world.sessionId, armedTurnSequence, "completed");
  const reads = createPostgresWaitReadStore(db);
  await waitDue(db, id as WaitId);
  const due = (await reads.claimDue({ limit: 10, leaseMs: 120_000 })).find(
    (wait) => wait.id === id,
  );
  if (due === undefined) throw new Error("the wait is not due");
  await reads.record(due, checksSeen(["lint"]));
  const applied = await runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
  expect(applied.woken).toBe(1);
  return running();
}

describe("arming", () => {
  test("a person's turn arms a wait of their own, read again when the reading says, for seven days", async () => {
    const call = await running();
    const before = await dbNow(db);
    const asked = request(412, {
      reading: { againInMs: 60_000, baseline: { review_id: 6 } },
    });
    const outcome = await store().arm(call, asked);
    const wait = await onlyWait();
    expect(wait).toMatchObject({
      id: asked.id,
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sessionId: world.sessionId,
      armedTurnSequence: 1,
      targetKind: "pr_checks",
      repositoryId: "web",
      pullRequestNumber: 412,
      baseline: { review_id: 6 },
      note: "fix what the checks say",
      state: "waiting",
      askedByKind: "user",
      askedById: idOf(world.asker),
    });
    expect(outcome).toEqual({
      outcome: "armed",
      expiresAt: wait.expiresAt,
      asker: {
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        askedBy: { kind: "user", id: idOf(world.asker) },
      },
    });
    expect(wait.expiresAt.getTime() - wait.createdAt.getTime()).toBe(7 * DAY);
    const nextIn = (wait.nextCheckAt?.getTime() ?? 0) - before.getTime();
    expect(nextIn).toBeGreaterThanOrEqual(60_000);
    expect(nextIn).toBeLessThan(120_000);
  });

  test("the audit log says who had which agent wait, and in which session; a refused call leaves nothing", async () => {
    const call = await running();
    const waits = async () =>
      (
        await createPostgresAuditLogReader(db).page(
          world.workspaceId,
          { action: "arm_wait", agent_id: world.agentId },
          undefined,
          10,
        )
      ).items;
    await store().arm(call, request(413, { until: new Date(0) }));
    expect(await waits()).toEqual([]);
    const asked = request();
    await store().arm(call, asked);
    expect(await waits()).toEqual([
      expect.objectContaining({
        actor: {
          principal_kind: "user",
          principal_id: idOf(world.asker),
          user_id: idOf(world.asker),
          agent_id: world.agentId,
        },
        target: { kind: "session", id: world.sessionId },
        outcome: "succeeded",
      }),
    ]);
    const [written] = await db
      .select()
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "arm_wait"));
    expect(written?.result).toEqual({
      agent_id: world.agentId,
      wait_id: asked.id,
      waits_for: "pr_checks",
    });
  });

  test("an end date a person named is taken, and one already past is refused", async () => {
    const call = await running();
    const until = new Date((await dbNow(db)).getTime() + 14 * DAY);
    expect(await store().arm(call, request(412, { until }))).toMatchObject({
      outcome: "armed",
      expiresAt: until,
    });
    expect(
      await store().arm(call, request(413, { until: new Date(0) })),
    ).toEqual({ outcome: "refused", reason: "past_end" });
    expect((await onlyWait()).pullRequestNumber).toBe(412);
  });

  test("only the attempt whose turn is running arms one, in its own session", async () => {
    const call = await running();
    const other = await waitSession(db, world);
    for (const stale of [
      { ...call, attemptId: randomUUID() },
      { ...call, sessionId: other },
      { ...call, sessionId: randomUUID() },
    ]) {
      expect(await store().arm(stale, request())).toEqual({
        outcome: "refused",
        reason: "no_turn",
      });
    }
    await endTurn(db, world.sessionId, 1, "completed");
    expect(await store().arm(call, request())).toEqual({
      outcome: "refused",
      reason: "no_turn",
    });
    expect(await rows()).toEqual([]);
  });

  test("two sessions waiting on one pull request each keep their own wait", async () => {
    await store().arm(await running(), request());
    const other = await waitSession(db, world);
    await store().arm(await running({}, other), request());
    expect((await rows()).map(({ sessionId }) => sessionId).sort()).toEqual(
      [world.sessionId, other].sort(),
    );
  });

  test.each([
    ["none", null],
    ["zero", 0],
  ])(
    "an agent whose budget is %s is refused, with nothing armed",
    async (_name, budget) => {
      const call = await running();
      await setWaitBudget(db, world, budget);
      expect(await store().arm(call, request())).toEqual({
        outcome: "refused",
        reason: "no_budget",
      });
      expect(await rows()).toEqual([]);
    },
  );

  test("a turn of a key or a bot has no person to tell, and is refused", async () => {
    for (const requesterKind of ["api_key", "slack_bot"]) {
      const call = await running({
        requesterKind,
        requesterId: randomUUID(),
        requesterAuth: null,
      });
      expect(await store().arm(call, request())).toEqual({
        outcome: "refused",
        reason: "no_person",
      });
    }
    expect(await rows()).toEqual([]);
  });

  test("a routine's turn arms one for the person who made the routine, and none when no one is on record", async () => {
    const { linkId } = await fixtureSessionThread(db, world.sessionId);
    const [link] = await db
      .select()
      .from(schema.sessionLinks)
      .where(eq(schema.sessionLinks.id, linkId));
    if (link === undefined) throw new Error("no thread");
    const routineOf = async (createdByUserId: string | null) => {
      const input = routineInput(
        {
          workspaceId: world.workspaceId,
          agentId: world.agentId,
          installationId: link.installationId,
          sessionId: world.sessionId,
        },
        { createdByUserId },
      );
      await createPostgresRoutineStore(db).create(input);
      return { requesterKind: "routine", requesterId: input.id };
    };
    const maker = randomUUID();
    const byNoOne = await running(await routineOf(null));
    expect(await store().arm(byNoOne, request())).toEqual({
      outcome: "refused",
      reason: "no_person",
    });
    await store().arm(await running(await routineOf(maker)), request());
    expect(await onlyWait()).toMatchObject({
      askedByKind: "user",
      askedById: maker,
    });
  });
});

describe("in work someone not known to be a member took part in", () => {
  const slack = (kind?: string) => ({
    requesterAuth: {
      method: "slack_link",
      installation_id: randomUUID(),
      linked_account_id: randomUUID(),
      linked_account_revision: 1,
      ...(kind === undefined ? {} : { slack_user_kind: kind }),
    } as never,
  });

  test.each(["guest", "external", undefined])(
    "a turn of theirs (%s) has nothing read and arms nothing",
    async (kind) => {
      const call = await running(slack(kind));
      expect(await store().readRefused(call)).toBe("outsider");
      expect(await store().arm(call, request())).toEqual({
        outcome: "refused",
        reason: "outsider",
      });
      expect(await rows()).toEqual([]);
    },
  );

  test("a member's turn on the same attempt is refused too, and on a new one arms", async () => {
    const { attemptId } = await running(slack("guest"));
    await endTurn(db, world.sessionId, 1, "completed");
    await sendInput(db, world.asker, world.sessionId, "wait for it");
    const same = await running({ attemptId });
    const call = { ...same, attemptId };
    expect(await store().readRefused(call)).toBe("outsider");
    expect(await store().arm(call, request())).toMatchObject({
      outcome: "refused",
    });
    const next = await running();
    expect(await store().readRefused(next)).toBeNull();
    expect((await store().arm(next, request())).outcome).toBe("armed");
  });

  test("with no turn run there is nothing to judge, and nothing is read", async () => {
    const call = { sessionId: world.sessionId, attemptId: randomUUID() };
    expect(await store().readRefused(call)).toBe("no_turn");
  });
});

describe("arming on a commit", () => {
  const commit = () => randomBytes(20).toString("hex");
  const onCommit = (commitSha: string, repositoryId = "web") =>
    request(1, { target: { kind: "pr_checks", repositoryId, commitSha } });

  /** The session pushed the commit to the branch. */
  const pushed = (
    commitSha: string,
    branch: string,
    sessionId: SessionId = world.sessionId,
  ) =>
    db.insert(sessionPushes).values({
      id: randomUUID(),
      ownerId: "wait-fixture",
      sessionId,
      requestId: randomUUID(),
      actor: {},
      repositoryId: "web",
      ref: `refs/heads/${branch}`,
      commit: commitSha,
      state: "pushed",
      endedAt: new Date(),
    });
  const opened = (
    number: number,
    head: string,
    sessionId: SessionId = world.sessionId,
  ) =>
    db.insert(sessionOutcomes).values({
      id: randomUUID(),
      ownerId: "wait-fixture",
      sessionId,
      type: "github_pull_request",
      url: `https://github.com/acme/web/pull/${number}`,
      repositoryId: "web",
      externalId: String(number),
      state: "open",
      stateChangedAt: new Date(),
      metadata: { head },
    });

  test("with no pull request, the newest commit of a repository takes the earlier one's place", async () => {
    const call = await running();
    const [first, second] = [commit(), commit()];
    await store().arm(call, onCommit(first));
    const armed = await onlyWait();
    expect(armed).toMatchObject({
      repositoryId: "web",
      commitSha: first,
      pullRequestNumber: 0,
    });
    await store().arm(call, onCommit(second));
    expect(await onlyWait()).toMatchObject({ id: armed.id, commitSha: second });
    await store().arm(call, onCommit(second, "docs"));
    expect(await rows()).toHaveLength(2);
  });

  test("a commit pushed to a branch with a pull request goes on in that pull request's wait", async () => {
    const call = await running();
    await store().arm(call, request(412));
    const { id } = await onlyWait();
    const [first, fix] = [commit(), commit()];
    await opened(412, "fix/it");
    for (const sent of [first, fix]) {
      await pushed(sent, "fix/it");
      await store().arm(call, onCommit(sent));
      expect(await onlyWait()).toMatchObject({
        id,
        pullRequestNumber: 412,
        commitSha: sent,
      });
    }
    // By number again, the wait is on whatever commit the pull request has.
    await store().arm(call, request(412));
    expect(await onlyWait()).toMatchObject({ id, commitSha: null });
  });

  test("another session's push or pull request of the commit gives this one no number", async () => {
    const other = await waitSession(db, world);
    const sent = commit();
    await pushed(sent, "fix/it", other);
    await opened(412, "fix/it", other);
    await opened(500, "fix/other");
    await store().arm(await running(), onCommit(sent));
    expect(await onlyWait()).toMatchObject({ pullRequestNumber: 0 });
  });

  test("is taken back by its commit, in the repository named, by the session that armed it", async () => {
    await db.insert(catalogRepositories).values({
      id: "web",
      owner: "Acme",
      name: "Web",
      branch: "main",
      url: "https://github.com/acme/web.git",
      source: "seed",
    });
    const call = await running();
    const sent = commit();
    await store().arm(call, onCommit(sent));
    const back = {
      kind: "pr_checks",
      commitSha: sent,
      repositoryName: null,
    } as const;
    const theirs = await running({}, await waitSession(db, world));
    for (const [by, target] of [
      [theirs, back],
      [call, { ...back, commitSha: commit() }],
      [call, { ...back, repositoryName: "acme/docs" }],
    ] as const) {
      expect(await store().takeBack(by, target)).toBe(0);
    }
    expect(
      await store().takeBack(call, { ...back, repositoryName: "acme/web" }),
    ).toBe(1);
    expect((await onlyWait()).state).toBe("ended");
  });
});

describe("arming again", () => {
  test("by a person's turn: the same wait, with a new end date, and what came for it before is dropped", async () => {
    await store().arm(await running(), request());
    const first = await onlyWait();
    await waitDue(db, first.id);
    const reads = createPostgresWaitReadStore(db);
    const [due] = await reads.claimDue({ limit: 1, leaseMs: 120_000 });
    if (due === undefined) throw new Error("not due");
    await reads.record(due, checksSeen(["lint"]));

    const until = new Date((await dbNow(db)).getTime() + 14 * DAY);
    await store().arm(
      await running(),
      request(412, { until, note: "look again" }),
    );
    const again = await onlyWait();
    expect(again).toMatchObject({ id: first.id, note: "look again" });
    expect(again.expiresAt).toEqual(until);
    expect(again.nextCheckAt).not.toBeNull();
    const events = await createPostgresInboundEventStore(db).listOfWaits(
      world.workspaceId,
      [first.id],
      10,
    );
    expect(events.map(({ state, reason }) => [state, reason])).toEqual([
      ["dropped", "superseded"],
    ]);
  });

  test("by the turn it woke, on the same pull request or another: the end date, who asked and the failures seen stay", async () => {
    await store().arm(await running(), request());
    const first = await onlyWait();
    const call = await wokenBy(first.id);
    const until = new Date((await dbNow(db)).getTime() + 30 * DAY);
    const failures = (await onlyWait()).failureShapes;
    expect(failures).toHaveLength(1);
    for (const pullRequestNumber of [412, 500]) {
      expect(
        await store().arm(call, request(pullRequestNumber, { until })),
      ).toMatchObject({
        outcome: "armed",
        expiresAt: first.expiresAt,
        asker: { askedBy: { kind: "user", id: idOf(world.asker) } },
      });
    }
    const armed = await rows();
    expect(armed.map(({ pullRequestNumber }) => pullRequestNumber)).toEqual([
      412, 500,
    ]);
    for (const wait of armed) {
      expect(wait).toMatchObject({
        state: "waiting",
        askedByKind: "user",
        askedById: idOf(world.asker),
        failureShapes: failures,
        expiresAt: first.expiresAt,
        armedTurnSequence: 2,
      });
    }
  });

  test("by the turn it woke, once a person turned it off or its end date passed: refused", async () => {
    await store().arm(await running(), request());
    const { id } = await onlyWait();
    const call = await wokenBy(id);
    await db.execute(sql`
      UPDATE agent_waits SET created_at = now() - interval '7 days 1 second',
        expires_at = now() - interval '1 second' WHERE id = ${id}::uuid`);
    expect(await store().arm(call, request(500))).toEqual({
      outcome: "refused",
      reason: "past_end",
    });
    await cancelWait(db, world.workspaceId, id, "person", await dbNow(db));
    expect(await store().arm(call, request())).toEqual({
      outcome: "refused",
      reason: "turned_off",
    });
    expect((await onlyWait()).state).toBe("ended");
    // The person writes again: their own turn arms as any does.
    await endTurn(db, world.sessionId, 2, "completed");
    await sendInput(db, world.asker, world.sessionId, "keep watching");
    expect((await store().arm(await running(), request())).outcome).toBe(
      "armed",
    );
  });
});

describe("taking back", () => {
  beforeEach(async () => {
    await db.insert(catalogRepositories).values(
      ["web", "api"].map((name) => ({
        id: name,
        owner: "Acme",
        name,
        branch: "main",
        url: `https://github.com/acme/${name}.git`,
        source: "seed",
      })),
    );
  });

  const checks = (repositoryName: string | null = null) => ({
    kind: "pr_checks" as const,
    pullRequestNumber: 412,
    repositoryName,
  });

  test("ends the session's wait of that kind on that pull request, and no other", async () => {
    const call = await running();
    const other = await waitSession(db, world);
    const otherCall = await running({}, other);
    const review = request(412);
    review.target = { ...review.target, kind: "pr_review" };
    const mine = request();
    for (const asked of [mine, request(500), review]) {
      await store().arm(call, asked);
    }
    await store().arm(otherCall, request());

    expect(await store().takeBack(call, checks())).toBe(1);
    const ended = (await rows()).filter(({ state }) => state === "ended");
    expect(ended.map(({ id, endReason }) => [id, endReason])).toEqual([
      [mine.id, "cancelled_by_agent"],
    ]);
    expect(await store().takeBack(call, checks())).toBe(0);
    expect(
      await store().takeBack({ ...call, sessionId: randomUUID() }, checks()),
    ).toBe(0);
  });

  test("a repository named leaves the same number in another alone", async () => {
    const call = await running();
    const web = request();
    const api = request();
    api.target = { ...api.target, repositoryId: "api" };
    await store().arm(call, web);
    await store().arm(call, api);
    expect(await store().takeBack(call, checks("acme/other"))).toBe(0);
    expect(await store().takeBack(call, checks("acme/api"))).toBe(1);
    const states = await db
      .select({ id: agentWaits.id, state: agentWaits.state })
      .from(agentWaits)
      .where(inArray(agentWaits.id, [web.id, api.id]));
    expect(new Map(states.map(({ id, state }) => [id, state]))).toEqual(
      new Map([
        [web.id, "waiting"],
        [api.id, "ended"],
      ]),
    );
  });

  test("what had come for it is dropped with it, and it wakes no one", async () => {
    const call = await running();
    const asked = request();
    await store().arm(call, asked);
    await waitDue(db, asked.id);
    const reads = createPostgresWaitReadStore(db);
    const [due] = await reads.claimDue({ limit: 1, leaseMs: 120_000 });
    if (due === undefined) throw new Error("not due");
    await reads.record(due, checksSeen(["lint"]));
    await store().takeBack(call, checks());
    const { open } = await createPostgresInboundEventStore(db).ofWait(
      world.workspaceId,
      asked.id,
    );
    expect(open).toBeNull();
    expect(await getWait(db, world.workspaceId, asked.id)).toMatchObject({
      state: "ended",
      note: null,
    });
    const applied = await runWaitWakes(db, WAIT_SESSION_BUDGET, () => {});
    expect(applied.woken).toBe(0);
  });
});
