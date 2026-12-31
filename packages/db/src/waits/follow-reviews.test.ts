import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { RequesterAuth, WaitId, WebSessionId } from "@werft-ai/contracts";
import {
  askedInLine,
  type WaitArmRequest,
  type WaitReading,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAgentEmergencyStopStore,
  createPostgresSessionRestartStore,
  createPostgresSessionStops,
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentWaits, slackOutbox, turns } from "../schema.ts";
import { askedLanguageLine } from "../surface/asked-language.ts";
import { createPostgresSlackFinishTells } from "../surface/slack-finish-tells.ts";
import { slackRequestMarksDue } from "../surface/slack-request-marks.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  endTurn,
  setWaitBudget,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitPastEnd,
  waitWorld,
} from "../testing/waits.ts";
import { cancelWait } from "./wait-store.ts";

/**
 * The reviews of a pull request a session opened, which the server has it go
 * on with though no person asked: each once, until the pull request is over,
 * a person turns it off or its end date comes.
 */

const PULL = { repositoryId: "acme/api", pullRequestNumber: 412 };
const NOTHING = { woken: 0, held: 0, ended: 0, waiting: 0, failed: 0 };
const SUBMITTED = Date.parse("2026-12-20T10:00:00Z");

let client: PGlite;
let db: Database;
let world: WaitWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  await fixtureSessionThread(db, world.sessionId);
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** Has the session's newest turn run, asked by `as` when given. */
async function running(as: Partial<typeof turns.$inferInsert> = {}) {
  const attemptId = randomUUID();
  const { sequence } = await lastTurn();
  await db
    .update(turns)
    .set({ status: "running", attemptId, ...as })
    .where(
      and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
    );
  return { sessionId: world.sessionId, attemptId };
}
async function lastTurn() {
  const turn = (await turnsOf(db, world.sessionId)).at(-1);
  if (turn === undefined) throw new Error("no turn");
  return turn;
}
const endLast = async () =>
  endTurn(db, world.sessionId, (await lastTurn()).sequence, "completed");
async function says(text: string) {
  await sendInput(db, world.asker, world.sessionId, text);
  return running();
}

const store = () => createPostgresWaitArmStore(db);
const follow = (call: Awaited<ReturnType<typeof running>>) =>
  store().followReviews(call, {
    ...PULL,
    id: randomUUID() as WaitId,
    againInMs: 60_000,
  });
const asks = (
  call: Awaited<ReturnType<typeof running>>,
  overrides: Partial<WaitArmRequest> = {},
) =>
  store().arm(call, {
    id: randomUUID() as WaitId,
    target: { kind: "pr_review", ...PULL },
    reading: { againInMs: 60_000, baseline: { review_id: 99 } },
    note: "translate what the review says",
    until: null,
    ...overrides,
  });

const rows = () =>
  db.select().from(agentWaits).orderBy(asc(agentWaits.createdAt));
async function wait() {
  const [row, ...more] = await rows();
  expect(more).toEqual([]);
  if (row === undefined) throw new Error("no wait");
  return row;
}

/** The turn that opened the pull request, over, and the wait it left. */
async function opened() {
  await follow(await running());
  await endLast();
  return wait();
}

const reviewed = (id: number, facts: object = {}): WaitReading => ({
  kind: "happened",
  seen: { kind: "pr_review", reviewId: String(id) },
  facts: {
    pull_request_number: 412,
    review_id: id,
    submitted_at: SUBMITTED + id,
    ...facts,
  },
  baseline: {},
  ignored: [],
});
async function read(reading: WaitReading) {
  const { id } = await wait();
  await waitDue(db, id);
  const reads = createPostgresWaitReadStore(db);
  const [due] = await reads.claimDue({ limit: 1, leaseMs: 120_000 });
  if (due === undefined) throw new Error("the wait is not due");
  await reads.record(due, reading);
  return due;
}
const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
const wokenTurns = async () =>
  (await turnsOf(db, world.sessionId)).filter(
    ({ requesterAuth }) =>
      (requesterAuth as RequesterAuth | null)?.method === "wait",
  );
const lines = async () =>
  (await db.select().from(slackOutbox).orderBy(asc(slackOutbox.createdAt))).map(
    ({ body }) => (body as { text: string }).text,
  );
const turnOff = async () =>
  cancelWait(db, world.workspaceId, (await wait()).id, "person", new Date());

describe("after the turn that opened the pull request", () => {
  test("one wait for its reviews is left, for the person who asked, and the thread has its line", async () => {
    const row = await opened();
    expect(row).toMatchObject({
      state: "waiting",
      targetKind: "pr_review",
      ...PULL,
      followsReviews: true,
      note: null,
      askedByKind: "user",
    });
    expect(await lines()).toEqual([expect.stringContaining("PR #412")]);
  });

  test.each([
    ["with no budget", async () => setWaitBudget(db, world, null)],
    ["with a budget of 0", async () => setWaitBudget(db, world, 0)],
  ])("%s, none is and nothing is said of it", async (_, first) => {
    await first();
    await follow(await running());
    expect(await rows()).toEqual([]);
    expect(await lines()).toEqual([]);
  });

  test.each(["api_key", "slack_bot"])(
    "asked for by a %s, none is and nothing is said of it",
    async (requesterKind) => {
      const as = { requesterKind, requesterId: randomUUID() };
      await follow(await running({ ...as, requesterAuth: null }));
      expect(await rows()).toEqual([]);
      expect(await lines()).toEqual([]);
    },
  );

  test.each([
    "asked for by someone from outside",
    "in a session someone from outside wrote to before",
  ])("%s, none is and nothing is said of it", async (whose) => {
    const requesterAuth = {
      method: "slack_link",
      installation_id: randomUUID(),
      linked_account_id: randomUUID(),
      linked_account_revision: 1,
      slack_user_kind: "external",
    } as never;
    let call = await running({ requesterAuth });
    if (whose.startsWith("in a session")) {
      await endLast();
      call = await says("open a pull request for it");
    }
    await follow(call);
    expect(await rows()).toEqual([]);
    expect(await lines()).toEqual([]);
  });
});

describe("a review", () => {
  test("wakes one turn on that review alone, as the agent for who asked, and the next review wakes another", async () => {
    await opened();
    expect((await read(reviewed(5))).look).toMatchObject({
      followed: { asked: false },
    });
    expect((await wake()).woken).toBe(1);
    const [first] = await wokenTurns();
    expect(first).toMatchObject({
      requesterKind: "agent",
      requesterId: world.agentId,
      sentByPerson: false,
    });
    expect(first?.message).toContain('"review_id":5');
    expect(first?.message).toContain("Never merge or close the pull request");
    // Nothing more comes of it while its turn runs.
    expect(await wake()).toEqual(NOTHING);

    await endLast();
    expect(await wake()).toEqual({ ...NOTHING, waiting: 1 });
    expect(await wait()).toMatchObject({
      state: "waiting",
      baseline: { review_id: 5, submitted_at: SUBMITTED + 5 },
    });
    expect(await wake()).toEqual(NOTHING);
    await read(reviewed(6));
    expect((await wake()).woken).toBe(1);
    expect(await wokenTurns()).toHaveLength(2);
  });

  test("is answered in the language the pull request was asked for in", async () => {
    await follow(await says("표에 GET /health도 넣어 줘"));
    await endLast();
    await read(reviewed(5));
    await wake();
    const [woken] = await wokenTurns();
    if (woken === undefined) throw new Error("no woken turn");
    expect(await askedLanguageLine(db, woken)).toBe(askedInLine("ko"));
  });

  test("whose event an earlier version wrote is told by when it came", async () => {
    await opened();
    const before = Date.now() - 1_000;
    await read(reviewed(5, { submitted_at: undefined }));
    await wake();
    await endLast();
    await wake();
    const { baseline } = await wait();
    expect(baseline).toMatchObject({ review_id: 5 });
    expect((baseline as { submitted_at: number }).submitted_at).toBeGreaterThan(
      before,
    );
  });

  test("on a pull request a person asked about too wakes one turn, with what they asked, and the one after it none of that", async () => {
    await opened();
    const call = await says("when a review comes, translate it");
    expect((await asks(call)).outcome).toBe("armed");
    await endLast();
    expect(await wait()).toMatchObject({
      followsReviews: true,
      note: "translate what the review says",
    });
    expect((await read(reviewed(5))).look).toMatchObject({
      followed: { asked: true },
    });
    expect((await wake()).woken).toBe(1);
    expect((await wokenTurns())[0]?.message).toContain(
      "translate what the review says",
    );
    expect(await wake()).toEqual(NOTHING);
    await endLast();
    await wake();
    expect(await wait()).toMatchObject({ state: "waiting", note: null });
    await read(reviewed(6));
    await wake();
    expect((await wokenTurns())[1]?.message).not.toContain("translate");
  });
});

describe("armed again, it goes on after the last review dealt with", () => {
  const stops = () => createPostgresAgentEmergencyStopStore(db);
  const FIRST = {};
  const AFTER_5 = { review_id: 5, submitted_at: SUBMITTED + 5 };
  const woken = async () => {
    await read(reviewed(5));
    await wake();
  };
  const ended = async (status: "completed" | "failed" | "cancelled") =>
    endTurn(db, world.sessionId, (await lastTurn()).sequence, status);

  test.each([
    ["before any review came", async () => {}, FIRST],
    [
      "with one read that woke no turn yet",
      async () => {
        await read(reviewed(5));
      },
      FIRST,
    ],
    [
      "once the turn one woke is done",
      async () => {
        await woken();
        await ended("completed");
      },
      AFTER_5,
    ],
    [
      "once the turn one woke failed",
      async () => {
        await woken();
        await ended("failed");
      },
      FIRST,
    ],
    [
      "once the turn one woke was cancelled",
      async () => {
        await woken();
        await ended("cancelled");
      },
      FIRST,
    ],
    [
      "held by an emergency stop with one read",
      async () => {
        await read(reviewed(5));
        const by = {
          principal: world.asker,
          workspaceId: world.workspaceId,
          agentId: world.agentId,
          reason: "a leak suspected",
        };
        await stops().stop(by);
        await stops().reenable(by);
      },
      FIRST,
    ],
  ])("%s", async (_, before, baseline) => {
    await opened();
    await before();
    const call = await says("when a review comes, translate it");
    expect((await asks(call)).outcome).toBe("armed");
    const row = await wait();
    expect(row.state).toBe("waiting");
    expect(row.baseline).toEqual(baseline);
  });

  test("by the turn one woke, while the next one came", async () => {
    await opened();
    await woken();
    expect((await asks(await running())).outcome).toBe("armed");
    expect((await wait()).baseline).toEqual(AFTER_5);
  });

  test.each([
    ["done", "completed", AFTER_5],
    ["not run yet", null, FIRST],
  ] as const)(
    "by a person after a restart, the turn one woke %s",
    async (_, status, baseline) => {
      const { id } = await opened();
      await woken();
      if (status !== null) await ended(status);
      await createPostgresSessionStops(db).cancelQueued({
        principal: world.asker,
        sessionId: world.sessionId,
        idempotencyKey: randomUUID(),
        restart: true,
      });
      const { asker } = world;
      if (asker.actor === undefined) throw new Error("the asker has no actor");
      const armed = await createPostgresSessionRestartStore(db).rearm({
        principal: {
          ...asker,
          actor: {
            ...asker.actor,
            webSessionId: randomUUID() as WebSessionId,
          },
        },
        sessionId: world.sessionId,
        type: "wait",
        id,
        receiptId: randomUUID(),
      });
      expect(armed.outcome).toBe("armed");
      const again = (await rows()).find(({ state }) => state !== "ended");
      expect(again?.baseline).toEqual(baseline);
    },
  );
});

describe("it is over", () => {
  test("once the pull request is merged or closed, and no turn or line comes of it", async () => {
    await opened();
    const before = await lines();
    await read({ kind: "over" });
    expect(await wait()).toMatchObject({ state: "ended", endReason: "done" });
    expect(await wake()).toEqual(NOTHING);
    expect(await wokenTurns()).toEqual([]);
    expect(await lines()).toEqual(before);
  });

  test("at its end date, with no word of it", async () => {
    const { id } = await opened();
    const before = await lines();
    await waitPastEnd(db, id);
    expect((await wake()).ended).toBe(1);
    expect(await wait()).toMatchObject({ endReason: "expired" });
    expect(await lines()).toEqual(before);
  });

  test("at the end date of what a person asked, and they are told", async () => {
    await opened();
    await asks(await says("tell me when a review comes"));
    await endLast();
    const before = await lines();
    await waitPastEnd(db, (await wait()).id);
    expect((await wake()).ended).toBe(1);
    expect(await lines()).toHaveLength(before.length + 1);
  });

  test("once a person turned it off: opened or pushed to again it stays so, until a person asks", async () => {
    await opened();
    await turnOff();
    await follow(await says("fix the title too"));
    await endLast();
    expect(await wait()).toMatchObject({
      state: "ended",
      endReason: "cancelled_by_person",
    });
    const call = await says("go on with its reviews again");
    expect((await asks(call)).outcome).toBe("armed");
    const open = (await rows()).filter(({ state }) => state !== "ended");
    expect(open).toHaveLength(1);
  });

  test("once a person turned it off while its turn ran, and that turn sets none again", async () => {
    await opened();
    await read(reviewed(5));
    await wake();
    const call = await running();
    await turnOff();
    await follow(call);
    expect(await asks(call)).toEqual({
      outcome: "refused",
      reason: "turned_off",
    });
    await endLast();
    await wake();
    expect(await wait()).toMatchObject({ endReason: "cancelled_by_person" });
  });
});

describe("an emergency stop", () => {
  const stops = () => createPostgresAgentEmergencyStopStore(db);
  const by = () => ({
    principal: world.asker,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    reason: "a leak suspected",
  });

  test("holds it, and it goes on once a person writes", async () => {
    await opened();
    await stops().stop(by());
    expect(await wait()).toMatchObject({
      state: "held",
      heldReason: "emergency_stopped",
    });
    await stops().reenable(by());
    expect(await wake()).toEqual(NOTHING);
    await says("go on");
    await endLast();
    expect((await wake()).waiting).toBe(1);
  });

  test("after its turn is done holds it at the review dealt with, which wakes nothing again", async () => {
    await opened();
    await read(reviewed(5));
    await wake();
    await endLast();
    await stops().stop(by());
    expect(await wait()).toMatchObject({
      state: "held",
      baseline: { review_id: 5, submitted_at: SUBMITTED + 5 },
    });
    await stops().reenable(by());
    expect(await wake()).toEqual(NOTHING);
    expect(await wokenTurns()).toHaveLength(1);
  });
});

test("the message that asked shows the work done, at work again for a review, and tells of its end once", async () => {
  const at = { teamId: "T1", channelId: "C1", ts: "1700000000.000100" };
  const { workspaceId, agentId, sessionId } = world;
  await db.execute(sql`
    INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
      channel_id, ts, kind, session_id)
    VALUES (${workspaceId}::uuid, ${agentId}::uuid, ${at.teamId},
      ${at.channelId}, ${at.ts}, 'mention', ${sessionId}::uuid)`);
  await db.execute(sql`
    INSERT INTO slack_request_marks (workspace_id, agent_id, installation_id,
      team_id, channel_id, ts, ask_ts)
    SELECT ${workspaceId}::uuid, ${agentId}::uuid, id, ${at.teamId},
      ${at.channelId}, ${at.ts}, ${at.ts} FROM slack_installations`);
  const tells = createPostgresSlackFinishTells(db);
  const emoji = async () =>
    (await slackRequestMarksDue(db, 10)).map(({ wanted, final }) => [
      wanted,
      final,
    ]);
  const bell = { ...at, workspaceId, agentId, slackUserId: "U0ASKER" };
  await tells.tellWhenDone(bell);

  await follow(await running());
  expect(await emoji()).toEqual([["eyes", false]]);
  expect(await tells.due(10)).toEqual([]);
  await endLast();
  expect(await emoji()).toEqual([["white_check_mark", false]]);
  const [tell, ...more] = await tells.due(10);
  expect(more).toEqual([]);
  if (tell === undefined) throw new Error("no one is told");
  expect(tell).toMatchObject({ done: true, slackUserId: "U0ASKER" });
  await tells.settle(tell);

  await read(reviewed(5));
  await wake();
  expect(await emoji()).toEqual([["eyes", false]]);
  await endLast();
  await wake();
  expect(await emoji()).toEqual([["white_check_mark", false]]);
  expect(await tells.due(10)).toEqual([]);
  // What a person asked for besides is not done yet.
  await asks(await says("tell me when a review comes"));
  await endLast();
  expect(await emoji()).not.toEqual([["white_check_mark", false]]);
});

test("a second wait for the same reviews is never left by the server", async () => {
  await opened();
  await follow(await says("open it again"));
  expect(
    await db.select({ count: sql<number>`count(*)::int` }).from(agentWaits),
  ).toEqual([{ count: 1 }]);
});
