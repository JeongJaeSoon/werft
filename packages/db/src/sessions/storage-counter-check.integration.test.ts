import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import {
  STORAGE_LIMIT_SETTING,
  STORAGE_LIMIT_SQLSTATE,
} from "./input-limits.ts";
import {
  checkStorageCounter,
  STORAGE_COUNTER_CHECK_LOCK_KEY,
} from "./storage-counter-check.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the daily storage counter check on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "storage_check_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  test("a replica that finds the check running skips it", async () => {
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("SELECT pg_advisory_xact_lock($1)", [
        STORAGE_COUNTER_CHECK_LOCK_KEY,
      ]);
      expect(await checkStorageCounter(db, { timeoutMs: 60_000 })).toEqual({
        outcome: "busy",
      });
      await other.query("COMMIT");
      expect(await checkStorageCounter(db, { timeoutMs: 60_000 })).toEqual({
        outcome: "checked",
        counterBytes: 0,
        actualBytes: 0,
      });
    } finally {
      other.release();
    }
  });

  test("a scan that runs past its timeout is cancelled by the server", async () => {
    const other = await pool.connect();
    // Without the check's own timeout the scan would wait on this lock for
    // good: the server ends this session after 5 s idle instead, so the test
    // fails on its assertion and leaves no lock behind.
    other.on("error", () => {});
    try {
      await other.query("SET idle_in_transaction_session_timeout = 5000");
      await other.query("BEGIN");
      await other.query("LOCK TABLE turns IN ACCESS EXCLUSIVE MODE");
      const failure = await checkStorageCounter(db, { timeoutMs: 300 }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(findPgError(failure, "57014")).toBeDefined();
    } finally {
      await other.query("ROLLBACK").catch(() => {});
      other.release(true);
    }
  }, 15_000);

  const counterBytes = async () =>
    Number(
      (
        await pool.query(
          "SELECT bytes FROM storage_usage WHERE scope = 'installation'",
        )
      ).rows[0]?.bytes,
    );

  const heldBytes = async () =>
    Number(
      (
        await pool.query(
          "SELECT coalesce(sum(octet_length(message)), 0) AS n FROM turns",
        )
      ).rows[0]?.n,
    );

  /** Turns of 60 and 40 bytes, and a counter that says `counter`. */
  async function drifted(counter: number): Promise<string> {
    const session = crypto.randomUUID();
    await pool.query("DELETE FROM turns");
    await pool.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, status)
       VALUES ($1, 'owner-a', 'https://example.invalid/r.git', 'main', 'idle')`,
      [session],
    );
    await pool.query(
      `INSERT INTO turns (session_id, sequence, message, status)
       VALUES ($1, 1, repeat('a', 60), 'queued'),
         ($1, 2, repeat('b', 40), 'queued')`,
      [session],
    );
    await pool.query(
      "UPDATE storage_usage SET bytes = $1 WHERE scope = 'installation'",
      [counter],
    );
    return session;
  }

  const takeIn = (client: PoolClient, session: string, bytes: number) =>
    client.query(
      `INSERT INTO turns (session_id, sequence, message, status)
       VALUES ($1, 3, repeat('c', $2), 'queued')`,
      [session, bytes],
    );

  /** A turn's text emptied and its bytes given back, as a purge does it. */
  async function emptyFirst(client: PoolClient, session: string) {
    await client.query(
      "UPDATE turns SET message = '' WHERE session_id = $1 AND sequence = 1",
      [session],
    );
    await client.query(
      `UPDATE storage_usage SET bytes = greatest(bytes - 60, 0)
       WHERE scope = 'installation'`,
    );
  }

  /**
   * Starts the check while `write` is uncommitted and holds the counter's
   * row, so the check reads from before it and writes after it.
   */
  async function checkAcross(write: (client: PoolClient) => Promise<unknown>) {
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await write(other);
      const pid = Number(
        (await other.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid,
      );
      let settled = false;
      const check = checkStorageCounter(db, { timeoutMs: 60_000 }).finally(
        () => {
          settled = true;
        },
      );
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      await other.query("COMMIT");
      return await check;
    } finally {
      await other.query("ROLLBACK").catch(() => {});
      other.release();
    }
  }

  test.each([
    ["too high", 150],
    ["too low", 70],
  ])(
    "a counter %s is corrected around a message taken in and one emptied meanwhile",
    async (_, counter) => {
      const session = await drifted(counter);
      await checkAcross(async (client) => {
        await takeIn(client, session, 25);
        // The charge now rather than at commit, so the row is held from here.
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await emptyFirst(client, session);
      });
      expect(await heldBytes()).toBe(65);
      expect(await counterBytes()).toBe(65);
    },
    30_000,
  );

  test("a purge that floors the counter while it is being raised is not counted twice", async () => {
    const session = await drifted(0);
    expect(
      await checkAcross((client) => emptyFirst(client, session)),
    ).toMatchObject({ counterBytes: 0, correctedBytes: 40 });
    expect(await counterBytes()).toBe(40);
  }, 30_000);

  test("a message that arrives behind the correction is judged by the corrected counter", async () => {
    const session = await drifted(0);
    const blocker = await pool.connect();
    const sender = await pool.connect();
    const waiting = async (count: number) => {
      for (let attempt = 0; attempt < 500; attempt++) {
        const { rows } = await pool.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (rows[0]?.n >= count) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    };
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT 1 FROM storage_usage FOR UPDATE");
      const check = checkStorageCounter(db, { timeoutMs: 60_000 });
      expect(await waiting(1)).toBe(true);
      await sender.query("BEGIN");
      await sender.query("SELECT set_config($1, '105', true)", [
        STORAGE_LIMIT_SETTING,
      ]);
      await takeIn(sender, session, 10);
      const sent = sender.query("COMMIT").then(
        () => "accepted",
        (error: unknown) =>
          findPgError(error, STORAGE_LIMIT_SQLSTATE) ? "refused" : "failed",
      );
      expect(await waiting(2)).toBe(true);
      await blocker.query("COMMIT");
      await check;
      // 100 held and 10 more is past 105; against the counter's 0 it was not.
      expect(await sent).toBe("refused");
      expect(await counterBytes()).toBe(100);
    } finally {
      await blocker.query("ROLLBACK").catch(() => {});
      await sender.query("ROLLBACK").catch(() => {});
      blocker.release();
      sender.release();
    }
  }, 30_000);
});
