import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId } from "@werft-ai/contracts";
import type {
  FollowedChecks,
  FollowedNews,
  FollowedReading,
  WaitReading,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import {
  createPostgresWaitArmStore,
  createPostgresWaitListStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentWaits,
  catalogRepositories,
  githubApps,
  githubWebhookDeliveries,
  githubWork,
  inboundEvents,
  sessionOutcomes,
  sessionPushes,
  sessions,
  slackOutbox,
  turns,
} from "../schema.ts";
import { closeSessionRow } from "../sessions/recovery-control.ts";
import {
  createPostgresCiStopStore,
  createPostgresWorkTakeOver,
  settleWork,
  signalWork,
} from "../surface/github-work.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  endTurn,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";

/**
 * Which one session a pull request is the work of, and what new things on it
 * come to: the turn of that session, and of no other.
 */

const UPGRADE = readFileSync(
  join(MIGRATIONS_FOLDER, "20261230173513_github_work.sql"),
  "utf8",
);
const REPOSITORY = "acme/api";
const GITHUB_REPOSITORY = 77;
const MINUTE = 60_000;

let client: PGlite;
let db: Database;
let world: WaitWorld;
let first: SessionId;
let second: SessionId;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  first = world.sessionId;
  second = await waitSession(db, world);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const sha = () => randomBytes(20).toString("hex");

async function lastTurn(sessionId: SessionId) {
  const turn = (await turnsOf(db, sessionId)).at(-1);
  if (turn === undefined) throw new Error("no turn");
  return turn;
}
/** Has the session's newest turn run. */
async function running(sessionId: SessionId) {
  const attemptId = randomUUID();
  const { sequence } = await lastTurn(sessionId);
  await db
    .update(turns)
    .set({ status: "running", attemptId, startedAt: new Date() })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  return { sessionId, attemptId };
}
async function says(sessionId: SessionId, text: string) {
  await sendInput(db, world.asker, sessionId, text);
  return running(sessionId);
}
async function ends(sessionId: SessionId) {
  const { sequence } = await lastTurn(sessionId);
  await endTurn(db, sessionId, sequence, "completed");
  await db
    .update(turns)
    .set({ endedAt: sql`clock_timestamp()` })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
}
const wokenTurns = async (sessionId: SessionId) =>
  (await turnsOf(db, sessionId)).filter(
    ({ requesterKind }) => requesterKind === "agent",
  );

const save = (
  sessionId: SessionId,
  number: number,
  how: { created?: boolean; follow?: boolean } = {},
) =>
  createPostgresPullRequests(db).savePullRequest({
    ownerId: world.workspaceId,
    sessionId,
    actor: world.asker as never,
    repositoryId: REPOSITORY,
    number,
    url: `https://github.com/acme/api/pull/${number}`,
    title: "Retry failed payments",
    head: `fix/${number}`,
    base: "main",
    created: true,
    githubRepositoryId: GITHUB_REPOSITORY,
    follow: true,
    ...how,
  });

/** A pull request a turn of the session opened and has it followed, over. */
async function opened(sessionId: SessionId, number: number) {
  const call = await says(sessionId, "open a pull request");
  await save(sessionId, number);
  await createPostgresWaitArmStore(db).followReviews(call, {
    id: randomUUID() as never,
    repositoryId: REPOSITORY,
    pullRequestNumber: number,
    againInMs: MINUTE,
  });
  await ends(sessionId);
}

const works = () =>
  db.select().from(githubWork).orderBy(asc(githubWork.startedAt));
const workNow = async (number = 7) => {
  const open = await db
    .select()
    .from(githubWork)
    .where(
      and(eq(githubWork.pullRequestNumber, number), isNull(githubWork.endedAt)),
    );
  return open[0];
};
const waitOf = async (sessionId: SessionId) =>
  (
    await db
      .select()
      .from(agentWaits)
      .where(eq(agentWaits.sessionId, sessionId))
      .orderBy(asc(agentWaits.createdAt))
  ).at(-1);
const eventsOf = async (sessionId: SessionId) => {
  const wait = await waitOf(sessionId);
  if (wait === undefined) throw new Error("no wait");
  return db
    .select()
    .from(inboundEvents)
    .where(eq(inboundEvents.targetId, wait.id))
    .orderBy(asc(inboundEvents.receivedAt));
};

const review = (
  id: number,
  becomes: FollowedNews["becomes"] = "turn",
): FollowedNews => ({
  seen: { kind: "pr_review", reviewId: String(id) },
  facts: { pull_request_number: 7, review_id: id, submitted_at: 1_000 + id },
  becomes,
});
const comment = (id: number): FollowedNews => ({
  seen: { kind: "pr_comment", commentId: String(id) },
  facts: { pull_request_number: 7, comment_id: id, commented_at: 1_000 + id },
  becomes: "next_turn",
});
const failedOn = (
  headSha: string,
  failed: string[] = ["unit"],
): FollowedChecks => {
  const failure = randomInt(1, 2 ** 40);
  return {
    headSha,
    failure,
    facts: {
      pull_request_number: 7,
      head_sha: headSha,
      failed,
      checks: failure,
    },
  };
};
const seen = (
  news: FollowedNews[],
  checks: FollowedChecks | null = null,
): FollowedReading => ({
  kind: "followed",
  githubRepositoryId: GITHUB_REPOSITORY,
  headSha: checks?.headSha ?? sha(),
  news,
  checks,
  againInMs: MINUTE,
  baseline: {},
});

const reads = () => createPostgresWaitReadStore(db);
const due = () => reads().claimDue({ limit: 10, leaseMs: 2 * MINUTE });
/** Has the waits' next read come. */
const later = () =>
  db.execute(sql`UPDATE agent_waits SET next_check_at = now() - interval '1 second'
    WHERE next_check_at IS NOT NULL AND state = 'waiting'`);
/** One read of every pull request due, each answered as `answer` says. */
async function read(answer: (number: number) => WaitReading) {
  await later();
  for (const one of await due()) {
    if (one.look.at !== "github") throw new Error(one.look.at);
    const { target } = one.look;
    if (target.commitSha !== undefined) throw new Error("not followed");
    await reads().record(one, answer(target.pullRequestNumber));
  }
}
const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
async function pushes(sessionId: SessionId): Promise<string> {
  const commit = sha();
  await db.insert(sessionPushes).values({
    id: randomUUID(),
    ownerId: world.workspaceId,
    sessionId,
    turnSequence: 1,
    requestId: randomUUID(),
    actor: {},
    repositoryId: REPOSITORY,
    ref: "refs/heads/fix/7",
    commit,
    state: "pushed",
    endedAt: new Date(),
  });
  return commit;
}
const ends7 = (state: "merged" | "closed" | "open") =>
  db
    .update(sessionOutcomes)
    .set({ state, stateChangedAt: sql`clock_timestamp()` })
    .where(eq(sessionOutcomes.externalId, "7"));

const takeOver = async (sessionId: SessionId, attemptId: string) =>
  createPostgresWorkTakeOver(db).takeOver({
    sessionId,
    attemptId,
    repositoryId: REPOSITORY,
    githubRepositoryId: GITHUB_REPOSITORY,
    number: 7,
    follow: true,
  });

describe("a pull request is the work of", () => {
  test("the session that opened it, from the write that records it", async () => {
    await says(first, "open a pull request");
    await save(first, 7);
    expect(await works()).toMatchObject([
      {
        sessionId: first,
        agentId: world.agentId,
        githubRepositoryId: GITHUB_REPOSITORY,
        pullRequestNumber: 7,
        startedBy: "opened",
        turnSequence: 2,
        endedAt: null,
      },
    ]);
  });

  test("no session that only found it open", async () => {
    await save(first, 7, { created: false });
    expect(await works()).toEqual([]);
  });

  test("one session at most, whatever the repository is called here", async () => {
    await save(first, 7);
    const [row] = await works();
    if (row === undefined) throw new Error("no work");
    const again = db.insert(githubWork).values({
      ...row,
      id: randomUUID(),
      sessionId: second,
      repositoryId: "acme/renamed",
    });
    await expect(Promise.resolve(again)).rejects.toMatchObject({
      cause: { constraint: expect.stringMatching(/^github_work_/) },
    });
  });

  test.each(["merged", "closed"] as const)(
    "none once it is %s, and the session's again only when it is opened again",
    async (state) => {
      await save(first, 7);
      await ends7(state);
      expect(await settleWork(db)).toBe(1);
      expect(await works()).toMatchObject([{ endReason: state }]);
      expect(await settleWork(db)).toBe(0);

      await ends7("open");
      expect(await settleWork(db)).toBe(state === "closed" ? 1 : 0);
      expect((await workNow())?.sessionId).toBe(
        state === "closed" ? first : (undefined as never),
      );
      expect(await settleWork(db)).toBe(0);
    },
  );

  test("none once its session is closed", async () => {
    await save(first, 7);
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, first));
    await settleWork(db);
    expect(await works()).toMatchObject([{ endReason: "session_ended" }]);
  });
});

describe("what is new on it", () => {
  test("is a turn of its session alone: the other has no turn and no line", async () => {
    await fixtureSessionThread(db, first);
    await opened(first, 7);
    await opened(second, 8);
    const lines = await db.select().from(slackOutbox);
    await read((number) => seen(number === 7 ? [review(5)] : []));
    expect((await wake()).woken).toBe(1);
    expect(await wokenTurns(first)).toHaveLength(1);
    expect(await wokenTurns(second)).toEqual([]);
    expect(await eventsOf(second)).toEqual([]);
    expect(await db.select().from(slackOutbox)).toHaveLength(lines.length);
  });

  test("while its session is at work goes all with the one next turn, comments too, and none of it twice", async () => {
    await opened(first, 7);
    await says(first, "and rename the file");
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(0);
    await ends(first);
    // Read again once that turn ended: it may have dealt with it.
    await wake();
    const reviews = [5, 11, 12, 13, 14, 15, 16, 17];
    await read(() =>
      seen([
        ...reviews.slice(0, 4).map((id) => review(id)),
        comment(8),
        comment(9),
        ...reviews.slice(4).map((id) => review(id)),
      ]),
    );
    expect((await wake()).woken).toBe(1);
    const [turn, ...more] = await wokenTurns(first);
    expect(more).toEqual([]);
    for (const id of [
      ...reviews.map((review) => `"review_id":${review},`),
      '"comment_id":8,',
      '"comment_id":9,',
    ]) {
      expect(turn?.message.split(id)).toHaveLength(2);
    }
    await running(first);
    await ends(first);
    await wake();
    await read(() => seen([]));
    expect(await wake()).toMatchObject({ woken: 0 });
    expect(await wokenTurns(first)).toHaveLength(1);
  });

  test("a comment alone wakes no one", async () => {
    await opened(first, 7);
    await read(() => seen([comment(8)]));
    expect((await wake()).woken).toBe(0);
    expect(await eventsOf(first)).toMatchObject([{ state: "received" }]);
  });

  test("one that is nobody's to act on is kept with why, once", async () => {
    await opened(first, 7);
    for (let n = 0; n < 2; n += 1) {
      await read(() => seen([review(5, "not_a_person")]));
    }
    expect((await wake()).woken).toBe(0);
    expect(await eventsOf(first)).toMatchObject([
      { state: "dropped", reason: "not_a_person" },
    ]);
  });
});

describe("a turn in line for it does not start", () => {
  const inLine = async () => {
    await opened(first, 7);
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(1);
    expect((await wokenTurns(first)).map(({ status }) => status)).toEqual([
      "queued",
    ]);
  };
  const itsTurn = async () => (await wokenTurns(first)).at(-1)?.status;

  test("once another session took it over", async () => {
    await inLine();
    const { attemptId } = await says(second, "go on with that pull request");
    expect(await takeOver(second, attemptId)).toBe("taken");
    expect(await itsTurn()).toBe("cancelled");
  });

  test("once a person turned it off", async () => {
    await inLine();
    const wait = await waitOf(first);
    if (wait === undefined) throw new Error("no wait");
    await createPostgresWaitListStore(db).cancelAudited(
      { workspaceId: world.workspaceId, id: wait.id },
      { principal: world.asker, receiptId: randomUUID() },
    );
    expect(await itsTurn()).toBe("cancelled");
    expect(await workNow()).toMatchObject({
      sessionId: first,
      repliesOffAt: expect.any(Date),
    });
    await settleWork(db);
    await reads().armLeftOver();
    expect((await waitOf(first))?.state).toBe("ended");
  });

  test("once its session is closed", async () => {
    await inLine();
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, first));
    if (session === undefined) throw new Error("no session");
    await db.transaction((tx) => closeSessionRow(tx, session, new Date()));
    expect(await itsTurn()).toBe("cancelled");
    await settleWork(db);
    await wake();
    await read(() => seen([review(6)]));
    await wake();
    expect(await wokenTurns(first)).toHaveLength(1);
    expect(await workNow()).toBeUndefined();
  });
});

describe("another session goes on with it", () => {
  test("when a person asks: the work, its wait and what no turn was done with are that session's", async () => {
    await opened(first, 7);
    await read(() => ({ ...seen([review(5)]), baseline: { review_id: 4 } }));
    const { attemptId } = await says(second, "go on with that pull request");
    expect(await takeOver(second, attemptId)).toBe("taken");
    expect(await works()).toMatchObject([
      { sessionId: first, endReason: "taken_over" },
      { sessionId: second, startedBy: "taken_over", endedAt: null },
    ]);
    expect(await waitOf(first)).toMatchObject({
      state: "ended",
      endReason: "place_gone",
    });
    expect(await waitOf(second)).toMatchObject({
      state: "waiting",
      followsReviews: true,
      baseline: { review_id: 4 },
    });
    expect(await takeOver(second, attemptId)).toBe("own");
  });

  test.each(["running", "needs_input"] as const)(
    "not while the one that has it is at work (%s): nothing changes",
    async (status) => {
      await opened(first, 7);
      await says(first, "and rename the file");
      const { sequence } = await lastTurn(first);
      await db
        .update(turns)
        .set({ status })
        .where(and(eq(turns.sessionId, first), eq(turns.sequence, sequence)));
      const { attemptId } = await says(second, "go on with it");
      expect(await takeOver(second, attemptId)).toBe("busy");
      expect(await workNow()).toMatchObject({ sessionId: first });
      expect(await waitOf(first)).toMatchObject({ state: "waiting" });
      expect(await waitOf(second)).toBeUndefined();
    },
  );

  test("not of its own accord", async () => {
    await opened(first, 7);
    await opened(second, 8);
    await read((number) => seen(number === 8 ? [review(5)] : []));
    await wake();
    const { attemptId } = await running(second);
    expect(await takeOver(second, attemptId)).toBe("not_asked");
    expect(await workNow()).toMatchObject({ sessionId: first });
  });

  test("when it is no session's any more", async () => {
    await opened(first, 7);
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, first));
    await settleWork(db);
    const { attemptId } = await says(second, "go on with it");
    expect(await takeOver(second, attemptId)).toBe("taken");
    expect(await workNow()).toMatchObject({ sessionId: second });
  });

  test("not one no session here ever had, nor another workspace's", async () => {
    const { attemptId } = await says(second, "go on with it");
    expect(await takeOver(second, attemptId)).toBe("unknown");

    const elsewhere = await waitWorld(db);
    await opened(first, 7);
    await sendInput(db, elsewhere.asker, elsewhere.sessionId, "go on with it");
    const call = await running(elsewhere.sessionId);
    expect(await takeOver(elsewhere.sessionId, call.attemptId)).toBe("unknown");
    expect(await workNow()).toMatchObject({ sessionId: first });
  });
});

describe("failed checks", () => {
  /** The checks of a commit, read and judged; the turns woken so far. */
  async function checked(checks: FollowedChecks) {
    await read(() => seen([], checks));
    await wake();
    return (await wokenTurns(first)).length;
  }
  /** The turn woken for them pushes a fix, and is over. */
  async function fixes() {
    await running(first);
    const commit = await pushes(first);
    await ends(first);
    await wake();
    return commit;
  }

  test("of the session's own commit are a turn, once; of anyone else's none", async () => {
    await opened(first, 7);
    expect(await checked(failedOn(sha()))).toBe(0);
    expect(await eventsOf(first)).toMatchObject([
      { state: "dropped", reason: "not_own_commit" },
    ]);
    const failure = failedOn(await pushes(first));
    expect(await checked(failure)).toBe(1);
    await fixes();
    expect(await checked(failure)).toBe(1);
  });

  test("three fixes failing in a row stop it, whatever for: no turn after, told once, until a person writes", async () => {
    await fixtureSessionThread(db, first);
    await opened(first, 7);
    expect(await checked(failedOn(await pushes(first), ["unit"]))).toBe(1);
    expect(await checked(failedOn(await fixes(), ["lint"]))).toBe(2);
    expect(await checked(failedOn(await fixes(), ["types"]))).toBe(3);
    expect(await workNow()).toMatchObject({
      fixesFailed: 2,
      ciStoppedAt: null,
    });
    expect(await checked(failedOn(await fixes(), ["e2e"]))).toBe(3);
    expect(await workNow()).toMatchObject({
      fixesFailed: 3,
      ciStoppedAt: expect.any(Date),
    });

    const stops = createPostgresCiStopStore(db);
    const [stop, ...more] = await stops.ciStopsToTell(10);
    expect(more).toEqual([]);
    expect(stop).toMatchObject({
      sessionId: first,
      number: 7,
      failed: ["e2e"],
    });
    // Another server asking at the same time tells it not once more.
    expect(await stops.ciStopsToTell(10)).toEqual([]);
    await stops.ciStopTold(stop?.workId ?? "", null);

    expect(await checked(failedOn(await pushes(first)))).toBe(3);
    expect(await stops.ciStopsToTell(10)).toEqual([]);
    const told = (await db.select().from(slackOutbox)).filter(({ body }) =>
      /고치기를 멈췄어요|stopped fixing it/.test(JSON.stringify(body)),
    );
    expect(told).toHaveLength(1);

    await says(first, "try once more");
    const commit = await pushes(first);
    await ends(first);
    expect(await checked(failedOn(commit))).toBe(4);
    expect(await workNow()).toMatchObject({
      fixesFailed: 0,
      ciStoppedAt: null,
    });
  });

  test("a fix that passed starts the count over", async () => {
    await opened(first, 7);
    await checked(failedOn(await pushes(first)));
    await checked(failedOn(await fixes()));
    expect(await workNow()).toMatchObject({ fixesFailed: 1 });
    const headSha = await fixes();
    await checked({ headSha, failure: null, facts: { head_sha: headSha } });
    expect(await workNow()).toMatchObject({
      fixesFailed: 0,
      failedChecks: null,
    });
  });
});

describe("a server that stopped", () => {
  test("before anything waited on it leaves it to be followed, once", async () => {
    await says(first, "open a pull request");
    await save(first, 7);
    await ends(first);
    await reads().armLeftOver();
    // The turn itself has a minute to.
    expect(await waitOf(first)).toBeUndefined();
    await db.update(githubWork).set({ armAt: sql`now()` });
    await reads().armLeftOver();
    await reads().armLeftOver();
    expect(await db.select().from(agentWaits)).toHaveLength(1);
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(1);
  });

  test("right after a delivery, or before it noted it, loses nothing: the next read finds the same, for one turn", async () => {
    await opened(first, 7);
    await signal();
    // It read, and stopped before it kept what it saw.
    expect(await due()).toHaveLength(1);
    await read(() => seen([review(5)]));
    await wake();
    await signal();
    await wake();
    expect(await wokenTurns(first)).toHaveLength(1);
  });
});

describe("an upgrade", () => {
  const inCatalog = (githubRepositoryId: number | null) =>
    db.insert(catalogRepositories).values({
      id: REPOSITORY,
      owner: "acme",
      name: "api",
      url: "https://github.com/acme/api",
      branch: "main",
      source: "seed",
      githubRepositoryId,
    });
  /** What the release before kept: the waits, and nothing of whose work. */
  const upgraded = async () => {
    await db.delete(githubWork);
    await client.exec(UPGRADE);
    // Run again after a failure part way, it adds nothing twice.
    await client.exec(UPGRADE);
  };

  test("goes on with the reviews followed before, and leaves off those a person turned off", async () => {
    await inCatalog(GITHUB_REPOSITORY);
    await opened(first, 7);
    await opened(second, 8);
    const off = await waitOf(second);
    if (off === undefined) throw new Error("no wait");
    await createPostgresWaitListStore(db).cancelAudited(
      { workspaceId: world.workspaceId, id: off.id },
      { principal: world.asker, receiptId: randomUUID() },
    );
    const before = await db.select().from(agentWaits).orderBy(agentWaits.id);
    await upgraded();
    expect(await db.select().from(agentWaits).orderBy(agentWaits.id)).toEqual(
      before,
    );
    expect(await workNow(7)).toMatchObject({
      sessionId: first,
      startedBy: "opened",
      repliesOffAt: null,
    });
    expect(await workNow(8)).toMatchObject({
      sessionId: second,
      repliesOffAt: expect.any(Date),
    });
    await settleWork(db);
    await reads().armLeftOver();
    await read((number) => seen([review(number)]));
    expect((await wake()).woken).toBe(1);
    expect(await wokenTurns(first)).toHaveLength(1);
    expect(await wokenTurns(second)).toEqual([]);
  });

  test("leaves a pull request two sessions followed to the later one alone, also what the other was to do next", async () => {
    await inCatalog(GITHUB_REPOSITORY);
    await opened(first, 7);
    await says(first, "and rename the file");
    await read(() => seen([review(5)]));
    await db.delete(githubWork);
    await opened(second, 7);
    await upgraded();
    expect(await works()).toMatchObject([{ sessionId: second }]);
    await ends(first);
    await wake();
    await read(() => seen([review(5)]));
    await wake();
    expect(await wokenTurns(first)).toEqual([]);
    expect(await wokenTurns(second)).toHaveLength(1);
  });

  test("makes no work of a pull request already over or of a closed session", async () => {
    await inCatalog(GITHUB_REPOSITORY);
    await opened(first, 7);
    await opened(second, 8);
    await db
      .update(agentWaits)
      .set({ state: "ended", endReason: "done", endedAt: sql`now()` })
      .where(eq(agentWaits.sessionId, first));
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, second));
    await upgraded();
    expect(await works()).toEqual([]);
  });

  test("notes the work at the next read where the repository had no number of GitHub's yet", async () => {
    await inCatalog(null);
    await opened(first, 7);
    await upgraded();
    expect(await works()).toEqual([]);
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(1);
    expect(await workNow()).toMatchObject({
      sessionId: first,
      githubRepositoryId: GITHUB_REPOSITORY,
    });
  });
});

const signal = (
  how: Partial<Parameters<typeof signalWork>[1]> = {},
): Promise<number> =>
  signalWork(db, {
    workspaceIds: [world.workspaceId],
    repositoryId: GITHUB_REPOSITORY,
    pullRequestNumbers: [7],
    headSha: null,
    ...how,
  });

describe("a webhook's delivery", () => {
  test("has it read now, many of them once", async () => {
    await opened(first, 7);
    await opened(second, 8);
    expect(await due()).toEqual([]);
    for (let n = 0; n < 100; n += 1) expect(await signal()).toBe(1);
    expect((await due()).map(({ sessionId }) => sessionId)).toEqual([first]);
    expect(await due()).toEqual([]);
  });

  test("that comes while it is read has it read once more after, and no sooner", async () => {
    await opened(first, 7);
    await signal();
    const [reading] = await due();
    if (reading === undefined) throw new Error("not due");
    for (let n = 0; n < 5; n += 1) await signal();
    expect(await due()).toEqual([]);
    await reads().record(reading, seen([]));
    const [again] = await due();
    if (again === undefined) throw new Error("not read again");
    await reads().record(again, seen([]));
    expect(await due()).toEqual([]);
  });

  test("of finished checks finds it by the commit the session pushed", async () => {
    await opened(first, 7);
    const commit = await pushes(first);
    const of = (headSha: string) => signal({ pullRequestNumbers: [], headSha });
    expect(await of(sha())).toBe(0);
    expect(await of(commit)).toBe(1);
  });

  test("for another workspace, repository or pull request is no news here", async () => {
    await opened(first, 7);
    expect(await signal({ workspaceIds: [randomUUID()] })).toBe(0);
    expect(await signal({ workspaceIds: [] })).toBe(0);
    expect(await signal({ repositoryId: 78 })).toBe(0);
    expect(await signal({ pullRequestNumbers: [8] })).toBe(0);
    expect(await due()).toEqual([]);
  });

  test("lets it be read less often only where both reviews and checks came by one", async () => {
    await opened(first, 7);
    await db.insert(catalogRepositories).values({
      id: REPOSITORY,
      owner: "acme",
      name: "api",
      url: "https://github.com/acme/api",
      branch: "main",
      source: "seed",
    });
    const connectionId = randomUUID();
    await db.insert(githubApps).values({
      id: connectionId,
      workspaceId: world.workspaceId,
      role: "author",
      appId: 7,
      slug: "werft",
      name: "Werft",
      htmlUrl: "https://github.com/apps/werft",
      apiBase: "https://api.github.com",
    });
    const comes = (event: string, more: object = {}) =>
      db.insert(githubWebhookDeliveries).values({
        id: randomUUID(),
        workspaceId: world.workspaceId,
        connectionId,
        event,
        repository: "Acme/API",
        failure: null,
        ...more,
      });
    const signalled = async () => {
      await later();
      const [one] = await due();
      if (one?.look.at !== "github") throw new Error("not due");
      await reads().record(one, seen([]));
      return one.look.followed?.signalled;
    };
    await comes("push");
    expect(await signalled()).toBe(false);
    await comes("pull_request_review");
    expect(await signalled()).toBe(false);
    await comes("check_suite", { repository: "acme/other" });
    await comes("check_suite", {
      receivedAt: new Date(Date.now() - 8 * 864e5),
    });
    expect(await signalled()).toBe(false);
    await comes("check_suite");
    expect(await signalled()).toBe(true);
  });
});
