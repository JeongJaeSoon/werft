import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionLinks } from "../schema.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { createPostgresBoundReplyStore } from "./bound-replies.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

/** A session with its thread, as a mention leaves it. */
async function threaded() {
  const { sessionId } = await newPartitionedSession(
    db,
    `hidden-${randomUUID()}`,
  );
  const { linkId } = await fixtureSessionThread(db, sessionId);
  const [link] = await db
    .select({
      installationId: sessionLinks.installationId,
      surfaceRef: sessionLinks.surfaceRef,
    })
    .from(sessionLinks)
    .where(eq(sessionLinks.id, linkId));
  if (link === undefined) throw new Error("no link");
  return { sessionId, linkId, ...link };
}

const hide = (sessionId: string, state: "deleted" | "purging") =>
  db.execute(sql`
    INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
      last_used_at, notified_at, slack_notice, notice_settled_at,
      delete_after, deleted_at, purge_after, purge_claimed_at)
    VALUES (${sessionId}::uuid, ${state}, ${randomUUID()}::uuid, 30, now(),
      now(), 'sent', now(), now(), now(), now() + interval '7 days',
      ${state === "purging" ? sql`now()` : sql`NULL`})`);

describe("the work a thread's last link hides", () => {
  test.each(["deleted", "purging"] as const)(
    "a session %s by the cleanup is the thread's hidden work",
    async (state) => {
      const { sessionId, linkId, installationId, surfaceRef } =
        await threaded();
      await hide(sessionId, state);
      expect(
        await createPostgresBoundReplyStore(db).hiddenWork(
          installationId,
          surfaceRef,
        ),
      ).toMatchObject({ sessionId, sessionLinkId: linkId });
    },
  );

  test("a session no cleanup hides is none", async () => {
    const { installationId, surfaceRef } = await threaded();
    expect(
      await createPostgresBoundReplyStore(db).hiddenWork(
        installationId,
        surfaceRef,
      ),
    ).toBeNull();
  });

  test("the open link is read before a closed one, though the closed one is newer", async () => {
    const open = await threaded();
    await hide(open.sessionId, "deleted");
    // Another session's link, closed after, in the same thread.
    const { sessionId: otherId } = await newPartitionedSession(
      db,
      `hidden-${randomUUID()}`,
    );
    const [first] = await db
      .select()
      .from(sessionLinks)
      .where(eq(sessionLinks.id, open.linkId));
    if (first === undefined) throw new Error("no link");
    await db.insert(sessionLinks).values({
      ...first,
      id: randomUUID(),
      sessionId: otherId,
      closedAt: new Date(),
      closedReason: "completed",
      createdAt: new Date(Date.now() + 3_600_000),
    });
    expect(
      await createPostgresBoundReplyStore(db).hiddenWork(
        open.installationId,
        open.surfaceRef,
      ),
    ).toMatchObject({ sessionId: open.sessionId, sessionLinkId: open.linkId });
  });
});

describe("a post in the thread of one booked as unused", () => {
  const booked = async (days: number, state: "deleted" | "purging") => {
    const thread = await threaded();
    await hide(thread.sessionId, state);
    await db.execute(sql`
      UPDATE session_cleanups
      SET purge_after = now() + make_interval(days => ${days}::int)`);
    return thread;
  };
  const poster = {
    workspaceId: randomUUID(),
    teamId: "T1",
    slackUserId: "U0NOBODY",
  };

  const releases = () =>
    db
      .select()
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "restore_inactive_session"));

  test("uses it again, once, by whoever wrote it", async () => {
    const { sessionId, installationId, surfaceRef } = await booked(
      1,
      "deleted",
    );
    const replies = createPostgresBoundReplyStore(db);
    const work = () => replies.hiddenWork(installationId, surfaceRef);
    expect(await work()).toMatchObject({ returnable: true });
    expect(await replies.useAgain(sessionId, poster)).toBe(true);
    expect(await work()).toBeNull();
    expect(await replies.useAgain(sessionId, poster)).toBe(false);
    expect(await releases()).toMatchObject([
      {
        status: "succeeded",
        actor: null,
        result: { by: "thread_post", user_id: null },
      },
    ]);
  });

  test.each([
    [-1, "deleted"],
    [-1, "purging"],
  ] as const)("%d day past its end, %s, does not", async (days, state) => {
    const { sessionId, installationId, surfaceRef } = await booked(days, state);
    const replies = createPostgresBoundReplyStore(db);
    expect(await replies.hiddenWork(installationId, surfaceRef)).toMatchObject({
      returnable: false,
    });
    expect(await replies.useAgain(sessionId, poster)).toBe(false);
    expect(await releases()).toEqual([]);
  });
});
