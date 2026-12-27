import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  pullRequestFoundOf,
  pushReceiptResultSchema,
  type ReceiptActor,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresCheckpointStore,
  createPostgresPullRequests,
  createPostgresPushLooks,
  createPostgresSessionPushes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  pullRequests,
  receipts,
  sessionOutcomes,
  sessionPushes,
  sessions,
  slackOutbox,
} from "../schema.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { waitWorld } from "../testing/waits.ts";
import { endedPushesOf, pushedBranchesOf } from "./ended-pushes.ts";

const OWNER = "owner-looks";
const ASKER: ReceiptActor = {
  principal: { kind: "api_key", id: "key-asker" },
  actor_user_id: null,
  agent_id: null,
};
const PERSON: ReceiptActor = {
  principal: { kind: "user", id: "user-1" },
  actor_user_id: "user-1",
  agent_id: null,
};
const HEAD = "agent/fix";
const COMMIT = randomBytes(20).toString("hex");
const BEFORE = randomBytes(20).toString("hex");
const FOUND = {
  number: 8,
  url: "https://github.com/acme/app/pull/8",
  title: "Fix",
  base: "main",
  openedAt: new Date(),
};

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

// A claim takes what any session left.
beforeEach(async () => {
  await db.delete(sessionPushes);
});

afterAll(() => client.close());

const looks = () => createPostgresPushLooks(db);
const ago = (minutes: number) => sql`now() - ${minutes} * interval '1 minute'`;
const DAY = 24 * 60;

async function newSession() {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: OWNER,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
  });
  return id;
}

type Sent = {
  sentMinutesAgo?: number;
  /** When its sender last said it was at it; unset, it never did. */
  sendingMinutesAgo?: number;
  openingMinutesAgo?: number;
  askedMinutesAgo?: number;
  state?: "sent" | "pushed" | "refused";
  /** One the version before had taken to send, as its update left it. */
  earlier?: boolean;
};

async function pushed(sessionId: string, ownerId: string, at: Sent = {}) {
  const id = randomUUID();
  const state = at.state ?? "sent";
  await db.insert(sessionPushes).values({
    id,
    ownerId,
    sessionId,
    turnSequence: at.earlier ? null : 1,
    requestId: at.earlier ? id : randomUUID(),
    actor: ASKER,
    repositoryId: "app",
    ref: `refs/heads/${HEAD}`,
    previousCommit: BEFORE,
    commit: COMMIT,
    state,
    sentAt: ago(at.sentMinutesAgo ?? 6),
    endedAt: state === "sent" ? null : sql`now()`,
    ...(at.sendingMinutesAgo === undefined
      ? {}
      : { sendingAt: ago(at.sendingMinutesAgo) }),
    ...(at.openingMinutesAgo === undefined
      ? {}
      : { pullRequestSentAt: ago(at.openingMinutesAgo) }),
    ...(at.askedMinutesAgo === undefined
      ? {}
      : { askedAt: ago(at.askedMinutesAgo) }),
  });
  return id;
}

const rowOf = async (id: string) =>
  (await db.select().from(sessionPushes).where(eq(sessionPushes.id, id)))[0];
const receiptsOf = (requestId: string) =>
  db.select().from(receipts).where(eq(receipts.requestId, requestId));

test("a push is asked about once nothing may still be sending it, and then ever more rarely", async () => {
  const sessionId = await newSession();
  for (const [at, due] of [
    [{ sentMinutesAgo: 4 }, false],
    [{ sentMinutesAgo: 6 }, true],
    // However long it takes, for as long as its sender is heard of.
    [{ sentMinutesAgo: 90, sendingMinutesAgo: 4 }, false],
    [{ sentMinutesAgo: 90, sendingMinutesAgo: 6 }, true],
    [{ sentMinutesAgo: 6, askedMinutesAgo: 0.5 }, false],
    [{ sentMinutesAgo: 6, askedMinutesAgo: 1.5 }, true],
    // A day on, every 2.4 hours.
    [{ sentMinutesAgo: DAY, askedMinutesAgo: 120 }, false],
    [{ sentMinutesAgo: DAY, askedMinutesAgo: 150 }, true],
    [{ sentMinutesAgo: 31 * DAY }, false],
    [{ sentMinutesAgo: 6, state: "pushed" }, false],
    [{ sentMinutesAgo: 6, state: "refused" }, false],
    [{ sentMinutesAgo: 6, earlier: true }, false],
  ] as [Sent, boolean][]) {
    const id = await pushed(sessionId, OWNER, at);
    const claimed = await looks().claim(10);
    expect([at, claimed.map(({ pushId }) => pushId)]).toEqual([
      at,
      due ? [id] : [],
    ]);
    // Marked asked, so no other replica takes it.
    expect(await looks().claim(10)).toEqual([]);
    await db.delete(sessionPushes);
  }
});

test("what is asked is the ref, what it held and the commit sent", async () => {
  const sessionId = await newSession();
  const pushId = await pushed(sessionId, OWNER);
  expect(await looks().claim(10)).toEqual([
    {
      of: "push",
      pushId,
      sessionId,
      repositoryId: "app",
      ref: `refs/heads/${HEAD}`,
      previous: BEFORE,
      commit: COMMIT,
    },
  ]);
});

test("a pull request asked for is noted on its push, and asked about a minute on until its end is known", async () => {
  const sessionId = await newSession();
  const store = createPostgresPullRequests(db);
  const at = { sessionId, repositoryId: "app", head: HEAD };
  const pushId = await pushed(sessionId, OWNER, { state: "pushed" });
  const other = await pushed(await newSession(), OWNER, { state: "pushed" });
  await store.beginOpening({ ...at, commit: COMMIT });
  expect((await rowOf(pushId))?.pullRequestSentAt).toBeInstanceOf(Date);
  expect((await rowOf(other))?.pullRequestSentAt).toBeNull();
  expect(await looks().claim(10)).toEqual([]);
  await db
    .update(sessionPushes)
    .set({ pullRequestSentAt: ago(2) })
    .where(eq(sessionPushes.id, pushId));
  expect(await looks().claim(10)).toEqual([
    {
      of: "pull_request",
      pushId,
      sessionId,
      repositoryId: "app",
      branch: HEAD,
      sentAt: expect.any(Date),
    },
  ]);
  await store.endOpening(at);
  expect((await rowOf(pushId))?.pullRequestSentAt).toBeNull();
});

test("an end learned from GitHub is on the row, with a receipt by who pushed", async () => {
  const sessionId = await newSession();
  for (const [there, state, reason] of [
    [true, "pushed", null],
    [false, "refused", "not_on_github"],
  ] as const) {
    const id = await pushed(sessionId, OWNER);
    await looks().endPush(id, there);
    // Once: what is known by now is not written again.
    await looks().endPush(id, !there);
    const row = await rowOf(id);
    expect(row).toMatchObject({ state, reason, endedAt: expect.any(Date) });
    const written = await receiptsOf(row?.requestId ?? "");
    expect(written).toMatchObject([
      {
        operation: "push",
        status: there ? "succeeded" : "failed",
        actor: ASKER,
        result: { target_branch: HEAD, git_commit: COMMIT },
      },
    ]);
    pushReceiptResultSchema.parse(written[0]?.result);
  }
});

test("a pull request found is recorded as the session's, and its stream and thread hear of it once", async () => {
  const { sessionId } = await waitWorld(db);
  await fixtureSessionThread(db, sessionId);
  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const id = await pushed(sessionId, session?.ownerId ?? "", {
    state: "pushed",
    openingMinutesAgo: 2,
  });
  await looks().endPullRequest(id, FOUND);
  await looks().endPullRequest(id, FOUND);
  expect((await rowOf(id))?.pullRequestSentAt).toBeNull();
  expect(
    await db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.sessionId, sessionId)),
  ).toMatchObject([{ number: 8, url: FOUND.url, head: HEAD, base: "main" }]);
  expect(
    await db
      .select()
      .from(sessionOutcomes)
      .where(eq(sessionOutcomes.sessionId, sessionId)),
  ).toHaveLength(1);
  const said = await db
    .select()
    .from(events)
    .where(eq(events.sessionId, sessionId));
  expect(
    said.flatMap(({ payload }) => pullRequestFoundOf(payload) ?? []),
  ).toEqual([{ number: 8, url: FOUND.url }]);
  const posts = await db
    .select()
    .from(slackOutbox)
    .where(eq(slackOutbox.sessionId, sessionId));
  expect(
    posts.filter(({ body }) => JSON.stringify(body).includes(FOUND.url)),
  ).toHaveLength(1);
});

test("nobody is told of a pull request that was not opened, or that the agent recorded meanwhile", async () => {
  const sessionId = await newSession();
  const said = async () =>
    (
      await db.select().from(events).where(eq(events.sessionId, sessionId))
    ).flatMap(({ payload }) => pullRequestFoundOf(payload) ?? []);
  const none = await pushed(sessionId, OWNER, {
    state: "pushed",
    openingMinutesAgo: 2,
  });
  await looks().endPullRequest(none, null);
  expect((await rowOf(none))?.pullRequestSentAt).toBeNull();
  const recorded = await pushed(sessionId, OWNER, {
    state: "pushed",
    openingMinutesAgo: 2,
  });
  await createPostgresPullRequests(db).savePullRequest({
    ownerId: OWNER,
    sessionId,
    actor: ASKER,
    repositoryId: "app",
    number: 8,
    url: FOUND.url,
    title: "Fix",
    head: HEAD,
    base: "main",
    created: false,
  });
  await looks().endPullRequest(recorded, FOUND);
  // Nor of one the session has on record from before the call.
  const again = await pushed(sessionId, OWNER, {
    state: "pushed",
    openingMinutesAgo: 2,
  });
  await looks().endPullRequest(again, FOUND);
  expect((await rowOf(again))?.pullRequestSentAt).toBeNull();
  expect(await said()).toEqual([]);
});

test("a push found not to be on GitHub is sent again as any other, and is the newest of its branch", async () => {
  const sessionId = await newSession();
  const lost = await pushed(sessionId, OWNER, { sentMinutesAgo: 6 });
  await looks().endPush(lost, false);
  const records = createPostgresSessionPushes(db);
  const again = {
    ownerId: OWNER,
    sessionId,
    turnId: "1",
    requestId: randomUUID(),
    actor: ASKER,
    repositoryId: "app",
    policyApproval: null,
    policyFields: null,
  };
  const command = {
    ref: `refs/heads/${HEAD}`,
    previous: BEFORE,
    commit: COMMIT,
  };
  const id = await records.begin({ ...again, command });
  await records.end({
    ...again,
    id,
    command,
    outcome: {
      state: "pushed",
      previousCommit: BEFORE,
      remoteRef: command.ref,
      remoteUrl: "https://github.com/acme/app.git",
    },
    unknown: false,
    reason: null,
  });
  expect(
    (await records.list(OWNER, sessionId)).map((push) => [
      push.id,
      push.state,
      push.reason,
    ]),
  ).toEqual([
    [id, "pushed", null],
    [lost, "refused", "not_on_github"],
  ]);
});

/** A push the platform began to send, and its sender's answer to come. */
async function sending(quietMinutes: number) {
  const sessionId = await newSession();
  const records = createPostgresSessionPushes(db);
  const push = {
    ownerId: OWNER,
    sessionId,
    turnId: "1",
    requestId: randomUUID(),
    actor: ASKER,
    repositoryId: "app",
    policyApproval: null,
    policyFields: null,
    command: { ref: `refs/heads/${HEAD}`, previous: BEFORE, commit: COMMIT },
  };
  const id = await records.begin(push);
  await db
    .update(sessionPushes)
    .set({ sentAt: ago(90), sendingAt: ago(quietMinutes) })
    .where(eq(sessionPushes.id, id));
  const pushedThen = {
    state: "pushed" as const,
    previousCommit: BEFORE,
    remoteRef: push.command.ref,
    remoteUrl: "https://github.com/acme/app.git",
  };
  const refusedThen = {
    state: "failed" as const,
    refusal: "remote_rejected" as const,
  };
  return {
    id,
    records,
    answer: (pushed: boolean, unknown = false) =>
      records.end({
        ...push,
        id,
        unknown,
        outcome: pushed ? pushedThen : refusedThen,
        reason: pushed ? null : "a rule of the branch",
      }),
    say: (pushed: boolean) =>
      looks().endByPerson({
        ownerId: OWNER,
        sessionId,
        pushId: id,
        pushed,
        actor: PERSON,
      }),
    /** Its end as people read it. */
    end: async () => {
      const [listed] = await records.list(OWNER, sessionId);
      return [listed?.state, listed?.reason, listed?.later_answer];
    },
    /** Who takes it for one GitHub has, and how its ending reads. */
    counts: async () => {
      const store = createPostgresPullRequests(db);
      const branch = { sessionId, repositoryId: "app", head: HEAD };
      await store.beginOpening({ ...branch, commit: COMMIT });
      const opening = (await rowOf(id))?.pullRequestSentAt !== null;
      await store.endOpening(branch);
      const took = {
        found: (await store.findPush(sessionId, "app", HEAD, COMMIT)) !== null,
        opening,
        branch: (await pushedBranchesOf(db, sessionId)).length > 0,
        pinned:
          (
            await createPostgresCheckpointStore(db).listPinnedCommits(
              sessionId,
              1,
            )
          ).length > 0,
      };
      const ended = await endedPushesOf(db, {
        sessionId,
        ids: [id],
        since: new Date(),
      });
      return [
        new Set(Object.values(took)).size === 1 ? took.found : took,
        ended.map(({ state }) => state),
      ];
    },
    receipts: async () =>
      (await receiptsOf(push.requestId)).map(({ status, actor }) => [
        status,
        (actor as ReceiptActor).principal,
      ]),
  };
}

test("a push whose sender is still heard of is ended by its own answer alone", async () => {
  const at = await sending(6);
  expect((await looks().claim(10)).map(({ pushId }) => pushId)).toEqual([
    at.id,
  ]);
  // Heard of again while GitHub was asked, which has no such commit yet.
  await at.records.sending(at.id);
  await looks().endPush(at.id, false);
  expect(await at.say(false)).toBe("settled");
  expect(await at.end()).toEqual(["sent", null, undefined]);
  expect(await at.counts()).toEqual([true, ["open"]]);
  await at.answer(true);
  expect(await at.end()).toEqual(["pushed", null, undefined]);
  expect(await at.receipts()).toEqual([["succeeded", ASKER.principal]]);
  // Nor does a last word of the sender's open it again.
  await at.records.sending(at.id);
  expect((await rowOf(at.id))?.state).toBe("pushed");
});

test("a push has one end and one receipt, and an answer that comes after says beside them what it says", async () => {
  for (const [endedAs, answered] of [
    [false, true],
    [true, false],
    [true, true],
    [false, false],
  ] as const) {
    for (const by of ["github", "person"] as const) {
      const at = await sending(6);
      await looks().claim(10);
      if (by === "github") await looks().endPush(at.id, endedAs);
      else expect(await at.say(endedAs)).toBe("ended");
      const [state, reason] = await at.end();
      const receipt = await at.receipts();
      expect(receipt).toHaveLength(1);
      expect(state).toBe(endedAs ? "pushed" : "refused");
      expect(await at.counts()).toEqual([
        endedAs,
        [endedAs ? "done" : "not_done"],
      ]);
      await at.answer(answered);
      // That GitHub took it is told once GitHub, asked, has it on the ref.
      const taken = answered && !endedAs;
      for (const has of taken ? [false, true] : []) {
        await at.answer(true);
        expect(await at.end()).toEqual([state, reason, undefined]);
        expect(await at.counts()).toEqual([false, ["not_done"]]);
        expect(await looks().claim(10)).toMatchObject([
          { of: "push", pushId: at.id, commit: COMMIT },
        ]);
        expect(await looks().claim(10)).toEqual([]);
        await looks().endPush(at.id, has);
        expect((await at.end())[2]).toBe(has ? "pushed" : undefined);
      }
      expect(await looks().claim(10)).toEqual([]);
      expect([by, endedAs, answered, ...(await at.end())]).toEqual([
        by,
        endedAs,
        answered,
        state,
        reason,
        endedAs === answered ? undefined : answered ? "pushed" : "refused",
      ]);
      expect(await at.receipts()).toEqual(receipt);
      // GitHub's own word is what counts for what comes next.
      expect(await at.counts()).toEqual([
        answered,
        [answered ? "done" : "not_done"],
      ]);
      await db.delete(sessionPushes);
    }
  }
});

test("a push whose answer broke off has its receipt from whoever learns its end", async () => {
  const at = await sending(6);
  await at.answer(false, true);
  expect(await at.end()).toEqual(["sent", null, undefined]);
  expect(await at.receipts()).toEqual([]);
  await looks().claim(10);
  await looks().endPush(at.id, true);
  expect(await at.receipts()).toEqual([["succeeded", ASKER.principal]]);
  // Nor does one that breaks off late take the end back.
  await at.answer(false, true);
  expect(await at.end()).toEqual(["pushed", null, undefined]);
  expect(await at.receipts()).toHaveLength(1);
});

test("a person ends only a push GitHub was asked about and did not settle", async () => {
  const sessionId = await newSession();
  const say = (pushId: string, over: object = {}) =>
    looks().endByPerson({
      ownerId: OWNER,
      sessionId,
      pushId,
      pushed: true,
      actor: PERSON,
      ...over,
    });
  const unconfirmed = async (id: string) =>
    (await createPostgresSessionPushes(db).list(OWNER, sessionId)).find(
      (push) => push.id === id,
    )?.unconfirmed;
  for (const [at, open] of [
    [{ sentMinutesAgo: 2 }, false],
    [{ sentMinutesAgo: 6 }, false],
    [{ sentMinutesAgo: 6, state: "pushed" }, false],
    [{ sentMinutesAgo: 6, askedMinutesAgo: 1 }, true],
    [{ sentMinutesAgo: 90, sendingMinutesAgo: 1, askedMinutesAgo: 1 }, false],
    [{ sentMinutesAgo: 6, earlier: true }, true],
    [{ sentMinutesAgo: 31 * DAY }, true],
  ] as [Sent, boolean][]) {
    const id = await pushed(sessionId, OWNER, at);
    expect([at, await unconfirmed(id)]).toEqual([at, open ? true : undefined]);
    expect(await say(id, { ownerId: "someone-else" })).toBeNull();
    expect(await say(id, { sessionId: randomUUID() })).toBeNull();
    expect([at, await say(id)]).toEqual([at, open ? "ended" : "settled"]);
    if (!open) continue;
    expect(await say(id)).toBe("settled");
    const row = await rowOf(id);
    expect(row).toMatchObject({ state: "pushed", reason: "said_by_person" });
    // By who said it, not by who pushed.
    expect(await receiptsOf(row?.requestId ?? "")).toMatchObject([
      {
        operation: "push",
        status: "succeeded",
        actor: PERSON,
        result: { said_by_person: true },
      },
    ]);
  }
  expect(await say(randomUUID())).toBeNull();
});
