import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool, type PoolClient } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

/** Long enough for a statement that does not wait to have finished. */
const SETTLE_MS = 400;

/** "waited" if `work` has not finished within SETTLE_MS. */
async function waits(work: Promise<unknown>): Promise<"waited" | "done"> {
  return Promise.race([
    work.then(() => "done" as const),
    Bun.sleep(SETTLE_MS).then(() => "waited" as const),
  ]);
}

// The totals table is kept by triggers that lock the installation's
// storage_usage row, the one the storage charge on every turn insert locks,
// and then one advisory lock. PGlite has one connection, so only real
// connections can show a settle waiting for another, or two lock orders
// meeting.
integration("settled turn totals under concurrent writers", () => {
  let database: TempDatabase;
  let pool: Pool;
  let nextSequence = 1;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "turn_settled_totals_it" });
    pool = new Pool({ connectionString: database.url, max: 12 });
  });

  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  // TRUNCATE clears the totals through its own trigger.
  beforeEach(async () => {
    await pool.query("TRUNCATE turns, sessions CASCADE");
  });

  async function newSession(): Promise<string> {
    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, status, admission_state)
       VALUES ($1, 'owner-totals-it', 'https://example.invalid/r.git', 'main', 'idle', 'active')`,
      [id],
    );
    return id;
  }

  async function runningTurns(
    sessionId: string,
    count: number,
  ): Promise<number[]> {
    const first = nextSequence;
    nextSequence += count;
    const result = await pool.query<{ id: number }>(
      `INSERT INTO turns (session_id, sequence, message, status, started_at)
       SELECT $1, s, 'hi', 'running', now() - interval '10 seconds'
       FROM generate_series($2::int, $3::int) AS s
       RETURNING id`,
      [sessionId, first, first + count - 1],
    );
    return result.rows.map((row) => Number(row.id));
  }

  function insertQueued(connection: PoolClient, sessionId: string) {
    return connection.query(
      `INSERT INTO turns (session_id, sequence, message, status)
       VALUES ($1, $2, 'hi', 'queued')`,
      [sessionId, nextSequence++],
    );
  }

  function settle(connection: PoolClient, id: number, seconds: number) {
    return connection.query(
      `UPDATE turns SET status = 'completed',
         ended_at = started_at + make_interval(secs => $2)
       WHERE id = $1`,
      [id, seconds],
    );
  }

  /** The totals hold what a count over every settled turn gives. */
  async function expectTotalsMatchTurns() {
    const counted = await pool.query(
      `SELECT status, turn_settled_upto(started_at, ended_at) AS upto,
         count(*)::int AS turns,
         coalesce(sum(greatest(extract(epoch FROM ended_at - started_at), 0)), 0)::float8 AS seconds
       FROM turns
       WHERE status IN ('completed', 'failed', 'interrupted', 'cancelled')
       GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    const totals = await pool.query(
      `SELECT status, upto, turns::int AS turns, seconds::float8 AS seconds
       FROM turn_settled_totals WHERE turns <> 0 ORDER BY 1, 2`,
    );
    expect(totals.rows).toEqual(counted.rows);
  }

  /**
   * How many requests for the totals lock in this database the server holds
   * back, polled until it reaches `expected` or a few seconds pass.
   */
  async function waitingOnTotalsLock(expected: number): Promise<number> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const result = await pool.query<{ waiting: string }>(
        `SELECT count(*) AS waiting FROM pg_locks
         WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND ((classid::int8 << 32) | objid::int8) = hashtextextended('turn_settled_totals', 0)`,
      );
      const waiting = Number(result.rows[0]?.waiting ?? 0);
      if (waiting === expected || Date.now() > deadline) return waiting;
      await Bun.sleep(25);
    }
  }

  async function backendOf(connection: PoolClient): Promise<number> {
    const result = await connection.query<{ pid: number }>(
      "SELECT pg_backend_pid() AS pid",
    );
    return Number(result.rows[0]?.pid);
  }

  /** Whether the server holds backend `pid` back on a lock within a few seconds. */
  async function heldBack(pid: number): Promise<boolean> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const result = await pool.query<{ held: boolean }>(
        "SELECT cardinality(pg_blocking_pids($1)) > 0 AS held",
        [pid],
      );
      if (result.rows[0]?.held) return true;
      await Bun.sleep(25);
    }
    return false;
  }

  async function storedBytes(): Promise<{ bytes: number }[]> {
    const result = await pool.query<{ bytes: number }>(
      "SELECT bytes::int AS bytes FROM storage_usage WHERE scope = 'installation'",
    );
    return result.rows;
  }

  test("a settle waits for the totals lock another transaction holds, and both settles are counted", async () => {
    const [first, second] = await runningTurns(await newSession(), 2);
    const ahead = await pool.connect();
    const behind = await pool.connect();
    try {
      await ahead.query("BEGIN");
      await ahead.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('turn_settled_totals', 0))",
      );
      await behind.query("BEGIN");
      await settle(behind, Number(second), 5);
      // The count runs at commit, so the commit is what waits.
      const committing = behind.query("COMMIT");
      committing.catch(() => {});
      expect(await waitingOnTotalsLock(1)).toBe(1);
      expect(await waits(committing)).toBe("waited");

      await ahead.query("COMMIT");
      await committing;
      // Only now: settled while holding the totals lock, the count would
      // wait for the storage_usage row the behind commit holds.
      await settle(ahead, Number(first), 5);
    } finally {
      ahead.release(true);
      behind.release(true);
    }
    const cell = await pool.query<{ turns: number }>(
      `SELECT turns::int AS turns FROM turn_settled_totals
       WHERE status = 'completed' AND upto = 5`,
    );
    expect(cell.rows).toEqual([{ turns: 2 }]);
    await expectTotalsMatchTurns();
  });

  test("transactions that insert then settle and others that settle then insert, run together, do not deadlock", async () => {
    const WORKERS = 8;
    const ROUNDS = 25;
    const sessionId = await newSession();
    const toSettle = await runningTurns(sessionId, WORKERS * ROUNDS);

    const failures: string[] = [];
    await Promise.all(
      Array.from({ length: WORKERS }, async (_, worker) => {
        const connection = await pool.connect();
        try {
          for (let round = 0; round < ROUNDS; round++) {
            const target = Number(toSettle[worker * ROUNDS + round]);
            try {
              await connection.query("BEGIN");
              // The storage charge of the insert and the settle count both
              // run at commit, in the order the statements queued them.
              if ((worker + round) % 2 === 0) {
                await insertQueued(connection, sessionId);
                await settle(connection, target, 3);
              } else {
                await settle(connection, target, 3);
                await insertQueued(connection, sessionId);
              }
              await connection.query("COMMIT");
            } catch (error) {
              failures.push(
                `${(error as { code?: string }).code}: ${(error as Error).message}`,
              );
              await connection.query("ROLLBACK");
            }
          }
        } finally {
          connection.release();
        }
      }),
    );

    expect(failures).toEqual([]);
    const cell = await pool.query<{ turns: number }>(
      `SELECT turns::int AS turns FROM turn_settled_totals
       WHERE status = 'completed' AND upto = 3`,
    );
    expect(cell.rows).toEqual([{ turns: WORKERS * ROUNDS }]);
    await expectTotalsMatchTurns();
  });

  test("a transaction that holds the storage_usage row, then inserts and settles turns, commits while another settles and inserts, and neither deadlocks", async () => {
    const sessionId = await newSession();
    const [first, second] = await runningTurns(sessionId, 2);
    const holder = await pool.connect();
    const other = await pool.connect();
    let before = 0;
    try {
      await holder.query("BEGIN");
      // As an API build from before the charge moved to the commit does.
      const usage = await holder.query<{ bytes: string }>(
        "SELECT bytes FROM storage_usage WHERE scope = 'installation' FOR UPDATE",
      );
      before = Number(usage.rows[0]?.bytes);
      await insertQueued(holder, sessionId);
      await settle(holder, Number(first), 4);

      const otherPid = await backendOf(other);
      await other.query("BEGIN");
      await settle(other, Number(second), 4);
      await insertQueued(other, sessionId);
      const committing = other.query("COMMIT");
      committing.catch(() => {});
      expect(await heldBack(otherPid)).toBe(true);

      await holder.query("COMMIT");
      await committing;
    } finally {
      holder.release(true);
      other.release(true);
    }
    expect(await storedBytes()).toEqual([{ bytes: before + 4 }]);
    const cell = await pool.query<{ turns: number }>(
      `SELECT turns::int AS turns FROM turn_settled_totals
       WHERE status = 'completed' AND upto = 4`,
    );
    expect(cell.rows).toEqual([{ turns: 2 }]);
    await expectTotalsMatchTurns();
  }, 30_000);

  test("with no storage_usage row yet, a settle that meets the first charge is neither held for good nor refused", async () => {
    const sessionId = await newSession();
    const [first, second] = await runningTurns(sessionId, 2);
    await pool.query("DELETE FROM storage_usage");
    const gate = await pool.connect();
    const settlesFirst = await pool.connect();
    const insertsFirst = await pool.connect();
    try {
      const settlingPid = await backendOf(settlesFirst);
      const insertingPid = await backendOf(insertsFirst);
      // Holding the totals lock lets both commits get under way before
      // either goes on; the one that settles first is let through first.
      await gate.query("BEGIN");
      await gate.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('turn_settled_totals', 0))",
      );
      await settlesFirst.query("BEGIN");
      await settle(settlesFirst, Number(second), 6);
      await insertQueued(settlesFirst, sessionId);
      const settling = settlesFirst.query("COMMIT");
      settling.catch(() => {});
      expect(await heldBack(settlingPid)).toBe(true);

      await insertsFirst.query("BEGIN");
      await insertQueued(insertsFirst, sessionId);
      await settle(insertsFirst, Number(first), 6);
      const inserting = insertsFirst.query("COMMIT");
      inserting.catch(() => {});
      expect(await heldBack(insertingPid)).toBe(true);

      await gate.query("COMMIT");
      await settling;
      await inserting;
    } finally {
      gate.release(true);
      settlesFirst.release(true);
      insertsFirst.release(true);
    }
    expect(await storedBytes()).toEqual([{ bytes: 4 }]);
    const cell = await pool.query<{ turns: number }>(
      `SELECT turns::int AS turns FROM turn_settled_totals
       WHERE status = 'completed' AND upto = 6`,
    );
    expect(cell.rows).toEqual([{ turns: 2 }]);
    await expectTotalsMatchTurns();
  }, 30_000);
});
