// A change of who sees a session, beside the writes and sends of its thread
// that run at the same time: PostgreSQL only, as PGlite runs one transaction
// after another. What each leaves is in detached-threads.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type SessionShareScope,
  SLACK_NOTICE_MESSAGES,
  scopesForRole,
} from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresSessionShareStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  enqueueNoApproverNotice,
  sessionNoticeThread,
} from "./action-notices.ts";
import { detachLinks } from "./detached-threads.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import {
  holdSlackRequestMark,
  settleSlackRequestMark,
  slackRequestMarksDue,
} from "./slack-request-marks.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const ENDED = SLACK_NOTICE_MESSAGES.en.threadEndedHere;

integration("a thread left while it is written to, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeEach(async () => {
    database = await createTempDatabase({ prefix: "detached_threads_it" });
    pool = new Pool({ connectionString: database.url, max: 12 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterEach(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  /** A session with its channel thread, and the person who started it. */
  async function threaded() {
    const { sessionId } = await newPartitionedSession(
      db,
      `detached-${randomUUID()}`,
    );
    const { linkId, workspaceId } = await fixtureSessionThread(db, sessionId);
    const userId = randomUUID();
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: "person",
    });
    await db
      .insert(schema.memberships)
      .values({ workspaceId, userId, role: "member" });
    await db
      .update(schema.sessions)
      .set({ workspaceId, ownerId: workspaceId, createdByUserId: userId })
      .where(eq(schema.sessions.id, sessionId));
    const share = (on: Database, scope: SessionShareScope) =>
      createPostgresSessionShareStore(on).set({
        principal: callerFor(
          {
            kind: "user",
            id: userId,
            workspace_id: workspaceId,
            role: "member",
            scopes: [...scopesForRole("member")],
          },
          { kind: "web" },
          randomUUID(),
        ),
        ownerId: workspaceId,
        workspaceId,
        sessionId,
        scope,
        userIds: scope === "people" ? [userId] : [],
        teamIds: [],
        updatedBy: userId,
        receiptId: randomUUID(),
      });
    const notice = (on: Database, text: string) =>
      enqueueNoApproverNotice(on, {
        sessionId,
        requestId: randomUUID(),
        tells: "noApprover",
        text,
        locale: "en",
      });
    return { sessionId, linkId, workspaceId, share, notice };
  }

  const outbox = () => createPostgresSlackOutboxStore(db);

  /** What a pass over the outbox sends. */
  async function sends() {
    const store = outbox();
    await store.closeUnaddressed();
    const going: string[] = [];
    for (const claim of await store.claim({ limit: 50, leaseMs: 30_000 })) {
      const begun = await store.beginSend(claim);
      if (begun === false || typeof begun === "string") continue;
      going.push(claim.body.text);
      await store.settle(claim, { status: "sent", slackTs: "900.000200" });
    }
    return going;
  }

  /** Until some statement of this database waits on another's lock. */
  async function blocked() {
    for (let i = 0; i < 500; i += 1) {
      const { rows } = await pool.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (rows.length > 0) return;
      await Bun.sleep(10);
    }
    throw new Error("nothing waits on a lock");
  }

  test("a line written while the change waits for its thread is written, and does not go", async () => {
    const { sessionId, share, notice } = await threaded();
    const read = Promise.withResolvers<void>();
    const write = Promise.withResolvers<void>();
    const writing = db.transaction(async (tx) => {
      await sessionNoticeThread(tx, sessionId, "any");
      read.resolve();
      await write.promise;
      // Its row names the session, whose row the change holds by now.
      return notice(tx, "waiting for approval");
    });
    await read.promise;
    const sharing = share(db, "private");
    try {
      await blocked();
    } finally {
      write.resolve();
    }
    expect(await writing).toBe("enqueued");
    expect(await sharing).toMatchObject({ outcome: "changed" });
    expect(await sends()).toEqual([ENDED]);
  });

  test("a line written while the change is being saved waits for it, and finds no thread", async () => {
    const { share, notice } = await threaded();
    const saved = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const sharing = db.transaction(async (tx) => {
      const result = await share(tx, "people");
      saved.resolve();
      await commit.promise;
      return result;
    });
    await saved.promise;
    const writing = notice(db, "waiting for approval");
    try {
      await blocked();
    } finally {
      commit.resolve();
    }
    expect(await sharing).toMatchObject({ outcome: "changed" });
    expect(await writing).toBe("no_thread");
    expect(await sends()).toEqual([ENDED]);
  });

  test("a claimed line goes until the change is saved, and not once it is", async () => {
    const { share, notice } = await threaded();
    await notice(db, "first");
    await notice(db, "second");
    const store = outbox();
    const [first, second] = await store.claim({ limit: 50, leaseMs: 30_000 });
    if (first === undefined || second === undefined) {
      throw new Error("the pass did not claim both");
    }
    await db.transaction(async (tx) => {
      await share(tx, "private");
      expect(await store.beginSend(first)).not.toBe(false);
    });
    expect(await store.beginSend(second)).toBe(false);
  });

  test("an emoji put on as the change is being saved comes off", async () => {
    const { sessionId, linkId, workspaceId, share } = await threaded();
    const [link] = await db
      .select()
      .from(schema.sessionLinks)
      .where(eq(schema.sessionLinks.id, linkId));
    if (link === undefined) throw new Error("no link");
    const { agentId, installationId, channelId, threadId: ts } = link;
    const place = { workspaceId, agentId, teamId: "T1", channelId, ts };
    await db
      .insert(schema.conversationEngagements)
      .values({ ...place, kind: "mention", sessionId });
    await db
      .insert(schema.slackRequestMarks)
      .values({ ...place, installationId, askTs: ts });
    const [mark] = await slackRequestMarksDue(db, 10);
    if (mark === undefined) throw new Error("no mark is due");
    expect(mark.wanted).toBe("eyes");
    expect(await holdSlackRequestMark(db, mark)).toBe(true);
    const saved = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const sharing = db.transaction(async (tx) => {
      const result = await share(tx, "private");
      saved.resolve();
      await commit.promise;
      return result;
    });
    await saved.promise;
    // As one that was to change no more: nothing would look at it again.
    const settling = settleSlackRequestMark(
      db,
      { ...mark, final: true },
      { kind: "shown" },
    );
    try {
      await blocked();
    } finally {
      commit.resolve();
    }
    expect(await sharing).toMatchObject({ outcome: "changed" });
    await settling;
    await db.update(schema.slackRequestMarks).set({ nextAt: new Date(0) });
    expect(await slackRequestMarksDue(db, 10)).toMatchObject([
      { ts, wanted: "none", placed: ["eyes"] },
    ]);
  });

  test("passes and changes at once leave the thread told once", async () => {
    const { sessionId, linkId, workspaceId, share } = await threaded();
    // The share's row alone: the thread's link stays open.
    await db.insert(schema.sessionShares).values({
      sessionId,
      ownerId: workspaceId,
      workspaceId,
      scope: "people",
    });
    await Promise.all([
      ...Array.from({ length: 6 }, () => detachLinks(db)),
      share(db, "private"),
    ]);
    expect(
      await db
        .select({ key: schema.slackOutbox.dedupeKey })
        .from(schema.slackOutbox),
    ).toEqual([{ key: `thread_detached:${linkId}` }]);
    expect(await sends()).toEqual([ENDED]);
  });
});
