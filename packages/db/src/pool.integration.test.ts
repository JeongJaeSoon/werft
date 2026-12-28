import { describe, expect, test } from "bun:test";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import { Pool } from "pg";
import {
  ConnectionLineStalledError,
  connectionFailureKind,
  createEnforcedPool,
  JOB_POOL_TIMEOUTS,
  LINE_STALL_MS,
  RequestDeadline,
  RequestDeadlineExceededError,
  runWithDeadline,
} from "./pool.ts";

const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("enforced pool on PostgreSQL", () => {
  test("the server applies the session limits and the role name", async () => {
    const pool = createEnforcedPool(
      databaseUrl ?? "",
      createLogger(),
      "reconciler",
      JOB_POOL_TIMEOUTS,
    );
    try {
      const { rows } = await pool.query<Record<string, string>>(
        `SELECT current_setting('statement_timeout') AS statement_timeout,
                current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction,
                application_name
           FROM pg_stat_activity WHERE pid = pg_backend_pid()`,
      );
      expect(rows[0]).toEqual({
        statement_timeout: "10s",
        idle_in_transaction: "30s",
        application_name: "werft:reconciler+moved-calls",
      });
    } finally {
      await pool.end();
    }
  });

  test("a connection string inside the URL lifts no limit and opens no reader", async () => {
    // What pg would read last, over everything the pool laid on the URL.
    const inner = new URL(databaseUrl ?? "");
    for (const [key, value] of [
      ["statement_timeout", "0"],
      ["idle_in_transaction_session_timeout", "0"],
      ["application_name", "inner"],
      ["options", "-c default_transaction_read_only=off"],
    ] as const) {
      inner.searchParams.set(key, value);
    }
    const written = new URL(databaseUrl ?? "");
    written.searchParams.set("connectionString", inner.href);
    const pool = createEnforcedPool(
      written.href,
      createLogger(),
      "reconciler",
      JOB_POOL_TIMEOUTS,
      { readOnly: true },
    );
    try {
      const { rows } = await pool.query<Record<string, string>>(
        `SELECT current_setting('statement_timeout') AS statement_timeout,
                current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction,
                current_setting('default_transaction_read_only') AS read_only,
                application_name
           FROM pg_stat_activity WHERE pid = pg_backend_pid()`,
      );
      expect(rows[0]).toEqual({
        statement_timeout: "10s",
        idle_in_transaction: "30s",
        read_only: "on",
        // The URL may name the connection, inside as outside.
        application_name: "inner+moved-calls",
      });
    } finally {
      await pool.end();
    }
  });

  test("no error a read timeout produces carries the client", async () => {
    // statement_timeout high so only the client-side read timeout can fire,
    // as it does when the server is frozen and never answers.
    const pool = createEnforcedPool(databaseUrl ?? "", createLogger(), "job", {
      connectMs: 1_000,
      statementMs: 30_000,
      queryMs: 300,
    });
    try {
      const client = await pool.connect();
      const settle = (text: string) =>
        client
          .query(text)
          .then(() => null)
          .catch((error: unknown) => error);
      // The second one waits behind the first on the same connection.
      const [stuck, queued] = await Promise.all([
        settle("SELECT pg_sleep(5)"),
        settle("SELECT 1"),
      ]);
      // Anything pg-pool's idle listener would stamp lands a tick later.
      await Bun.sleep(100);
      expect(stuck).toMatchObject({ message: "Query read timeout" });
      expect(queued).toBeInstanceOf(Error);
      // A crashed job prints its error with every own property; the client
      // carries the connection password, so it must never ride along.
      for (const failure of [stuck, queued]) {
        expect(Object.keys(failure as object)).not.toContain("client");
      }
      expect(pool.totalCount).toBe(0);
    } finally {
      await pool.end();
    }
  }, 30_000);

  // Both timeouts far away, so only the request deadline can end a statement.
  const lenient = { connectMs: 5_000, statementMs: 30_000, queryMs: 30_000 };
  const deadlineIn = (ms: number) =>
    new RequestDeadline(performance.now() + ms);
  const settle = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );

  test("a statement still running at the request deadline is cut off and its client evicted", async () => {
    const pool = createEnforcedPool(
      databaseUrl ?? "",
      createLogger(),
      "api",
      lenient,
    );
    try {
      const client = await pool.connect();
      const started = performance.now();
      const failure = await runWithDeadline(deadlineIn(300), () =>
        client.query("SELECT pg_sleep(5)"),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(failure).toMatchObject({ message: "Query read timeout" });
      await Bun.sleep(50);
      expect(pool.totalCount).toBe(0);
    } finally {
      await pool.end();
    }
  }, 30_000);

  test("a statement issued after the deadline never reaches the server", async () => {
    const pool = createEnforcedPool(
      databaseUrl ?? "",
      createLogger(),
      "api",
      lenient,
    );
    const table = `deadline_probe_${crypto.randomUUID().replaceAll("-", "")}`;
    try {
      await pool.query(`CREATE TABLE ${table} (id int)`);
      const deadline = deadlineIn(200);
      const client = await pool.connect();
      await runWithDeadline(deadline, () => client.query("BEGIN"));
      await Bun.sleep(250);
      const failure = await runWithDeadline(deadline, () =>
        client.query(`INSERT INTO ${table} VALUES (1)`),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(RequestDeadlineExceededError);
      // The open transaction went with the socket rather than back to the pool.
      await Bun.sleep(50);
      expect(pool.totalCount).toBe(0);
      expect(() => client.release()).not.toThrow();
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM ${table}`,
      );
      expect(rows).toEqual([{ n: 0 }]);
      // Once the request has answered, the same scope no longer limits anything.
      deadline.finish();
      const after = await runWithDeadline(deadline, () =>
        pool.query("SELECT 1 AS ok"),
      );
      expect(after.rows).toEqual([{ ok: 1 }]);
    } finally {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.end();
    }
  }, 30_000);

  test("pool.query waiting for a client keeps its own deadline, not the releaser's", async () => {
    const pool = createEnforcedPool(
      databaseUrl ?? "",
      createLogger(),
      "api",
      lenient,
    );
    // One client, so the second caller queues until the first releases.
    (pool.options as { max: number }).max = 1;
    try {
      const holder = await pool.connect();
      const started = performance.now();
      const waiting = runWithDeadline(deadlineIn(400), () =>
        pool.query("SELECT pg_sleep(5)"),
      ).then(
        () => null,
        (error: unknown) => error,
      );
      await Bun.sleep(50);
      // Released from a context with no deadline at all.
      holder.release();
      const failure = await waiting;
      expect(failure).toMatchObject({ message: "Query read timeout" });
      expect(performance.now() - started).toBeLessThan(2_000);
    } finally {
      await pool.end();
    }
  }, 30_000);

  test("a waiter whose deadline passes takes no client, and the one it would have got stays pooled", async () => {
    const pool = createEnforcedPool(
      databaseUrl ?? "",
      createLogger(),
      "api",
      lenient,
    );
    (pool.options as { max: number }).max = 1;
    try {
      const holder = await pool.connect();
      const started = performance.now();
      const failure = await settle(
        runWithDeadline(deadlineIn(200), () => pool.query("SELECT 1")),
      );
      expect(failure).toBeInstanceOf(RequestDeadlineExceededError);
      expect(performance.now() - started).toBeLessThan(1_000);
      holder.release();
      await Bun.sleep(50);
      // Handed to nobody and not destroyed: the healthy connection is idle.
      expect(pool.totalCount).toBe(1);
      expect(pool.idleCount).toBe(1);
      expect((await pool.query("SELECT 1 AS ok")).rows).toEqual([{ ok: 1 }]);
    } finally {
      await pool.end();
    }
  }, 30_000);

  test("an expired deadline evicts a client idle between two statements of an open transaction", async () => {
    const pool = createEnforcedPool(
      databaseUrl ?? "",
      createLogger(),
      "api",
      lenient,
    );
    const table = `deadline_idle_${crypto.randomUUID().replaceAll("-", "")}`;
    try {
      await pool.query(`CREATE TABLE ${table} (id int)`);
      const deadline = deadlineIn(10_000);
      const client = await runWithDeadline(deadline, () => pool.connect());
      await runWithDeadline(deadline, async () => {
        await client.query("BEGIN");
        await client.query(`INSERT INTO ${table} VALUES (1)`);
        await client.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      });
      // The handler now waits on something else and never issues COMMIT.
      deadline.expire();
      await Bun.sleep(100);
      expect(pool.totalCount).toBe(0);
      // The lock and the uncommitted row went with the connection.
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM ${table}`,
      );
      expect(rows).toEqual([{ n: 0 }]);
    } finally {
      await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.end();
    }
  }, 30_000);

  test("an idle connection the server drops is logged with its reason", async () => {
    const sink = new MemoryLogSink();
    const pool = createEnforcedPool(
      databaseUrl ?? "",
      createLogger({ sinks: [sink] }),
      "job",
      { connectMs: 1_000, statementMs: 1_000, queryMs: 2_000 },
    );
    const admin = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      const pid = (
        await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      await admin.query("SELECT pg_terminate_backend($1)", [pid]);
      await Bun.sleep(200);
      const dropped = sink.records.find(
        (record) => record.message === "Pooled database connection dropped",
      );
      expect(dropped?.fields).toMatchObject({ pool: "job", code: "57P01" });
      expect(dropped?.fields?.error).toBeString();
    } finally {
      await pool.end();
      await admin.end();
    }
  }, 30_000);

  test("a checked-out connection the server drops fails its holder's next statement, not the process", async () => {
    const pool = createEnforcedPool(databaseUrl ?? "", createLogger(), "job", {
      connectMs: 1_000,
      statementMs: 1_000,
      queryMs: 2_000,
    });
    const admin = new Pool({ connectionString: databaseUrl, max: 1 });
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", onUncaught);
    try {
      // Held between statements, the way a request holds a transaction's
      // client while it awaits something else: pg-pool has taken its idle
      // listener off.
      const client = await pool.connect();
      const pid = (
        await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      await admin.query("SELECT pg_terminate_backend($1)", [pid]);
      await Bun.sleep(200);
      expect(uncaught).toEqual([]);

      const failure = await client.query("SELECT 1").then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      // The API reads these as a storage outage (503); see isStorageUnavailable.
      expect((failure as Error).message).toMatch(
        /^(Client has encountered a connection error|Client was closed and is not queryable|Connection terminated)/,
      );
      expect(Object.keys(failure as object)).not.toContain("client");
      client.release();
      expect(pool.totalCount).toBe(0);
      // The pool hands out a working connection again.
      expect((await pool.query("SELECT 1 AS one")).rows[0]?.one).toBe(1);
    } finally {
      process.off("uncaughtException", onUncaught);
      await pool.end();
      await admin.end();
    }
  }, 30_000);

  test("a read-only pool's connections refuse writes", async () => {
    const open = (readOnly: boolean) =>
      createEnforcedPool(databaseUrl ?? "", createLogger(), "job", lenient, {
        readOnly,
      });
    const reader = open(true);
    const writer = open(false);
    try {
      const write = "CREATE TEMP TABLE read_only_probe (x int)";
      // 25006: read_only_sql_transaction.
      expect(await settle(reader.query(write))).toMatchObject({
        code: "25006",
      });
      expect((await reader.query("SELECT 1 AS one")).rows[0]?.one).toBe(1);
      expect(await settle(writer.query(write))).toBeNull();
    } finally {
      await reader.end();
      await writer.end();
    }
  });
});

integration("the line in front of the pool on PostgreSQL", () => {
  const openPool = (max: number, connectMs = 5_000) =>
    createEnforcedPool(
      databaseUrl ?? "",
      createLogger(),
      "api",
      { connectMs, statementMs: 30_000, queryMs: 30_000 },
      { max },
    );
  const failure = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );

  test("ten slow statements on a pool of two all answer, none refused", async () => {
    // Five rounds of 0.5 s: the last pair waits 2 s, twice what pg-pool
    // alone would have let a waiter wait.
    const pool = openPool(2, 1_000);
    try {
      const failures = await Promise.all(
        Array.from({ length: 10 }, () =>
          failure(pool.query("SELECT pg_sleep(0.5)")),
        ),
      );
      expect(failures).toEqual(Array.from({ length: 10 }, () => null));
      expect(pool.totalCount).toBeLessThanOrEqual(2);
    } finally {
      await pool.end();
    }
  }, 30_000);

  test("a request in line while every connection sleeps 6 s is refused at 5 s", async () => {
    const pool = openPool(2);
    try {
      const sleepers = Array.from({ length: 2 }, () =>
        failure(pool.query("SELECT pg_sleep(6)")),
      );
      await Bun.sleep(100);
      const started = performance.now();
      const refused = await failure(pool.query("SELECT 1"));
      const waited = performance.now() - started;
      expect(refused).toBeInstanceOf(ConnectionLineStalledError);
      expect(connectionFailureKind(refused)).toBe("line_stalled");
      expect(waited).toBeGreaterThanOrEqual(LINE_STALL_MS - 150);
      expect(waited).toBeLessThan(LINE_STALL_MS + 800);
      expect(await Promise.all(sleepers)).toEqual([null, null]);
    } finally {
      await pool.end();
    }
  }, 30_000);

  // 12-13: a session detail held its transaction's connection while asking
  // the same pool for a second one; with every connection held that way no
  // one is ever let in, and only the stalled line ends it.
  test("transactions that each wait on a second connection are freed at 5 s, and the pool serves again", async () => {
    const pool = openPool(2);
    try {
      const started = performance.now();
      const seconds = await Promise.all(
        Array.from({ length: 2 }, async () => {
          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            await client.query("SELECT 1");
            return await failure(pool.query("SELECT 1"));
          } finally {
            await client.query("ROLLBACK");
            client.release();
          }
        }),
      );
      const waited = performance.now() - started;
      for (const refused of seconds) {
        expect(refused).toBeInstanceOf(ConnectionLineStalledError);
      }
      expect(waited).toBeGreaterThanOrEqual(LINE_STALL_MS - 150);
      expect(waited).toBeLessThan(LINE_STALL_MS + 2_000);
      expect((await pool.query("SELECT 1 AS ok")).rows).toEqual([{ ok: 1 }]);
      expect(pool.waitingCount).toBe(0);
    } finally {
      await pool.end();
    }
  }, 30_000);

  test("a caller cut off while in line leaves it, and the next in line gets the connection", async () => {
    const pool = openPool(1);
    try {
      const holder = await pool.connect();
      const deadline = new RequestDeadline(performance.now() + 60_000);
      const cut = failure(
        runWithDeadline(deadline, () => pool.query("SELECT 1")),
      );
      const next = pool.query("SELECT 2 AS two");
      expect(pool.waitingCount).toBe(2);
      deadline.expire();
      expect(await cut).toBeInstanceOf(RequestDeadlineExceededError);
      expect(pool.waitingCount).toBe(1);
      holder.release();
      expect((await next).rows).toEqual([{ two: 2 }]);
    } finally {
      await pool.end();
    }
  }, 30_000);
});
