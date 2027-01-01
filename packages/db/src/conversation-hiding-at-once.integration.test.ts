import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { markDeletionsReplayed, servedBy } from "./memory/deletion-replay.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { sessionHidingOf } from "./sessions/index.ts";
import { rowsOf } from "./statement-rows.ts";
import { createPostgresConversationDeletion } from "./surface/conversation-deletion.ts";
import { createPostgresConversationHiding } from "./surface/conversation-hiding.ts";
import {
  actIn,
  deletedBy,
  hiddenBy,
  hidingDm,
  hidingThread,
  hidingWorld,
} from "./testing/hiding.ts";
import { backendPid, waitsOn } from "./testing/lock-wait.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

/**
 * Two people act on one conversation at once, each over a connection of their
 * own: the later waits for the earlier, and is answered with what the
 * conversation is by then.
 */
integration.each(["a 1:1", "a Slack thread"])("two at once on %s", (kind) => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "hiding_at_once" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema }) as unknown as Database;
    await markDeletionsReplayed(db, await servedBy(db));
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  async function scene() {
    const world = await hidingWorld(db);
    const { sessionId } =
      kind === "a 1:1"
        ? await hidingDm(db, world)
        : await hidingThread(db, world, "1720000001.000100");
    const hider = kind === "a 1:1" ? world.member : world.admin;
    const ref = { by: "id", id: sessionId } as const;
    const on = (at: Database) =>
      createPostgresConversationHiding(at, "disabled");
    return {
      hideFirst: () => hiddenBy(db, world, hider, sessionId),
      bookFirst: () => deletedBy(db, world, world.admin, sessionId),
      hide: (at: Database) => on(at).hide({ ...actIn(world, hider), ref }),
      hideByAnother: (at: Database) =>
        on(at).hide({ ...actIn(world, world.primaryOwner), ref }),
      book: (at: Database) =>
        on(at).scheduleDeletion({
          ...actIn(world, world.admin),
          ref,
          reason: "personal_data",
        }),
      cancel: (hiddenId: string) => (at: Database) =>
        on(at).cancelDeletion({ ...actIn(world, world.admin), hiddenId }),
      cancelByAnother: (hiddenId: string) => (at: Database) =>
        on(at).cancelDeletion({
          ...actIn(world, world.primaryOwner),
          hiddenId,
        }),
      hiddenId: () => sessionHidingOf(db, sessionId),
      receipts: async (operation: string) =>
        rowsOf(
          await db.execute(sql`
            SELECT 1 FROM receipts WHERE owner_id = ${world.workspaceId}
              AND operation = ${operation}`),
        ).length,
    };
  }

  const stateOf = async (hiddenId: string) =>
    rowsOf<{ state: string }>(
      await db.execute(sql`
        SELECT state FROM hidden_conversations WHERE id = ${hiddenId}::uuid`),
    )[0]?.state;

  const deletionPass = (at: Database) =>
    createPostgresConversationDeletion(at, "disabled").run((error) => {
      throw error;
    });

  /** What each is answered, the later begun before the earlier commits. */
  async function atOnce<A, B>(
    earlier: (at: Database) => Promise<A>,
    later: (at: Database) => Promise<B>,
    between: () => Promise<unknown> = async () => {},
  ): Promise<[A, B]> {
    let waiting: Promise<B> | undefined;
    const first = await db.transaction(async (raw) => {
      const tx = raw as unknown as Database;
      const answer = await earlier(tx);
      await between();
      let settled = false;
      waiting = later(db).finally(() => {
        settled = true;
      });
      expect(await waitsOn(db, await backendPid(tx), () => settled)).toBe(true);
      return answer;
    });
    return [first, await (waiting as Promise<B>)];
  }

  test("hide and hide: hidden once, and one who pressed twice is told nothing else", async () => {
    const at = await scene();
    const [first, second] = await atOnce(at.hide, at.hide);
    expect(first).toEqual({
      outcome: "hidden",
      hiddenId: expect.any(String),
    });
    expect(second).toEqual(first);
    expect(await at.receipts("hide_conversation")).toBe(1);
  }, 30_000);

  // A 1:1 is hidden by its person alone.
  test.skipIf(kind === "a 1:1")(
    "hide and another's hide: hidden once, and the other is told it is",
    async () => {
      const at = await scene();
      const [, second] = await atOnce(at.hide, at.hideByAnother);
      expect(second).toEqual({ outcome: "wrong_state", state: "hidden" });
      expect(await at.receipts("hide_conversation")).toBe(1);
    },
    30_000,
  );

  test.each(["in sight", "hidden"])(
    "call off and another's call off: told once, and the other what it is now, of one that was %s before",
    async (before) => {
      const at = await scene();
      if (before === "hidden") await at.hideFirst();
      const hiddenId = await at.bookFirst();
      const [, second] = await atOnce(
        at.cancel(hiddenId),
        at.cancelByAnother(hiddenId),
      );
      expect(second).toEqual({
        outcome: "wrong_state",
        state: before === "hidden" ? "hidden" : "shown",
      });
      expect(await at.receipts("cancel_conversation_deletion")).toBe(1);
    },
    30_000,
  );

  test("hide and delete: one hiding, booked, whichever came first", async () => {
    const hidden = await scene();
    const [first, second] = await atOnce(hidden.hide, hidden.book);
    expect(first.outcome).toBe("hidden");
    expect(second).toEqual(first as typeof second);
    const hiddenId = (await hidden.hiddenId()) as string;
    expect(await stateOf(hiddenId)).toBe("delete_scheduled");
    // It was hidden as the deletion was booked, so that is what it returns to.
    expect(await hidden.cancel(hiddenId)(db)).toEqual({ outcome: "done" });
    expect(await hidden.hiddenId()).toBe(hiddenId);

    const booked = await scene();
    const [, late] = await atOnce(booked.book, booked.hide);
    expect(late).toEqual({
      outcome: "booked",
      hiddenId: (await booked.hiddenId()) as string,
      deleteAfter: expect.any(Date),
    });
  }, 30_000);

  test.each(["in sight", "hidden"])(
    "call off and call off: both done, told once, of one that was %s before",
    async (before) => {
      const at = await scene();
      if (before === "hidden") await at.hideFirst();
      const hiddenId = await at.bookFirst();
      const cancel = at.cancel(hiddenId);
      const done = { outcome: "done" } as const;
      expect(await atOnce(cancel, cancel)).toEqual([done, done]);
      expect(await at.hiddenId()).toBe(before === "hidden" ? hiddenId : null);
      expect(await at.receipts("cancel_conversation_deletion")).toBe(1);
    },
    30_000,
  );

  test("call off and the start of the deletion: the one that came first holds", async () => {
    const dueIn = (hiddenId: string, seconds: number) =>
      db.execute(sql`
        UPDATE hidden_conversations
        SET delete_after = clock_timestamp() + make_interval(secs => ${seconds}::int)
        WHERE id = ${hiddenId}::uuid`);
    const kept = await scene();
    const keptId = await kept.bookFirst();
    await dueIn(keptId, 3);
    const [cancelled, passed] = await atOnce(
      kept.cancel(keptId),
      deletionPass,
      () => new Promise((resolve) => setTimeout(resolve, 3_500)),
    );
    expect(cancelled).toEqual({ outcome: "done" });
    expect(passed).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(await kept.hiddenId()).toBeNull();

    const gone = await scene();
    const goneId = await gone.bookFirst();
    await dueIn(goneId, 0);
    const [, late] = await atOnce(deletionPass, gone.cancel(goneId));
    expect(late).toEqual({ outcome: "wrong_state", state: "deleting" });
  }, 30_000);
});
