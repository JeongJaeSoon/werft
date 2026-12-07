import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  PROVIDER_LINE_HEAD_QUIET_MS,
  PROVIDER_LINE_SEND_INTERVAL_MS,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { providerCallLine, providerThrottles } from "../schema.ts";
import { backendPid } from "../testing/lock-wait.ts";
import { askProviderLine, lockProviderLine } from "./provider-line.ts";
import { keepProviderThrottle } from "./provider-throttles.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const connectionId = "anthropic-main";
const model = "claude-sonnet-5-5";

// The send interval is kept by the line's lock and one row. Two authorizers
// are two pools here, so their asks run on connections of their own.
integration("the provider's line: its send interval on PostgreSQL", () => {
  let database: TempDatabase;
  let pools: Pool[];
  let gates: Database[];

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "provider_line_it" });
    // A wait it should not have fails here, not past the test.
    pools = [0, 1].map(
      () =>
        new Pool({
          connectionString: database.url,
          max: 3,
          options: "-c lock_timeout=5000",
        }),
    );
    gates = pools.map(
      (pool) => drizzle(pool, { schema }) as unknown as Database,
    );
  }, 60_000);

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()));
    await database.drop();
  }, 60_000);

  const ask = (gate: Database, key: string) =>
    askProviderLine(gate, {
      connectionId,
      model,
      key,
      grade: "first",
      exchangeId: crypto.randomUUID(),
    });

  /** Resolves once `count` backends wait on a lock `blocker` holds. */
  async function waiting(blocker: number, count: number): Promise<void> {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const { rows } = await (pools[1] as Pool).query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE $1::int = ANY(pg_blocking_pids(pid))`,
        [blocker],
      );
      if (rows[0]?.waiting === count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`${count} asks never waited on the line's lock`);
  }

  test("two authorizers asked in one moment for the two calls next in line let one out; the other, read before its turn came, is told what is left of the send interval and goes when it asks again", async () => {
    const [first, other] = gates as [Database, Database];
    const earlier = (
      column:
        | typeof providerThrottles.lastOutAt
        | typeof providerThrottles.probeOutAt,
    ) =>
      sql`${column} - ${PROVIDER_LINE_HEAD_QUIET_MS + 1_000}::int * interval '1 millisecond'`;

    // A line of three whose head went and is through.
    await keepProviderThrottle(first, {
      connectionId,
      model,
      retryAfterSeconds: 30,
    });
    for (const [at, key] of ["turn-a", "turn-b", "turn-c"].entries()) {
      expect((await ask(first, key)).go).toBe(false);
      await first
        .update(providerCallLine)
        .set({
          waitingSince: sql`clock_timestamp() - make_interval(secs => ${60 - at}::int)`,
        })
        .where(eq(providerCallLine.lineKey, key));
    }
    await first.update(providerThrottles).set({
      throttledUntil: sql`clock_timestamp() - interval '1 second'`,
    });
    expect(await ask(first, "turn-a")).toEqual({ go: true });
    await first.update(providerThrottles).set({
      probeOutAt: earlier(providerThrottles.probeOutAt),
      lastOutAt: earlier(providerThrottles.lastOutAt),
    });

    // Both asks are sent while the line's lock is held elsewhere: each has
    // read whatever it reads before the lock by the time it waits on it.
    const holder = await (pools[0] as Pool).connect();
    let answers: Awaited<ReturnType<typeof ask>>[];
    try {
      await holder.query("BEGIN");
      const held = drizzle(holder, { schema }) as unknown as Database;
      await lockProviderLine(held, { connectionId, model });
      const pid = await backendPid(held);
      const second = ask(first, "turn-b");
      await waiting(pid, 1);
      const third = ask(other, "turn-c");
      await waiting(pid, 2);
      await holder.query("COMMIT");
      answers = await Promise.all([second, third]);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }

    expect(answers[0]).toEqual({ go: true });
    const told = answers[1];
    expect(told).toMatchObject({ go: false, grade: "first" });
    const left =
      told !== undefined && "askAgainMs" in told ? told.askAgainMs : 0;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(PROVIDER_LINE_SEND_INTERVAL_MS);

    // As the proxy holding it does: asks again when told, until it goes.
    for (let wait = left; ; ) {
      await Bun.sleep(wait);
      const again = await ask(other, "turn-c");
      if (again.go) break;
      wait = "askAgainMs" in again ? again.askAgainMs : 0;
    }
    const { rows } = await (pools[0] as Pool).query<{ gap: number }>(
      `SELECT (extract(epoch FROM c.passed_at - b.passed_at) * 1000)::float8 AS gap
       FROM provider_call_line b, provider_call_line c
       WHERE b.line_key = 'turn-b' AND c.line_key = 'turn-c'`,
    );
    expect(rows[0]?.gap).toBeGreaterThanOrEqual(PROVIDER_LINE_SEND_INTERVAL_MS);
  }, 30_000);
});
