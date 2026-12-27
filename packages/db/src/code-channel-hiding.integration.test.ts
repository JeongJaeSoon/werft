import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { sessionHidingOf } from "./sessions/index.ts";
import { rowsOf } from "./statement-rows.ts";
import { createPostgresConversationHiding } from "./surface/conversation-hiding.ts";
import { createPostgresSessionLinkStore } from "./surface/session-links.ts";
import {
  allowCodeChannels,
  begunWork,
  linkIn,
  moveWork,
} from "./testing/code-channel-hiding.ts";
import {
  actIn,
  besideAgent,
  hidingWorld,
  openedSession,
} from "./testing/hiding.ts";
import { backendPid, waitsOn } from "./testing/lock-wait.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

/**
 * A session linked in a code channel over one connection as the conversation
 * is hidden over another: one waits for the other, and it is hidden with the
 * rest whichever went first.
 */
integration("a hide and a link in a code channel at once", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "code_channel_hiding" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  async function scene() {
    const world = await hidingWorld(db);
    await allowCodeChannels(db, world);
    const work = await begunWork(db, world, "1720000001.000100");
    await moveWork(db, world, work, "C0CODE");
    const beside = await besideAgent(db, world);
    const link = await linkIn(db, beside, {
      channelId: "C0CODE",
      threadTs: "1720000002.000100",
      sessionId: null,
    });
    const late = await openedSession(db, beside, world.member, null);
    return {
      work,
      link,
      late,
      hide: () =>
        createPostgresConversationHiding(db, "disabled").hide({
          ...actIn(world, world.primaryOwner),
          ref: { by: "id", id: work.sessionId },
          reason: "sensitive",
          keep: [],
        }),
      attach: () =>
        createPostgresSessionLinkStore(db).attachSession(link, late),
    };
  }

  /** The backend that waits on a lock `blocker` holds. */
  async function waiter(blocker: number): Promise<number> {
    const [row] = rowsOf<{ pid: number }>(
      await db.execute(sql`
        SELECT pid FROM pg_stat_activity
        WHERE ${blocker}::int = ANY(pg_blocking_pids(pid)) LIMIT 1`),
    );
    if (row === undefined) throw new Error("nothing waits");
    return row.pid;
  }

  /**
   * Runs `first` until it waits for `row`, which is held here, then `second`;
   * whether that waited for the first.
   */
  async function overlapped(
    row: SQL,
    first: () => Promise<unknown>,
    second: () => Promise<unknown>,
  ): Promise<boolean> {
    let ended: Promise<unknown>[] = [];
    const waited = await db.transaction(async (tx) => {
      const holder = await backendPid(tx as unknown as Database);
      await tx.execute(row);
      let settled = false;
      const one = first().finally(() => {
        settled = true;
      });
      ended = [one];
      if (!(await waitsOn(db, holder, () => settled))) return false;
      const holding = await waiter(holder);
      let over = false;
      const other = second().finally(() => {
        over = true;
      });
      ended = [one, other];
      return waitsOn(db, holding, () => over);
    });
    await Promise.all(ended);
    return waited;
  }

  async function hiddenTogether(at: Awaited<ReturnType<typeof scene>>) {
    const hiddenId = await sessionHidingOf(db, at.work.sessionId);
    expect(hiddenId).not.toBeNull();
    expect(await sessionHidingOf(db, at.late)).toBe(hiddenId);
    const statuses = rowsOf<{ status: string }>(
      await db.execute(sql`
        SELECT DISTINCT status FROM sessions
        WHERE id IN (${at.work.sessionId}::uuid, ${at.late}::uuid)`),
    );
    expect(statuses).toHaveLength(1);
    expect(statuses).not.toEqual([{ status: "queued" }]);
  }

  test("the link first: the hide waits for it and finds it", async () => {
    const at = await scene();
    expect(
      await overlapped(
        sql`SELECT 1 FROM session_links WHERE id = ${at.link}::uuid FOR UPDATE`,
        at.attach,
        at.hide,
      ),
    ).toBe(true);
    await hiddenTogether(at);
  }, 30_000);

  test("the hide first: the link waits for it and is hidden and stopped", async () => {
    const at = await scene();
    expect(
      await overlapped(
        sql`SELECT 1 FROM conversation_topics
          WHERE id = ${at.work.topicId}::uuid FOR UPDATE`,
        at.hide,
        at.attach,
      ),
    ).toBe(true);
    await hiddenTogether(at);
  }, 30_000);
});
