import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionId, WaitId } from "@werft-ai/contracts";
import type {
  FollowedChecks,
  FollowedNews,
  FollowedReading,
  WaitReading,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import {
  createPostgresGitHubGateStore,
  createPostgresGitHubMcpStore,
  createPostgresWaitArmStore,
  createPostgresWaitListStore,
  createPostgresWaitReadStore,
  createPostgresWorkspaceEmergencyStopStore,
  runWaitWakes,
} from "../index.ts";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  agentUsage,
  agentWaits,
  catalogRepositories,
  githubApps,
  githubMentions,
  githubWebhookDeliveries,
  githubWork,
  hiddenSessions,
  inboundEvents,
  linkedAccounts,
  memberships,
  sessionOutcomes,
  sessionPushes,
  sessions,
  slackOutbox,
  turns,
} from "../schema.ts";
import { outsiderBefore } from "../sessions/attempt-requesters.ts";
import { memoryColumns, memorySince } from "../sessions/memory-turns.ts";
import { markMentionsSince } from "../sessions/mentions-since.ts";
import { closeSessionRow } from "../sessions/recovery-control.ts";
import { unsavedMemoryLine } from "../sessions/turn-handoff.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import {
  clearMentions,
  createPostgresCiStopStore,
  createPostgresMentionStore,
  createPostgresWorkTakeOver,
  settleWork,
  signalWork,
} from "../surface/github-work.ts";
import { idOf, person } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  armedWait,
  endTurn,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";

import { holdWaitsOfStop } from "./stop-holds.ts";
import { endWaitsOfRestart } from "./wait-ends.ts";

/**
 * Which one session a pull request is the work of, and what new things on it
 * come to: the turn of that session, and of no other.
 */

const UPGRADE = readFileSync(
  join(MIGRATIONS_FOLDER, "20261231072343_github_work.sql"),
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
  await markMentionsSince(db);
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
async function read(
  answer: (number: number) => WaitReading,
  { ownToo = true } = {},
) {
  await later();
  for (const one of await due()) {
    if (one.look.at !== "github") throw new Error(one.look.at);
    const { target } = one.look;
    if (target.commitSha !== undefined) {
      if (ownToo) throw new Error("not followed");
      continue;
    }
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
    // PGlite's clock may not have moved since the row before was written.
    .set({
      state,
      stateChangedAt: sql`clock_timestamp() + interval '1 millisecond'`,
    })
    .where(eq(sessionOutcomes.externalId, "7"));

const takeOver = async (
  sessionId: SessionId,
  attemptId: string,
  headSha = sha(),
) =>
  createPostgresWorkTakeOver(db).takeOver({
    sessionId,
    attemptId,
    repositoryId: REPOSITORY,
    githubRepositoryId: GITHUB_REPOSITORY,
    number: 7,
    headSha,
    follow: true,
  });

type Call = { sessionId: SessionId; attemptId: string };
/** What the running turn waits for with `wait_for`, and what it notes. */
const waitsFor = (
  call: Call,
  target: { commitSha: string } | { pullRequestNumber: number },
  note: string,
) =>
  createPostgresWaitArmStore(db).arm(call, {
    id: randomUUID() as never,
    target: {
      kind: "commitSha" in target ? "pr_checks" : "pr_review",
      repositoryId: REPOSITORY,
      ...target,
    },
    reading: { baseline: {}, againInMs: 0 },
    note,
    until: null,
  });
const followAgain = (call: Call) =>
  createPostgresWaitArmStore(db).followAgain(call, {
    id: randomUUID() as never,
    repositoryId: REPOSITORY,
    pullRequestNumber: 7,
  });
const turnsOff = async (sessionId: SessionId) => {
  const wait = await waitOf(sessionId);
  if (wait === undefined) throw new Error("no wait");
  await createPostgresWaitListStore(db).cancelAudited(
    { workspaceId: world.workspaceId, id: wait.id },
    { principal: world.asker, receiptId: randomUUID() },
  );
};
/** As `read`, where the session waits for a commit's checks itself too. */
async function readBoth(followed: WaitReading, checks: FollowedChecks) {
  await later();
  for (const one of await due()) {
    if (one.look.at !== "github") throw new Error(one.look.at);
    const { commitSha } = one.look.target;
    await reads().record(
      one,
      commitSha === undefined
        ? followed
        : {
            kind: "happened",
            seen: { kind: "pr_checks", headSha: commitSha },
            facts: {
              ...checks.facts,
              failed_count: 1,
              failure_shape: String(checks.failure).padStart(64, "0"),
            },
            baseline: {},
            ignored: [],
          },
    );
  }
}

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

  /** A review came while the session was at work, and that turn is over. */
  const cameAtWork = async () => {
    await opened(first, 7);
    await says(first, "and rename the file");
    await read(() => seen([review(5)]));
    await ends(first);
    // That turn may have dealt with it, so it is read again.
    expect((await wake()).woken).toBe(0);
  };

  test.each(["not_repository_writer", "nothing_to_do"] as const)(
    "goes by the newest read: %s now is no turn, and the next review is one",
    async (now) => {
      await cameAtWork();
      await read(() => seen([review(5, now)]));
      expect((await wake()).woken).toBe(0);
      expect(await eventsOf(first)).toMatchObject([
        { state: "dropped", reason: now },
      ]);
      await read(() => seen([review(5, now), review(6)]));
      expect((await wake()).woken).toBe(1);
      const [turn] = await wokenTurns(first);
      expect(turn?.message).toContain('"review_id":6,');
      expect(turn?.message).not.toContain('"review_id":5,');
    },
  );

  test("that is on GitHub no more is no turn", async () => {
    await cameAtWork();
    await read(() => seen([]));
    expect((await wake()).woken).toBe(0);
    expect(await eventsOf(first)).toMatchObject([
      { state: "dropped", reason: "nothing_to_do" },
    ]);
  });

  test("waits for a read that is let and answered", async () => {
    await cameAtWork();
    await read(() => ({ kind: "unread", againInMs: 60 * MINUTE }));
    expect((await wake()).woken).toBe(0);
    // Not asked for sooner than the refusal said.
    const next = (await waitOf(first))?.nextCheckAt?.getTime() ?? 0;
    expect(next).toBeGreaterThan(Date.now() + 50 * MINUTE);
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(1);
  });

  test("read more than five minutes ago is read again first", async () => {
    await opened(first, 7);
    await db
      .update(turns)
      .set({ endedAt: sql`now() - interval '1 hour'` })
      .where(eq(turns.sessionId, first));
    await read(() => seen([review(5)]));
    await db
      .update(githubWork)
      .set({ readAt: sql`now() - interval '6 minutes'` });
    expect((await wake()).woken).toBe(0);
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(1);
  });

  test("is no turn once it is merged", async () => {
    await cameAtWork();
    await read(() => seen([review(5)]));
    await ends7("merged");
    await settleWork(db);
    expect((await wake()).woken).toBe(0);
    expect(await waitOf(first)).toMatchObject({ state: "ended" });
  });

  test("once merged is a turn only where a person asked for its reviews, and no work again", async () => {
    await opened(first, 7);
    const call = await says(first, "go on once a review comes");
    await waitsFor(call, { pullRequestNumber: 7 }, "write the release note");
    await ends(first);
    await ends7("merged");
    await settleWork(db);
    await read(() => seen([], failedOn(sha())));
    expect((await wake()).woken).toBe(0);
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(1);
    await settleWork(db);
    expect(await works()).toMatchObject([{ endReason: "merged" }]);
  });
});

describe("going on by itself, turned off", () => {
  const off = async () => {
    await opened(first, 7);
    await turnsOff(first);
  };

  test("stays off when the pull request is closed and opened again", async () => {
    await off();
    await ends7("closed");
    await settleWork(db);
    await ends7("open");
    await settleWork(db);
    await reads().armLeftOver();
    expect(await waitOf(first)).toMatchObject({ state: "ended" });
    expect(await workNow()).toMatchObject({ repliesOffAt: expect.any(Date) });
  });

  test("is on again once a person asks for that, from where it left off", async () => {
    await opened(first, 7);
    await db.update(agentWaits).set({ baseline: { review_id: 4 } });
    await turnsOff(first);
    const call = await says(first, "go on with it by yourself again");
    expect(await followAgain(call)).toMatchObject({ outcome: "armed" });
    expect(await workNow()).toMatchObject({ repliesOffAt: null });
    expect(await waitOf(first)).toMatchObject({
      state: "waiting",
      followsReviews: true,
      note: null,
      baseline: { review_id: 4 },
    });
    await ends(first);
    await read(() => seen([review(5)]));
    expect((await wake()).woken).toBe(1);
  });

  test.each([
    ["completed", 0],
    ["interrupted", 1],
    ["failed", 1],
    ["cancelled", 1],
  ] as const)(
    "is on again after what a turn did to its end, and so not after one that was %s",
    async (status, again) => {
      await opened(first, 7);
      const failure = failedOn(await pushes(first));
      await read(() => seen([review(5), comment(3)], failure));
      expect((await wake()).woken).toBe(1);
      await running(first);
      await turnsOff(first);
      const { sequence } = await lastTurn(first);
      await endTurn(db, first, sequence, status);
      await wake();
      await followAgain(await says(first, "go on with it by yourself again"));
      await ends(first);
      const { baseline } = (await waitOf(first)) ?? {};
      expect(baseline).toEqual(
        again
          ? {}
          : {
              review_id: 5,
              submitted_at: 1_005,
              comment_id: 3,
              commented_at: 1_003,
              checks: failure.failure as number,
            },
      );
      await read(() => seen([], failure));
      expect((await wake()).woken).toBe(again);
    },
  );

  describe("and on again with its button", () => {
    const list = () => createPostgresWaitListStore(db);
    const find = (id: WaitId) => list().find(world.workspaceId, id);
    const offWait = async () => {
      const wait = await waitOf(first);
      if (wait === undefined) throw new Error("no wait");
      return wait.id;
    };
    const turnOn = async (id: WaitId, by = world.asker) =>
      list().turnOnAudited(
        { workspaceId: world.workspaceId, id },
        { principal: by, receiptId: randomUUID() },
      );

    test("may be while the pull request is open, whatever is said meanwhile, and not once it is over", async () => {
      await off();
      const id = await offWait();
      expect(await find(id)).toMatchObject({ state: "ended", canTurnOn: true });
      await says(first, "and the docs?");
      await ends(first);
      expect(await find(id)).toMatchObject({ canTurnOn: true });
      await ends7("merged");
      await settleWork(db);
      expect(await find(id)).toMatchObject({ canTurnOn: false });
      expect(await turnOn(id)).toMatchObject({
        wait: { id, state: "ended" },
        receiptId: null,
      });
      expect(await waitOf(first)).toMatchObject({ id });
    });

    test.each(["merged", "closed"] as const)(
      "may not be from when the pull request is read as %s, and may once it is open again",
      async (state) => {
        await off();
        const id = await offWait();
        await ends7(state);
        expect(await find(id)).toMatchObject({ canTurnOn: false });
        expect(await turnOn(id)).toMatchObject({ receiptId: null });
        expect(await workNow()).toMatchObject({
          repliesOffAt: expect.any(Date),
        });
        await ends7("open");
        expect(await find(id)).toMatchObject({ canTurnOn: true });
      },
    );

    test("has the state of the pull request read next once GitHub says it was closed, where no wait reads that", async () => {
      const checked = async () => {
        await db.update(sessionOutcomes).set({
          stateCheckedAt: new Date(),
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() + MINUTE),
        });
        await signal({ closed: true });
        return (
          await db
            .select()
            .from(sessionOutcomes)
            .where(eq(sessionOutcomes.externalId, "7"))
        )[0];
      };
      await opened(first, 7);
      expect(await checked()).toMatchObject({
        stateCheckedAt: expect.any(Date),
        leaseToken: expect.any(String),
      });
      await turnsOff(first);
      expect(await checked()).toMatchObject({
        stateCheckedAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
      });
    });

    /** Another owner, signed in on the web as the asker is. */
    const anotherPerson = async () => {
      const caller = await person(db, world.workspaceId, "owner");
      if (caller.actor === undefined) throw new Error("no actor");
      const webSessionId = randomUUID() as never;
      return { ...caller, actor: { ...caller.actor, webSessionId } };
    };
    const saysAs = async (by: typeof world.asker, text: string) => {
      await sendInput(db, by, first, text);
      return running(first);
    };
    /** The open ask of `by`, for the next review, as `state`. */
    const asksAs = async (
      by: typeof world.asker,
      state: "waiting" | "waking" | "held" = "waiting",
    ) => {
      const call = await saysAs(by, "merge it once it is approved");
      await createPostgresWaitArmStore(db).arm(call, {
        id: randomUUID() as never,
        target: {
          kind: "pr_review",
          repositoryId: REPOSITORY,
          pullRequestNumber: 7,
        },
        reading: { baseline: { review_id: 3 }, againInMs: MINUTE },
        note: "merge it once approved",
        until: null,
      });
      await ends(first);
      const asked = await waitOf(first);
      if (asked === undefined) throw new Error("not asked");
      await db
        .update(agentWaits)
        .set({
          state,
          ...(state !== "waiting" && { nextCheckAt: null }),
          ...(state === "held" && {
            heldAt: new Date(),
            heldReason: "work_stopped",
          }),
        })
        .where(eq(agentWaits.id, asked.id));
      return asked.id as WaitId;
    };
    const rowOf = async (id: WaitId) =>
      (await db.select().from(agentWaits).where(eq(agentWaits.id, id)))[0];
    const over = (id: WaitId) =>
      db
        .update(agentWaits)
        .set({
          state: "ended",
          endReason: "done",
          endedAt: new Date(),
          nextCheckAt: null,
          note: null,
          heldAt: null,
          heldReason: null,
        })
        .where(eq(agentWaits.id, id));

    test.each([
      ["the asker", "waiting"],
      ["another person", "waiting"],
      ["another person", "waking"],
      ["another person", "held"],
    ] as const)(
      "may not be while %s's ask waits for a review of it, %s, which stays as it is, and may once that is over",
      async (who, state) => {
        await off();
        const id = await offWait();
        const by = who === "the asker" ? world.asker : await anotherPerson();
        const asked = await asksAs(by, state);
        const before = await rowOf(asked);
        expect(before).toMatchObject({
          state,
          askedById: idOf(by),
          note: "merge it once approved",
          unasked: false,
          baseline: { review_id: 3 },
        });
        expect(await find(id)).toMatchObject({ canTurnOn: false });
        expect(await turnOn(id)).toMatchObject({ receiptId: null });
        expect(await rowOf(asked)).toEqual(before);
        expect(await workNow()).toMatchObject({
          repliesOffAt: expect.any(Date),
        });
        await over(asked);
        expect(await find(id)).toMatchObject({ canTurnOn: true });
        expect(await turnOn(id)).toMatchObject({
          receiptId: expect.any(String),
        });
        expect(await waitOf(first)).toMatchObject({
          askedById: idOf(world.asker),
          unasked: true,
          note: null,
        });
      },
    );

    test("leaves what came for another person's ask to them", async () => {
      await off();
      const id = await offWait();
      const other = await anotherPerson();
      await asksAs(other);
      await read(() => ({
        kind: "happened",
        seen: { kind: "pr_review", reviewId: "5" },
        facts: review(5).facts,
        baseline: {},
        ignored: [],
      }));
      await turnOn(id);
      expect((await wake()).woken).toBe(1);
      expect((await lastTurn(first)).requesterAuth).toMatchObject({
        root: { requester_id: idOf(other) },
      });
    });

    test("said in the session, leaves another person's open wait as it is, and turns it on once that is over", async () => {
      await off();
      const other = await anotherPerson();
      const asked = await asksAs(other);
      const before = await rowOf(asked);
      const call = await says(first, "go on with it by yourself again");
      expect(await followAgain(call)).toEqual({
        outcome: "refused",
        reason: "asked_by_another",
      });
      expect(await rowOf(asked)).toEqual(before);
      expect(await workNow()).toMatchObject({
        repliesOffAt: expect.any(Date),
      });
      await over(asked);
      expect(await followAgain(call)).toMatchObject({ outcome: "armed" });
      await ends(first);
      const on = await waitOf(first);
      const again = await saysAs(other, "go on with it by yourself");
      expect(await followAgain(again)).toEqual({
        outcome: "refused",
        reason: "on_for_another",
      });
      expect(await waitOf(first)).toEqual(on);
    });

    test("goes on as the person the one turned off went on as", async () => {
      await off();
      const id = await offWait();
      const other = await anotherPerson();
      const askerRoot = {
        requester_kind: "user" as const,
        requester_id: idOf(other),
        requester_auth: null,
      };
      await db
        .update(agentWaits)
        .set({ askedById: idOf(other), askerRoot: askerRoot as never })
        .where(eq(agentWaits.id, id));
      await turnOn(id, other);
      expect(await waitOf(first)).toMatchObject({
        state: "waiting",
        askedById: idOf(other),
        askerRoot,
      });
    });

    test("may be from the last that followed it alone", async () => {
      await off();
      const older = await offWait();
      await followAgain(await says(first, "go on with it by yourself again"));
      await ends(first);
      await turnsOff(first);
      const newer = await offWait();
      expect(newer).not.toBe(older);
      expect(await find(older)).toMatchObject({ canTurnOn: false });
      expect(await turnOn(older)).toMatchObject({ receiptId: null });
      expect(await turnOn(newer)).toMatchObject({
        receiptId: expect.any(String),
      });
    });

    const askerLeaves = () =>
      db.delete(memberships).where(eq(memberships.userId, idOf(world.asker)));

    test.each(["the asker", "a manager"])(
      "is not turned on, whoever pressed it, here %s, while who asked could not ask for it",
      async (who) => {
        await off();
        const id = await offWait();
        const by =
          who === "a manager"
            ? await person(db, world.workspaceId, "owner")
            : world.asker;
        await askerLeaves();
        expect(await turnOn(id, by)).toMatchObject({
          wait: { id, state: "ended", canTurnOn: true },
          receiptId: null,
        });
        expect(await waitOf(first)).toMatchObject({ id });
        expect(await workNow()).toMatchObject({
          repliesOffAt: expect.any(Date),
        });
      },
    );

    test.each(["before", "after"])(
      "starts no work where who asked could not ask for it any more, from %s what came was read",
      async (when) => {
        await off();
        await turnOn(await offWait());
        if (when === "before") await askerLeaves();
        await read(() => seen([review(9)]));
        if (when === "after") await askerLeaves();
        expect((await wake()).woken).toBe(0);
        expect(await wokenTurns(first)).toEqual([]);
        expect(await waitOf(first)).toMatchObject({
          state: "ended",
          endReason: "asker_gone",
        });
      },
    );

    test("not of one on, one the session closed, nor one hidden till it is restored", async () => {
      await opened(first, 7);
      const id = await offWait();
      expect(await find(id)).toMatchObject({ canTurnOn: false });
      await turnsOff(first);
      const hiddenId = randomUUID();
      await db
        .insert(hiddenSessions)
        .values({ sessionId: first, hiddenId, relation: "own" });
      expect(await find(id)).toMatchObject({ canTurnOn: false });
      await db.delete(hiddenSessions);
      expect(await find(id)).toMatchObject({ canTurnOn: true });
      const [session] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, first));
      if (session === undefined) throw new Error("no session");
      await db.transaction((tx) => closeSessionRow(tx, session, new Date()));
      expect(await find(id)).toMatchObject({ canTurnOn: false });
    });

    test("goes on for the same person whoever pressed it, once, with who did in the receipt", async () => {
      await off();
      const id = await offWait();
      const before = await waitOf(first);
      const manager = await person(db, world.workspaceId, "owner");
      const pressed = await turnOn(id, manager);
      expect(pressed).toMatchObject({
        wait: {
          state: "waiting",
          followsReviews: true,
          askedBy: { kind: "user", id: idOf(world.asker) },
          canTurnOn: false,
        },
        receiptId: expect.any(String),
      });
      expect(await workNow()).toMatchObject({
        repliesOffAt: null,
        armAt: null,
      });
      expect(await waitOf(first)).toMatchObject({
        unasked: true,
        armedTurnSequence: before?.armedTurnSequence as number,
      });
      expect(await find(id)).toMatchObject({ canTurnOn: false });
      expect(await turnOn(id, manager)).toMatchObject({ receiptId: null });
      const receipts = await db
        .select()
        .from(schema.receipts)
        .where(eq(schema.receipts.operation, "turn_on_wait"));
      expect(receipts).toHaveLength(1);
      expect(JSON.stringify(receipts[0]?.actor)).toContain(idOf(manager));
    });

    test("goes on with what comes from then on, not with what came or had failed while it was off", async () => {
      await opened(first, 7);
      const commit = await pushes(first);
      await turnsOff(first);
      const pressedAt = Date.now();
      await turnOn(await offWait());
      // What the read of GitHub counts as new.
      const { baseline } = (await waitOf(first)) ?? {};
      for (const since of [baseline?.submitted_at, baseline?.commented_at]) {
        expect(Number(since)).toBeWithin(pressedAt - 2_000, pressedAt + 60_000);
      }
      const old = failedOn(commit);
      await read(() => seen([], old));
      expect((await wake()).woken).toBe(0);
      await read(() => seen([], old));
      expect((await wake()).woken).toBe(0);
      await read(() => seen([review(9)], old));
      expect((await wake()).woken).toBe(1);
      await running(first);
      await ends(first);
      await wake();
      await read(() => seen([], failedOn(commit)));
      expect((await wake()).woken).toBe(1);
    });
  });

  test("stays off when a person asks for one review: that one is a turn, and no other", async () => {
    await off();
    const call = await says(first, "look at the next review only");
    await waitsFor(call, { pullRequestNumber: 7 }, "deal with that review");
    await ends(first);
    expect(await waitOf(first)).toMatchObject({ followsReviews: false });
    expect(await workNow()).toMatchObject({ repliesOffAt: expect.any(Date) });
    await read(() => ({
      kind: "happened",
      seen: { kind: "pr_review", reviewId: "5" },
      facts: review(5).facts,
      baseline: {},
      ignored: [],
    }));
    expect((await wake()).woken).toBe(1);
    await running(first);
    await ends(first);
    await wake();
    expect(await waitOf(first)).toMatchObject({ state: "ended" });
  });

  test("is not turned on by a turn no person asked for, nor for another session's", async () => {
    await opened(first, 7);
    await read(() => seen([review(5)]));
    await wake();
    const woken = await running(first);
    expect(await followAgain(woken)).toEqual({
      outcome: "refused",
      reason: "not_asked_now",
    });
    const other = await says(second, "go on with it by yourself");
    expect(await followAgain(other)).toEqual({
      outcome: "refused",
      reason: "not_its_work",
    });
    expect(await waitOf(second)).toBeUndefined();
  });
});

describe("a hidden conversation, until it is restored", () => {
  const hiding = () => createPostgresConversationHiding(db, "disabled");
  const act = () => ({
    workspaceId: world.workspaceId,
    userId: idOf(world.asker),
    principal: world.asker,
    viewer: {
      userId: idOf(world.asker),
      apiKeyId: null,
      keyAgentId: null,
      agentIds: [world.agentId],
      privateChannels: [],
    },
    receiptId: randomUUID(),
    reasonWritten: false,
  });
  const hide = async () => {
    const hidden = await hiding().hide({
      ...act(),
      ref: { by: "id", id: first },
    });
    if (hidden.outcome !== "hidden") throw new Error(hidden.outcome);
    return hidden.hiddenId;
  };
  const restore = async (hiddenId: string) =>
    expect(await hiding().restore({ ...act(), hiddenId })).toEqual({
      outcome: "done",
    });
  const armNow = async () => {
    await db.update(githubWork).set({ armAt: sql`now()` });
    await reads().armLeftOver();
  };

  test("is not woken by news of its pull request", async () => {
    await opened(first, 7);
    await read(() => seen([review(5)]));
    const hiddenId = randomUUID();
    await db
      .insert(hiddenSessions)
      .values({ sessionId: first, hiddenId, relation: "own" });
    expect((await wake()).woken).toBe(0);
    expect(await wokenTurns(first)).toEqual([]);
    await db
      .delete(hiddenSessions)
      .where(eq(hiddenSessions.hiddenId, hiddenId));
    expect((await wake()).woken).toBe(1);
  });

  test("starts to follow no pull request", async () => {
    await says(first, "open a pull request");
    await save(first, 7);
    await ends(first);
    await hide();
    await armNow();
    expect(await waitOf(first)).toBeUndefined();
    expect(await workNow()).toMatchObject({ armAt: null });
  });

  test("and then follows it once a person asks for that", async () => {
    await says(first, "open a pull request");
    await save(first, 7);
    await ends(first);
    await opened(second, 8);
    await restore(await hide());
    expect(await workNow()).toMatchObject({
      armAt: null,
      repliesOffAt: expect.any(Date),
    });
    expect(await workNow(8)).toMatchObject({ repliesOffAt: null });
    const call = await says(first, "go on with it by yourself");
    expect(await followAgain(call)).toMatchObject({ outcome: "armed" });
    await ends(first);
    await read(() => seen([review(5)]));
    await wake();
    expect(await wokenTurns(first)).toHaveLength(1);
  });
});

describe("a turn that goes on by itself", () => {
  /** As a tool call and a push are both judged. */
  const unasked = async () => {
    const tool = await createPostgresGitHubMcpStore(db).sessionState(
      first,
      randomUUID(),
    );
    const push = await createPostgresGitHubGateStore(db).context(first);
    expect(push?.unasked).toBe(tool?.unasked);
    return tool?.unasked;
  };
  /** A review came, and its turn runs. */
  const goesOn = async (id = 5) => {
    await read(() => seen([review(id)]), { ownToo: false });
    expect((await wake()).woken).toBe(1);
    return running(first);
  };
  /** As the release before kept its waits: with no word on who asked. */
  const keptBefore = () => db.update(agentWaits).set({ unasked: false });
  /** A person asked what to do with its next review, in a turn that is over. */
  const asksOfReviews = async () => {
    const call = await says(first, "merge it once it is approved");
    await waitsFor(call, { pullRequestNumber: 7 }, "merge it once approved");
    const commit = await pushes(first);
    await ends(first);
    return commit;
  };
  const ASKED = { note: "merge it once approved", unasked: false };

  test("is one no person asked for, and so is what it waits for next; a person's own turn is theirs", async () => {
    await opened(first, 7);
    expect(await unasked()).toBe(false);
    const call = await goesOn();
    expect(await unasked()).toBe(true);
    const commit = await pushes(first);
    await waitsFor(call, { commitSha: commit }, "merge it once CI passes");
    await ends(first);
    // Between turns it is still of the last one that ran.
    expect(await unasked()).toBe(true);
    await wake();
    await readBoth(seen([]), failedOn(commit));
    expect((await wake()).woken).toBe(1);
    await running(first);
    expect(await unasked()).toBe(true);
    await ends(first);
    await sendInput(db, world.asker, first, "merge it");
    expect(await unasked()).toBe(true);
    await running(first);
    expect(await unasked()).toBe(false);
  });

  test("a wait a person asked for stays theirs, with what they asked for, when it is moved to a fix", async () => {
    await opened(first, 7);
    const call = await says(first, "merge it once CI passes");
    const before = await pushes(first);
    await waitsFor(call, { commitSha: before }, "merge it");
    await ends(first);
    const own = await goesOn();
    const fix = await pushes(first);
    await waitsFor(own, { commitSha: fix }, "look at CI");
    await ends(first);
    const waits = await db
      .select()
      .from(agentWaits)
      .where(eq(agentWaits.targetKind, "pr_checks"));
    expect(waits).toMatchObject([
      { commitSha: fix, note: "merge it", unasked: false },
    ]);
    await wake();
    await readBoth(seen([]), failedOn(fix));
    expect((await wake()).woken).toBe(1);
    await running(first);
    expect(await unasked()).toBe(false);
  });

  test("for failed checks leaves what a person asked of the reviews to the turn a review wakes", async () => {
    await opened(first, 7);
    const commit = await asksOfReviews();
    await read(() => ({ ...seen([comment(3)], failedOn(commit)) }));
    expect((await wake()).woken).toBe(1);
    expect((await lastTurn(first)).message).not.toContain(ASKED.note);
    await running(first);
    expect(await unasked()).toBe(true);
    await ends(first);
    await wake();
    expect(await waitOf(first)).toMatchObject({ state: "waiting", ...ASKED });

    await goesOn();
    expect((await lastTurn(first)).message).toContain(ASKED.note);
    expect(await unasked()).toBe(false);
    await ends(first);
    await wake();
    expect(await waitOf(first)).toMatchObject({ state: "waiting", note: null });

    // Asked again of the reviews after that one.
    const next = await asksOfReviews();
    await read(() => seen([], failedOn(next)));
    expect((await wake()).woken).toBe(1);
    await running(first);
    await ends(first);
    await wake();
    expect(await waitOf(first)).toMatchObject({ state: "waiting", ...ASKED });
  });

  test.each([
    ["failed checks", false],
    ["a review", true],
  ] as const)(
    "for %s, over as an emergency stop or a restart comes, does with what was asked of the reviews as at any end",
    async (_, reviewed) => {
      await opened(first, 7);
      const commit = await asksOfReviews();
      await read(() =>
        reviewed ? seen([review(5)]) : seen([], failedOn(commit)),
      );
      expect((await wake()).woken).toBe(1);
      await running(first);
      await ends(first);
      const kept = { note: reviewed ? null : ASKED.note };
      await db.transaction(async (tx) => {
        await holdWaitsOfStop(
          tx,
          sql`w.session_id = ${first}::uuid`,
          async () => {},
        );
        const [held] = await tx.select().from(agentWaits);
        expect(held).toMatchObject({ state: "held", ...kept });
      });
      await db.update(agentWaits).set({
        state: "waking",
        note: ASKED.note,
        heldReason: null,
        heldAt: null,
      });
      await db.transaction((tx) =>
        endWaitsOfRestart(tx, { sessionId: first, now: new Date() }),
      );
      expect(await waitOf(first)).toMatchObject({ state: "ended", ...kept });
    },
  );

  test("stays so while a person's message in line is taken back", async () => {
    await opened(first, 7);
    await goesOn();
    await sendInput(db, world.asker, first, "wait");
    const { sequence } = await lastTurn(first);
    await db
      .update(turns)
      .set({ status: "cancelled", endedAt: new Date() })
      .where(and(eq(turns.sessionId, first), eq(turns.sequence, sequence)));
    expect(await unasked()).toBe(true);
  });

  test("sets a time no person asked for", async () => {
    await opened(first, 7);
    const call = await goesOn();
    const armed = await createPostgresWaitArmStore(db).armTime(
      call,
      {
        id: randomUUID() as never,
        at: { afterMinutes: 5 } as never,
        note: "merge it then",
      },
      (async () => "Asia/Seoul") as never,
    );
    expect(armed.outcome).toBe("armed");
    const times = (await db.select().from(agentWaits)).filter(
      ({ dueAt }) => dueAt !== null,
    );
    expect(times).toMatchObject([{ unasked: true }]);
  });

  test("is not the run of a person's own routine, nor the turn of the time it sets", async () => {
    const call = await says(first, "look at what is new and tell me");
    const { sequence, requesterId, requesterAuth } = await lastTurn(first);
    await db
      .update(turns)
      .set({
        sentByPerson: false,
        requesterKind: "agent",
        requesterId: world.agentId,
        requesterAuth: {
          method: "person_routine",
          routine_id: randomUUID(),
          root: {
            requester_kind: "user",
            requester_id: requesterId,
            requester_auth: requesterAuth,
            via: [],
          },
        },
      })
      .where(and(eq(turns.sessionId, first), eq(turns.sequence, sequence)));
    expect(await unasked()).toBe(false);
    const armed = await createPostgresWaitArmStore(db).armTime(
      call,
      {
        id: randomUUID() as never,
        at: { afterMinutes: 5 } as never,
        note: "look once more",
      },
      (async () => "Asia/Seoul") as never,
    );
    expect(armed.outcome).toBe("armed");
    expect(await waitOf(first)).toMatchObject({
      unasked: false,
      askedById: requesterId,
    });
    await ends(first);
    await db.execute(sql`UPDATE agent_waits SET due_at = now(),
      due_check_at = now() - interval '1 second'`);
    for (const one of await due()) {
      if (one.look.at !== "time") throw new Error(one.look.at);
      await reads().record(one, one.look.reading);
    }
    expect((await wake()).woken).toBe(1);
    await running(first);
    expect((await lastTurn(first)).requesterAuth).toMatchObject({
      method: "wait",
      root: { requester_kind: "user", requester_id: requesterId },
    });
    expect(await unasked()).toBe(false);
  });

  test("is no person's from a wait the release before kept either", async () => {
    await opened(first, 7);
    await keptBefore();
    await goesOn();
    expect(await unasked()).toBe(true);
  });

  test("nor is what it notes for the next review there", async () => {
    await opened(first, 7);
    await keptBefore();
    const call = await goesOn();
    await waitsFor(call, { pullRequestNumber: 7 }, "merge it once approved");
    await ends(first);
    await wake();
    await goesOn(6);
    expect(await unasked()).toBe(true);
  });

  test("nor is one after another of the fixes it waits on", async () => {
    await opened(first, 7);
    let call = await goesOn();
    for (let n = 0; n < 2; n += 1) {
      const commit = await pushes(first);
      await waitsFor(call, { commitSha: commit }, "merge it once CI passes");
      await ends(first);
      await wake();
      await readBoth(seen([]), failedOn(commit));
      expect((await wake()).woken).toBe(1);
      call = await running(first);
      expect(await unasked()).toBe(true);
    }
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

  test.each([
    ["opened, with no work of it kept", false],
    ["had as its work, over now", true],
  ] as const)(
    "not one a session of another workspace %s",
    async (_, hadWork) => {
      const elsewhere = await waitWorld(db);
      await sendInput(db, elsewhere.asker, elsewhere.sessionId, "open one");
      await createPostgresPullRequests(db).savePullRequest({
        ownerId: elsewhere.workspaceId,
        sessionId: elsewhere.sessionId,
        actor: elsewhere.asker as never,
        repositoryId: REPOSITORY,
        number: 7,
        url: "https://github.com/acme/api/pull/7",
        title: "Retry failed payments",
        head: "fix/7",
        base: "main",
        created: true,
        githubRepositoryId: GITHUB_REPOSITORY,
        follow: true,
      });
      if (hadWork) {
        await db
          .update(githubWork)
          .set({ endedAt: new Date(), endReason: "session_ended" });
        await db.execute(sql`UPDATE receipts SET result = result - 'created'`);
      } else {
        await db.delete(githubWork);
      }
      const { attemptId } = await says(second, "go on with it");
      expect(await takeOver(second, attemptId)).toBe("unknown");
    },
  );

  test("not one that sessions only found open", async () => {
    const { attemptId } = await says(first, "open a pull request");
    await save(first, 7, { created: false });
    expect(await takeOver(first, attemptId)).toBe("unknown");
    const other = await says(second, "go on with it");
    expect(await takeOver(second, other.attemptId)).toBe("unknown");
    expect(await works()).toEqual([]);
  });

  test("the one that had it waits for no commit of it any more, and goes on with those of other branches", async () => {
    const call = await says(first, "push, and open a pull request");
    const commit = await pushes(first);
    const head = sha();
    for (const [repositoryId, commitSha] of [
      [REPOSITORY, commit],
      ["acme/web", commit],
    ] as const) {
      await createPostgresWaitArmStore(db).arm(call, {
        id: randomUUID() as never,
        target: { kind: "pr_checks", repositoryId, commitSha },
        reading: { baseline: {}, againInMs: 0 },
        note: "fix what failed",
        until: null,
      });
    }
    await save(first, 7);
    await ends(first);
    const openCommits = async () =>
      (
        await db
          .select()
          .from(agentWaits)
          .where(
            and(
              eq(agentWaits.sessionId, first),
              eq(agentWaits.targetKind, "pr_checks"),
              ne(agentWaits.state, "ended"),
            ),
          )
      ).map(({ repositoryId }) => repositoryId);
    expect((await openCommits()).sort()).toEqual([REPOSITORY, "acme/web"]);
    const { attemptId } = await says(second, "go on with it");
    expect(await takeOver(second, attemptId, head)).toBe("taken");
    expect(await openCommits()).toEqual(["acme/web"]);
  });

  test.each(["its head", "another branch's"] as const)(
    "a wait for a commit that session did not push: %s",
    async (which) => {
      const call = await says(first, "open a pull request");
      const commit = sha();
      await waitsFor(call, { commitSha: commit }, "fix what failed");
      await save(first, 7);
      await ends(first);
      const { attemptId } = await says(second, "go on with it");
      const head = which === "its head" ? commit : sha();
      expect(await takeOver(second, attemptId, head)).toBe("taken");
      expect((await waitOf(first))?.state).toBe(
        which === "its head" ? "ended" : "waiting",
      );
    },
  );

  test("one that waited for its next review for a person goes on with every one, and with what they asked", async () => {
    await opened(first, 7);
    const call = await says(second, "tell me once a review comes");
    await waitsFor(call, { pullRequestNumber: 7 }, "tell them");
    expect(await takeOver(second, call.attemptId)).toBe("taken");
    expect(await waitOf(second)).toMatchObject({
      state: "waiting",
      followsReviews: true,
      note: "tell them",
      unasked: false,
    });
  });
});

/** A comment on GitHub that calls the agent is the first session's turn, and runs. */
async function calledOn({
  asksChange = false,
  authorId = randomInt(1_000, 1_000_000),
  sessionId = first,
} = {}) {
  const store = createPostgresMentionStore(db);
  const comment = randomInt(1_000, 1_000_000);
  await store.take(
    {
      workspaceId: world.workspaceId,
      repositoryId: REPOSITORY,
      githubRepositoryId: GITHUB_REPOSITORY,
      number: 7,
      source: "comment",
      commentId: comment,
    },
    { id: authorId, login: "mina", isBot: false },
    { at: new Date(), headSha: null, base: "main" },
  );
  const [mention] = await store.due(1);
  if (mention === undefined) throw new Error("no mention");
  expect(
    await store.hand(mention, {
      sessionId,
      message: "A comment on GitHub called you.",
      asksChange,
    }),
  ).toMatchObject({ outcome: "queued" });
  return { ...(await running(sessionId)), mentionId: mention.id };
}

describe("a turn a comment on GitHub asked for", () => {
  const judged = async () => {
    const context = await createPostgresGitHubGateStore(db).context(first);
    return { mention: context?.mention, unasked: context?.unasked };
  };
  const links = async (authorId: number) => {
    const who = await person(db, world.workspaceId, "member");
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      userId: idOf(who),
      provider: "github",
      externalTenant: "github.com",
      externalUserId: String(authorId),
      verifiedVia: "github_oauth",
      verifiedAt: new Date(),
    });
    return who;
  };

  const into = { repositoryId: REPOSITORY, number: 7, base: "main" };

  test("has a merge judged by who wrote it, not by the owner who first asked for the work", async () => {
    await opened(first, 7);
    expect(await judged()).toEqual({ mention: undefined, unasked: false });
    const authorId = 41;
    await calledOn({ authorId });
    expect(await judged()).toEqual({
      mention: { authorId, permitted: false, into },
      unasked: false,
    });
    await links(authorId);
    expect((await judged()).mention).toEqual({
      authorId,
      permitted: true,
      into,
    });
    await db.insert(agentUsage).values({
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      scope: "private",
    });
    expect((await judged()).mention).toEqual({
      authorId,
      permitted: false,
      into,
    });
  });

  test("so is a merge once its checks pass, in the turn they wake; a person's own message is theirs again", async () => {
    await opened(first, 7);
    const authorId = 41;
    const who = await links(authorId);
    const call = await calledOn({ authorId });
    const commit = await pushes(first);
    await waitsFor(call, { commitSha: commit }, "merge it once CI passes");
    await ends(first);
    await wake();
    await readBoth(seen([]), failedOn(commit));
    expect((await wake()).woken).toBe(1);
    await running(first);
    expect(await judged()).toEqual({
      mention: { authorId, permitted: true, into },
      unasked: false,
    });
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(who)));
    expect((await judged()).mention).toEqual({
      authorId,
      permitted: false,
      into,
    });
    await ends(first);
    await says(first, "merge it");
    expect((await judged()).mention).toBeUndefined();
  });

  test("once cleared for an older release, no pull request of its is followed by itself later, and another's is", async () => {
    await running(first);
    await ends(first);
    await calledOn();
    await save(first, 7);
    await ends(first);
    await says(second, "open one of your own");
    await save(second, 8);
    await ends(second);
    expect((await clearMentions(db)).sessionsAtWork).toEqual([]);
    // Of all: a pass that had read the first before then sets its time again.
    await db.execute(
      sql`UPDATE github_work SET arm_at = now() - interval '1 second'`,
    );
    await reads().armLeftOver();
    expect(await waitOf(first)).toBeUndefined();
    expect(await waitOf(second)).toMatchObject({ followsReviews: true });
    expect(await workNow()).toMatchObject({
      armAt: null,
      repliesOffAt: expect.any(Date),
    });
  });

  describe("and the agent's memory", () => {
    const at = (sequence: number) =>
      and(eq(turns.sessionId, first), eq(turns.sequence, sequence));
    /** Hands the session's newest turn the memory it is judged to have. */
    const handed = async () => {
      const { sequence } = await lastTurn(first);
      const memory = await memorySince(db, first, sequence, {
        audiences: async () => [],
      });
      await db.update(turns).set(memoryColumns(memory)).where(at(sequence));
      await ends(first);
      return {
        reads: memory.read.length > 0,
        writes: memory.write !== null,
        saving: memory.saving,
      };
    };
    const asks = async () => {
      await says(first, "remember that we deploy on Fridays");
      return handed();
    };
    const saves = { reads: true, writes: true, saving: "here" as const };

    beforeEach(async () => {
      await db
        .update(agents)
        .set({ memoryAccess: "read_write" })
        .where(eq(agents.id, world.agentId));
      await running(first);
      await handed();
    });

    const after = { reads: true, writes: false, saving: "new_thread" as const };

    test("called by one whose account is linked: the turn reads it, and a member's turn after saves", async () => {
      expect(await asks()).toEqual(saves);
      await links(41);
      await calledOn({ authorId: 41 });
      expect(await handed()).toMatchObject({ reads: true, writes: false });
      expect(await asks()).toEqual(saves);
    });

    test("called by one with no linked account, nothing is saved from then on, and a member who asks hears of a new session", async () => {
      await calledOn();
      expect(await handed()).toMatchObject({ reads: false, writes: false });
      expect(await asks()).toEqual(after);
      expect(unsavedMemoryLine(after.saving, "session")).toContain(
        "you cannot save to memory in this session, and ask them to say it again in a new session",
      );
    });

    test("the same as after a Slack guest's words", async () => {
      await says(first, "a guest's post");
      await db
        .update(turns)
        .set({
          textAuthors: [
            { kind: "slack_user", team_id: "T1", id: "U1", standing: "guest" },
          ],
        })
        .where(at((await lastTurn(first)).sequence));
      await handed();
      expect(await asks()).toEqual(after);
    });

    test.each([
      ["taken back", { status: "revoked", revokedAt: new Date() }],
      ["with another host", { externalTenant: "github.example" }],
      ["with another service", { provider: "slack" }],
    ])("a link %s counts as none", async (_, link) => {
      await links(41);
      await db
        .update(linkedAccounts)
        .set({
          ...link,
          ...("status" in link ? { revokedReason: "unlinked" } : {}),
        } as Partial<typeof linkedAccounts.$inferInsert>)
        .where(eq(linkedAccounts.externalUserId, "41"));
      await calledOn({ authorId: 41 });
      await handed();
      expect(await asks()).toEqual(after);
    });

    test("nor does a link in another workspace", async () => {
      const other = await waitWorld(db);
      await links(41);
      await db
        .update(linkedAccounts)
        .set({ workspaceId: other.workspaceId, userId: idOf(other.asker) })
        .where(eq(linkedAccounts.externalUserId, "41"));
      await calledOn({ authorId: 41 });
      await handed();
      expect(await asks()).toEqual(after);
    });

    test("only its memory: what the session's tools are lent stays as it was", async () => {
      await calledOn();
      await ends(first);
      expect(await outsiderBefore(db, first, null)).toBe(false);
      expect(await outsiderBefore(db, first, null, "for_memory")).toBe(true);
    });

    describe("where work it handed on comes back", () => {
      let last = 0;
      /** `from` handed `to` work that ended, or that asks something. */
      const handsOn = async (
        from: SessionId,
        to: SessionId,
        kind: "result" | "question",
        endReason = "done",
      ) => {
        const id = randomUUID();
        last += 1;
        // The two sessions are of one agent here, which no handoff is.
        await client.exec("SET session_replication_role = replica");
        await db.execute(sql`
          INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
            receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
            asked_by_user_id, person_wrote_at, state, receiver_session_id,
            opened_at, ended_at, end_reason)
          VALUES (${id}::uuid, ${world.workspaceId}::uuid,
            ${world.agentId}::uuid, ${randomUUID()}::uuid, ${from}::uuid, 1,
            ${`handed-${last}`}, ${idOf(world.asker)}::uuid, now(),
            ${kind === "result" ? "ended" : "asking"}, ${to}::uuid, now(),
            ${kind === "result" ? sql`clock_timestamp()` : null},
            ${kind === "result" ? endReason : null})`);
        await db.execute(sql`
          INSERT INTO handoff_messages (handoff_id, sequence, kind, written_key,
            body, created_at)
          VALUES (${id}::uuid, 1, ${kind}, ${kind}, 'It is 1,204.',
            clock_timestamp())`);
        await client.exec("SET session_replication_role = origin");
        return id;
      };
      /** What `to` was handed comes back to `from`, whose next turn takes it. */
      const comesBack = async (
        from: SessionId,
        to: SessionId,
        kind: "result" | "question" = "result",
      ) => {
        const id = await handsOn(from, to, kind);
        await says(from, "what came back");
        await db.execute(sql`UPDATE handoff_messages
          SET delivered_at = clock_timestamp() WHERE handoff_id = ${id}::uuid`);
        await db.execute(sql`UPDATE agent_handoffs
          SET end_told_at = clock_timestamp()
          WHERE id = ${id}::uuid AND state = 'ended'`);
        await (from === first ? handed() : ends(from));
        return id;
      };
      /** `from` stops what it handed `to`; what that wrote is told to no turn. */
      const stopped = async (from: SessionId, to: SessionId, told = false) => {
        const id = await handsOn(from, to, "result", "giver_stopped");
        if (told) {
          await db.execute(sql`UPDATE agent_handoffs
            SET end_told_at = clock_timestamp() WHERE id = ${id}::uuid`);
        }
        return id;
      };
      const called = async (of = second, authorId?: number) => {
        await running(of);
        await ends(of);
        await calledOn({
          sessionId: of,
          ...(authorId === undefined ? {} : { authorId }),
        });
        await ends(of);
      };

      test.each(["result", "question"] as const)(
        "a %s from a session called before then by one with no linked account: nothing is saved from then on",
        async (kind) => {
          await called();
          expect(await asks()).toEqual(saves);
          await comesBack(first, second, kind);
          expect(await asks()).toEqual(after);
        },
      );

      test("by one whose account is linked, it is saved", async () => {
        await links(41);
        await called(second, 41);
        await comesBack(first, second);
        expect(await asks()).toEqual(saves);
      });

      test("what came back before the call is saved as ever", async () => {
        await comesBack(first, second);
        await called();
        expect(await asks()).toEqual(saves);
      });

      test("a turn that had ended by then may still be saved of", async () => {
        await called();
        await asks();
        const { sequence } = await lastTurn(first);
        await comesBack(first, second);
        const { write } = await memorySince(db, first, sequence, {
          audiences: async () => [],
        });
        expect(write).not.toBeNull();
      });

      test("through a session between them it is the same", async () => {
        const third = await waitSession(db, world);
        await called(third);
        await running(second);
        await ends(second);
        await comesBack(second, third);
        await comesBack(first, second);
        expect(await asks()).toEqual(after);
      });

      test("what one session writes at two times counts as of the later one", async () => {
        const third = await waitSession(db, world);
        await running(third);
        await ends(third);
        const id = await comesBack(second, third, "question");
        await called(third);
        await ends(third);
        await db.execute(sql`UPDATE agent_handoffs SET state = 'ended',
          end_reason = 'done', ended_at = clock_timestamp()
          WHERE id = ${id}::uuid`);
        await says(second, "its result");
        await db.execute(sql`UPDATE agent_handoffs
          SET end_told_at = clock_timestamp() WHERE id = ${id}::uuid`);
        await ends(second);
        await comesBack(first, second);
        expect(await asks()).toEqual(after);
      });

      test.each(["the first", "the last"])(
        "so it does where that comes back by two ways, and the later one is read %s",
        async (way) => {
          // No session is handed work twice now: that is for one that was.
          await client.exec(`ALTER TABLE agent_handoffs
            DROP CONSTRAINT agent_handoffs_receiver_session_uniq`);
          const third = await waitSession(db, world);
          const [early, late] =
            way === "the first" ? [second, first] : [first, second];
          await running(third);
          await ends(third);
          await running(second);
          await ends(second);
          await comesBack(early, third, "question");
          await called(third);
          await comesBack(late, third);
          await comesBack(first, second);
          expect(await asks()).toEqual(after);
        },
      );

      describe("of work it stopped, as soon as it did", () => {
        test.each(["told of", "not told of yet"])(
          "%s, nothing is saved from then on",
          async (told) => {
            await called();
            expect(await asks()).toEqual(saves);
            await stopped(first, second, told === "told of");
            expect(await asks()).toMatchObject({ reads: false, writes: false });
            expect(await asks()).toEqual(after);
          },
        );

        test("nor by the turn that stopped it, with more in line behind", async () => {
          await called();
          await says(first, "stop it");
          const { sequence } = await lastTurn(first);
          await stopped(first, second);
          await sendInput(db, world.asker, first, "and this");
          const { write } = await memorySince(db, first, sequence, {
            audiences: async () => [],
          });
          expect(write).toBeNull();
        });

        test("through a session between them it is the same", async () => {
          const third = await waitSession(db, world);
          await called(third);
          await running(second);
          await ends(second);
          await stopped(second, third);
          await comesBack(first, second);
          expect(await asks()).toEqual(after);
        });

        test("one the session between them stopped only after it answered is not", async () => {
          const third = await waitSession(db, world);
          await called(third);
          await running(second);
          await ends(second);
          await comesBack(first, second);
          await stopped(second, third);
          expect(await asks()).toEqual(saves);
        });

        test("what ended otherwise and was told to no turn is not", async () => {
          await called();
          const id = await stopped(first, second);
          await db.execute(sql`UPDATE agent_handoffs SET end_reason = 'failed'
            WHERE id = ${id}::uuid`);
          expect(await asks()).toEqual(saves);
        });
      });

      test("but not by what came back to that one only after it answered", async () => {
        const third = await waitSession(db, world);
        await called(third);
        await running(second);
        await ends(second);
        await comesBack(first, second);
        await comesBack(second, third);
        expect(await asks()).toEqual(saves);
      });

      test("what its tools are lent stays as it was", async () => {
        await called();
        await comesBack(first, second);
        expect(await outsiderBefore(db, first, null)).toBe(false);
      });
    });
  });

  /** The comment's row, as the pass over them finds it. */
  const mentionNow = async (id: string) => {
    await db.update(githubMentions).set({ nextTryAt: new Date(0) });
    const found = await createPostgresMentionStore(db).due(10);
    const mention = found.find((one) => one.id === id);
    if (mention === undefined) throw new Error("no mention");
    return mention;
  };

  describe("and the calls around it", () => {
    const called = async (commentId: number) => {
      await createPostgresMentionStore(db).take(
        {
          workspaceId: world.workspaceId,
          repositoryId: REPOSITORY,
          githubRepositoryId: GITHUB_REPOSITORY,
          number: 7,
          source: "comment",
          commentId,
        },
        { id: 41, login: "mina", isBot: false },
        { at: new Date(Date.now() - MINUTE), headSha: null, base: null },
      );
      const [row] = await db
        .select()
        .from(githubMentions)
        .where(eq(githubMentions.commentId, commentId));
      if (row === undefined) throw new Error("no mention");
      return row;
    };
    const waits = (mention: Awaited<ReturnType<typeof called>>) =>
      createPostgresMentionStore(db).waits(
        mention,
        { sessionId: first, agentId: world.agentId, asksChange: false },
        new Date(0),
      );

    test("of two that wait for a session the one written first is next", async () => {
      await waits(await called(1));
      await waits(await called(2));
      const due = await createPostgresMentionStore(db).due(10);
      expect(due.map(({ commentId }) => commentId)).toEqual([1]);
    });

    test("a stop that names an agent passed by what was asked of it before, and nothing after", async () => {
      const store = createPostgresMentionStore(db);
      const { agentId } = world;
      const calls = [await called(1), await called(2), await called(3)];
      const [before, stop, later] = calls;
      if (!before || !stop || !later) throw new Error("no calls");
      const asks = { named: agentId, agentId };
      await store.itsTurn(before, { ...asks, asksStop: false });
      await store.itsTurn(later, { ...asks, asksStop: false });
      await store.itsTurn(stop, { ...asks, asksStop: true });
      expect((await store.passedBy(stop, agentId)).map(({ id }) => id)).toEqual(
        [before.id],
      );
    });

    test("a stop already done is known by a call it ended without a word, of the agent it is for", async () => {
      const store = createPostgresMentionStore(db);
      const request = await called(1);
      const { agentId } = world;
      await store.settle(request, "stopped", { agentId });
      const stop = await called(2);
      const ended = (change: Partial<typeof githubMentions.$inferInsert>) =>
        db
          .update(githubMentions)
          .set({
            outcome: "stopped",
            answerId: null,
            calledAt: request.calledAt,
            settledAt: new Date(),
            ...change,
          })
          .where(eq(githubMentions.id, request.id));
      expect(await store.calledOff(stop, null)).toBe(true);
      expect(await store.calledOff(stop, agentId)).toBe(true);
      expect(await store.calledOff(stop, randomUUID())).toBe(false);
      for (const change of [
        { answerId: 9 },
        { outcome: "answered" as const },
        { settledAt: new Date(+stop.calledAt - MINUTE) },
        { calledAt: new Date(+stop.calledAt + MINUTE) },
      ]) {
        await ended(change);
        expect(await store.calledOff(stop, null)).toBe(false);
      }
      await ended({});
      expect(await store.calledOff(stop, null)).toBe(true);
    });

    /** One of those is handed to the session, and its turn is in line. */
    const inLine = async () => {
      const store = createPostgresMentionStore(db);
      await ends(first);
      const mention = await called(1);
      expect(
        await store.hand(mention, {
          sessionId: first,
          message: "look",
          asksChange: false,
        }),
      ).toMatchObject({ outcome: "queued" });
      const { id: turnId } = await lastTurn(first);
      return { store, mention, turnId };
    };
    const turnsToAsk = async () =>
      (await createPostgresMentionStore(db).turnsDue(10)).map(
        ({ turnId }) => turnId,
      );

    test("its writer is asked of where nobody was for half a minute", async () => {
      const { store, mention, turnId } = await inLine();
      expect(await turnsToAsk()).toEqual([turnId]);
      await store.writerSeen(mention.id, first);
      expect(await turnsToAsk()).toEqual([]);
      await db
        .update(githubMentions)
        .set({ writerSeenAt: new Date(Date.now() - MINUTE) });
      expect(await turnsToAsk()).toEqual([turnId]);
    });

    test("nor while a turn before it has not ended", async () => {
      const { turnId } = await inLine();
      const before = and(eq(turns.sessionId, first), ne(turns.id, turnId));
      await db
        .update(turns)
        .set({ status: "running", terminalReason: null, endedAt: null })
        .where(before);
      expect(await turnsToAsk()).toEqual([]);
    });

    test("nor of one nobody asked for", async () => {
      const { turnId } = await inLine();
      await db
        .update(turns)
        .set({
          requesterAuth: sql`${turns.requesterAuth} || '{"unasked": true}'::jsonb`,
        })
        .where(eq(turns.id, turnId));
      expect(await turnsToAsk()).toEqual([]);
    });

    test("nor while the workspace is stopped", async () => {
      const { turnId } = await inLine();
      const principal = await person(db, world.workspaceId, "owner");
      const at = {
        workspaceId: world.workspaceId,
        principal,
        actorUserId: idOf(principal),
        reason: "Looking into it",
      };
      const stops = createPostgresWorkspaceEmergencyStopStore(db);
      await stops.stop(at);
      // As one that came into line while it stopped.
      await db
        .update(turns)
        .set({ status: "queued", terminalReason: null, endedAt: null })
        .where(eq(turns.id, turnId));
      expect(await turnsToAsk()).toEqual([]);
      await stops.reenable(at);
      expect(await turnsToAsk()).toEqual([turnId]);
    });

    test("one that runs is not taken out of line", async () => {
      const { store, mention, turnId } = await inLine();
      await running(first);
      const turn = { mention, sessionId: first, turnId };
      expect(await store.withdraw(turn, "not_writer")).toBe(false);
      expect((await lastTurn(first)).status).toBe("running");
    });

    test.each([
      ["permission_revoked", "open"],
      ["interrupted", "stopped"],
    ] as const)(
      "a session whose last turn was cancelled as %s is %s to the next",
      async (terminalReason, stands) => {
        await opened(first, 7);
        const { store, turnId } = await inLine();
        await db
          .update(turns)
          .set({ status: "cancelled", terminalReason, endedAt: new Date() })
          .where(eq(turns.id, turnId));
        const item = {
          workspaceId: world.workspaceId,
          repositoryId: REPOSITORY,
          githubRepositoryId: GITHUB_REPOSITORY,
          number: 7,
        };
        expect((await store.holder(item))?.stands).toBe(stands);
      },
    );

    test.each([
      [
        "only follows the pull request is over",
        { followsReviews: true, note: null },
        "over",
      ],
      ["nobody asked for is over", { unasked: true }, "over"],
      ["a person asked for goes on", { unasked: false }, "waits"],
    ] as const)("one that leaves a wait that %s", async (_, wait, outcome) => {
      const { store, mention } = await inLine();
      await running(first);
      const { sequence } = await lastTurn(first);
      const id = await armedWait(db, world, {
        place: { sessionId: first, armedTurnSequence: sequence },
      });
      await db.update(agentWaits).set(wait).where(eq(agentWaits.id, id));
      await ends(first);
      expect(
        await store.turnEnd({
          ...mention,
          sessionId: first,
          turnSequence: sequence,
          answerId: 1,
        }),
      ).toMatchObject({ outcome });
    });

    test("one that moved on since it was read is not settled", async () => {
      const read = await called(1);
      await waits(read);
      const store = createPostgresMentionStore(db);
      await store.settle(read, "stopped");
      const [now] = await db.select().from(githubMentions);
      expect(now).toMatchObject({ state: "waiting", outcome: null });
      if (now === undefined) throw new Error("no mention");
      await store.settle(now, "stopped");
      expect((await db.select().from(githubMentions))[0]?.outcome).toBe(
        "stopped",
      );
    });
  });

  test("goes on in the turn a review wakes that it waited for, on a pull request followed before", async () => {
    const store = createPostgresMentionStore(db);
    await opened(first, 7);
    const { mentionId, ...call } = await calledOn();
    expect(await store.answering(call)).toMatchObject({
      mention: { id: mentionId },
    });
    expect(
      await store.answering({ ...call, attemptId: randomUUID() }),
    ).toBeNull();
    await waitsFor(call, { pullRequestNumber: 7 }, "merge it once approved");
    await ends(first);
    const answerId = randomInt(1, 1_000_000);
    const ended = await store.turnEnd(await mentionNow(mentionId));
    expect(ended).toMatchObject({ outcome: "ended" });
    if (ended.outcome !== "ended") throw new Error(ended.outcome);
    await store.told(await mentionNow(mentionId), {
      sequence: ended.sequence,
      answerId,
    });
    expect(await store.turnEnd(await mentionNow(mentionId))).toEqual({
      outcome: "waits",
    });

    await read(() => seen([review(1)]));
    expect((await wake()).woken).toBe(1);
    expect(await store.turnEnd(await mentionNow(mentionId))).toEqual({
      outcome: "running",
    });
    const woken = await running(first);
    expect(await store.answering(woken)).toMatchObject({
      mention: { id: mentionId },
    });
    expect((await judged()).mention).toBeDefined();
  });

  test("does not go on in a turn that only follows its pull request", async () => {
    const store = createPostgresMentionStore(db);
    await opened(first, 7);
    const { mentionId } = await calledOn();
    await ends(first);
    const ended = await store.turnEnd(await mentionNow(mentionId));
    if (ended.outcome !== "ended") throw new Error(ended.outcome);
    await store.told(await mentionNow(mentionId), {
      sequence: ended.sequence,
      answerId: randomInt(1, 1_000_000),
    });
    const over = { outcome: "over", answered: false } as const;
    expect(await store.turnEnd(await mentionNow(mentionId))).toEqual(over);
    await read(() => seen([review(1)]));
    expect((await wake()).woken).toBe(1);
    expect(await store.answering(await running(first))).toBeNull();
    expect(await store.turnEnd(await mentionNow(mentionId))).toEqual(over);
  });
});

describe("failed checks", () => {
  /** The lines Slack is told of an end of fixes, or of the checks of a commit. */
  const toldLines = async () =>
    (await db.select().from(slackOutbox))
      .map(({ body }) => (body as { text: string }).text)
      .filter((text) => /stopped fixing it|kept failing/.test(text));
  /** What a person had asked for once checks pass is waited for no more. */
  const NO_LONGER = "I no longer wait to do what was to follow once CI passes";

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

  test("a comment on GitHub that asks for a change starts the count over, one that only asks does not", async () => {
    await opened(first, 7);
    await checked(failedOn(await pushes(first)));
    await checked(failedOn(await fixes()));
    await checked(failedOn(await fixes()));
    await checked(failedOn(await fixes()));
    const stopped = { fixesFailed: 3, ciStoppedAt: expect.any(Date) };
    expect(await workNow()).toMatchObject(stopped);

    /** The turns the checks of what the comment's turn pushed woke. */
    const wokenAfter = async (asksChange: boolean) => {
      await calledOn({ asksChange });
      const before = (await wokenTurns(first)).length;
      const commit = await pushes(first);
      await ends(first);
      return (await checked(failedOn(commit))) - before;
    };
    expect(await wokenAfter(false)).toBe(0);
    expect(await workNow()).toMatchObject({ ciStoppedAt: expect.any(Date) });
    expect(await wokenAfter(true)).toBe(1);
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

  /** The turn woken for them looks, pushes nothing, and is over. */
  const looks = async () => {
    await running(first);
    await ends(first);
    await wake();
  };

  test("of one commit are a turn twice, however often they run again, until a new commit or a person's word", async () => {
    await opened(first, 7);
    const commit = await pushes(first);
    expect(await checked(failedOn(commit))).toBe(1);
    await looks();
    expect(await checked(failedOn(commit))).toBe(2);
    await looks();
    for (let n = 0; n < 2; n += 1) {
      expect(await checked(failedOn(commit))).toBe(2);
      expect((await eventsOf(first)).at(-1)).toMatchObject({
        state: "dropped",
        reason: "commit_limit",
      });
    }
    // None of those was a fix that failed.
    expect(await workNow()).toMatchObject({
      fixesFailed: 0,
      ciStoppedAt: null,
    });

    const next = await pushes(first);
    expect(await checked(failedOn(next))).toBe(3);
    await looks();
    expect(await checked(failedOn(next))).toBe(4);
    await looks();
    expect(await checked(failedOn(next))).toBe(4);
    await says(first, "look at it once more");
    await ends(first);
    expect(await checked(failedOn(next))).toBe(5);
  });

  test("a fix counts as failed once, also where the commit before it ran again meanwhile", async () => {
    await opened(first, 7);
    const commit = await pushes(first);
    await checked(failedOn(commit));
    await running(first);
    const fix = await pushes(first);
    await ends(first);
    await wake();
    await checked(failedOn(commit));
    expect(await workNow()).toMatchObject({ fixesFailed: 0 });
    await looks();
    await checked(failedOn(fix));
    expect(await workNow()).toMatchObject({ fixesFailed: 1 });
    await looks();
    await checked(failedOn(fix));
    expect(await workNow()).toMatchObject({ fixesFailed: 1 });
  });

  test("of an older commit are no turn once a newer one is pushed", async () => {
    await opened(first, 7);
    await says(first, "and rename the file");
    await read(() => seen([], failedOn(sha())));
    const old = await pushes(first);
    await read(() => seen([], failedOn(old)));
    const now = await pushes(first);
    await ends(first);
    await wake();
    await read(() => ({ ...seen([]), headSha: now }));
    expect((await wake()).woken).toBe(0);
    expect((await eventsOf(first)).at(-1)).toMatchObject({
      state: "dropped",
      reason: "superseded",
    });
  });

  test("of a commit whose push GitHub refused are not the session's own", async () => {
    await opened(first, 7);
    const commit = await pushes(first);
    await db.update(sessionPushes).set({ state: "refused" });
    expect(await checked(failedOn(commit))).toBe(0);
    expect(await eventsOf(first)).toMatchObject([{ reason: "not_own_commit" }]);
  });

  test("that came to no turn stay so after a person writes: only new ones are one", async () => {
    await opened(first, 7);
    const commit = await pushes(first);
    for (let n = 0; n < 2; n += 1) {
      await checked(failedOn(commit));
      await looks();
    }
    const third = failedOn(commit);
    expect(await checked(third)).toBe(2);
    await says(first, "thanks");
    await ends(first);
    expect(await checked(third)).toBe(2);
    expect(await checked(failedOn(commit))).toBe(3);
  });

  describe("the session waits for by itself too", () => {
    test("are one turn, by that wait", async () => {
      await opened(first, 7);
      const call = await says(first, "keep going until CI passes");
      const commit = await pushes(first);
      await waitsFor(call, { commitSha: commit }, "fix what failed");
      await ends(first);
      await wake();
      const failure = failedOn(commit);
      await read(() => seen([], failure), { ownToo: false });
      expect((await wake()).woken).toBe(0);
      await readBoth(seen([], failure), failure);
      expect((await wake()).woken).toBe(1);
      await looks();
      await readBoth(seen([], failure), failure);
      expect((await wake()).woken).toBe(0);
      expect(await wokenTurns(first)).toHaveLength(1);
      expect((await eventsOf(first)).map(({ kind }) => kind)).toEqual([
        "pr_checks",
      ]);
    });

    test.each([
      ["a fix each time, three times after the first", true, 3],
      ["the same commit run again, twice", false, 2],
    ] as const)(
      "stop there too, and who asked is told once: %s",
      async (_, fixed, turns) => {
        await fixtureSessionThread(db, first);
        await opened(first, 7);
        let call: Call = await says(first, "keep going until CI passes");
        let commit = await pushes(first);
        for (let n = 0; n < 6; n += 1) {
          if (fixed && n > 0) commit = await pushes(first);
          await waitsFor(call, { commitSha: commit }, "fix what failed");
          await ends(first);
          await wake();
          await readBoth(seen([]), failedOn(commit));
          if ((await wake()).woken === 0) break;
          call = await running(first);
        }
        expect(await wokenTurns(first)).toHaveLength(turns);
        expect(await toldLines()).toEqual([expect.stringContaining(NO_LONGER)]);
        expect(await waitsForChecks()).toMatchObject([
          { state: "ended", endReason: "done" },
        ]);
      },
    );

    const waitsForChecks = async () =>
      (
        await db
          .select()
          .from(agentWaits)
          .where(eq(agentWaits.targetKind, "pr_checks"))
          .orderBy(asc(agentWaits.createdAt))
      ).slice(-1);
    /** Fixes fail till one more stops them; that one is left to be read. */
    const lastFixUnread = async (start: () => Promise<Call>) => {
      await fixtureSessionThread(db, first);
      await opened(first, 7);
      let call = await start();
      for (let n = 0; ; n += 1) {
        const commit = await pushes(first);
        await waitsFor(call, { commitSha: commit }, "merge it");
        await ends(first);
        await wake();
        if (n === 3) return commit;
        await readBoth(seen([]), failedOn(commit));
        expect((await wake()).woken).toBe(1);
        call = await running(first);
      }
    };

    test("end with the fixes, whichever read sees the last one fail: told once, and no turn once they pass", async () => {
      const commit = await lastFixUnread(() =>
        says(first, "merge it once CI passes"),
      );
      await read(() => seen([], failedOn(commit)), { ownToo: false });
      await wake();
      expect(await toldLines()).toEqual([expect.stringContaining(NO_LONGER)]);
      const [own] = await waitsForChecks();
      expect(own).toMatchObject({ state: "ended", endReason: "done" });
      if (own === undefined) throw new Error("no wait");
      const events = await db
        .select()
        .from(inboundEvents)
        .where(eq(inboundEvents.targetId, own.id))
        .orderBy(asc(inboundEvents.receivedAt));
      expect(events.at(-1)).toMatchObject({
        state: "dropped",
        reason: "fix_limit",
      });
      await readBoth(seen([]), failedOn(commit));
      expect((await wake()).woken).toBe(0);
      expect(await toldLines()).toHaveLength(1);
    });

    const goesOnByItself = async () => {
      await read(() => seen([review(5)]));
      await wake();
      return running(first);
    };

    test.each(["its own", "the pull request's"] as const)(
      "that no person asked for are told of as fixes that stopped alone, by %s read",
      async (by) => {
        const failure = failedOn(await lastFixUnread(goesOnByItself));
        if (by === "its own") await readBoth(seen([]), failure);
        else await read(() => seen([], failure), { ownToo: false });
        expect((await wake()).woken).toBe(0);
        const lines = await toldLines();
        expect(lines).toHaveLength(1);
        expect(lines[0]).not.toContain(NO_LONGER);
      },
    );

    test("that no person asked for say nothing where one commit failed too often", async () => {
      await fixtureSessionThread(db, first);
      await opened(first, 7);
      let call = await goesOnByItself();
      const commit = await pushes(first);
      for (let n = 0; n < 3; n += 1) {
        await waitsFor(call, { commitSha: commit }, "look at CI");
        await ends(first);
        await wake();
        await readBoth(seen([]), failedOn(commit));
        expect((await wake()).woken).toBe(n < 2 ? 1 : 0);
        if (n < 2) call = await running(first);
      }
      expect(await toldLines()).toEqual([]);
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
