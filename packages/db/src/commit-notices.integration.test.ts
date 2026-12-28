import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, type Pool } from "pg";
import {
  CommitNoticeSender,
  notifyAfterCommit,
  sendNoticesAfterCommit,
} from "./commit-notices.ts";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "./pool.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";

const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

/**
 * On PostgreSQL itself: what a listening connection hears of a database that
 * sends its notices after commit, and which connection it hears it from.
 */
integration("notices sent after commit on PostgreSQL", () => {
  // A channel and a connection name of this run alone: other tests of the
  // suite tell and listen on the same server.
  let channel: string;
  let name: string;
  let listener: Client;
  let pool: Pool;
  let sender: CommitNoticeSender;
  let db: Database;
  /** Each notice heard, with the name of the connection that sent it. */
  let heard: { payload: string; from: number }[];

  const senderPids = async () =>
    (
      await listener.query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE application_name = $1",
        [`werft:${name}+moved-calls`],
      )
    ).rows.map((row) => row.pid);

  async function until(check: () => boolean) {
    for (let tries = 0; !check(); tries += 1) {
      if (tries > 500) throw new Error("never happened");
      await Bun.sleep(10);
    }
  }

  beforeEach(async () => {
    const run = randomUUID().replaceAll("-", "");
    channel = `commit_notices_${run}`;
    name = `notices-${run}`;
    heard = [];
    listener = new Client({ connectionString: databaseUrl });
    await listener.connect();
    await listener.query(`LISTEN ${channel}`);
    listener.on("notification", (message) => {
      heard.push({ payload: message.payload ?? "", from: message.processId });
    });
    const logger = createLogger({ sinks: [new MemoryLogSink()] });
    pool = createEnforcedPool(
      databaseUrl ?? "",
      logger,
      "notices-test",
      JOB_POOL_TIMEOUTS,
      { max: 2 },
    );
    sender = new CommitNoticeSender(databaseUrl ?? "", logger, name, {
      reconnectDelayMs: 50,
    });
    db = sendNoticesAfterCommit(
      drizzle(pool, { schema }) as unknown as Database,
      sender,
    );
  });

  afterEach(async () => {
    await sender.close();
    await pool.end();
    await listener.end();
  });

  test("a transaction that rolls back is never heard; one that commits is heard once, from the sender's connection", async () => {
    const rolledBack = db.transaction(async (tx) => {
      await notifyAfterCommit(tx, channel, "undone");
      throw new Error("rolled back");
    });
    await expect(rolledBack).rejects.toThrow("rolled back");
    await db.transaction(async (tx) => {
      await notifyAfterCommit(tx, channel, "committed");
      await notifyAfterCommit(tx, channel, "committed");
      await tx
        .transaction(async (inner) => {
          await notifyAfterCommit(inner, channel, "savepoint undone");
          throw new Error("savepoint rolled back");
        })
        .catch(() => {});
    });
    await until(() => heard.length > 0);
    // Anything else told would have arrived with it, or right behind.
    await Bun.sleep(100);
    await listener.query("SELECT 1");
    expect(heard.map((notice) => notice.payload)).toEqual(["committed"]);
    // Not from a connection of the pool that committed: the commit took no
    // notify lock.
    expect(await senderPids()).toEqual([heard[0]?.from ?? 0]);
  });

  test("notices told while the sender's connection is gone are heard once it is back", async () => {
    await notifyAfterCommit(db, channel, "before");
    await until(() => heard.length === 1);
    const [pid] = await senderPids();
    await listener.query("SELECT pg_terminate_backend($1)", [pid]);
    await until(() => !sender.connected);
    await db.transaction(async (tx) => {
      await notifyAfterCommit(tx, channel, "while down");
    });
    await until(() => heard.length === 2);
    expect(heard.map((notice) => notice.payload)).toEqual([
      "before",
      "while down",
    ]);
    expect(heard[1]?.from).not.toBe(pid);
  });
});
