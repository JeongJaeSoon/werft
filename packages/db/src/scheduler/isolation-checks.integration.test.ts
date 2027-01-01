import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import {
  createPostgresIsolationChecks,
  type NewIsolationCheck,
} from "./isolation-checks.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const PASSED: NewIsolationCheck = {
  kind: "docker",
  fingerprint: "settings",
  verdict: "passed",
  reasonCodes: [],
  details: {},
};

/** Two schedulers at once. PGlite has one connection, so this needs PostgreSQL. */
integration("storing an isolation check, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "isolation_checks_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const waiters = async () => {
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
    );
    return rows[0]?.n ?? 0;
  };

  test("a pass waits for a failure being stored at the same time, and is then dropped", async () => {
    const checks = createPostgresIsolationChecks(db);
    const began = await checks.now();
    let pass: Promise<boolean> | undefined;
    await db.transaction(async (tx) => {
      await createPostgresIsolationChecks(tx).record({
        ...PASSED,
        verdict: "failed",
        reasonCodes: ["network_reached"],
      });
      // Not committed yet: the other scheduler cannot see it, only wait for it.
      let ended = false;
      pass = checks.record(PASSED, began).finally(() => {
        ended = true;
      });
      const deadline = Date.now() + 10_000;
      while (!ended && (await waiters()) === 0) {
        if (Date.now() > deadline) throw new Error("the pass never waited");
        await Bun.sleep(10);
      }
    });
    expect(await pass).toBe(false);
    expect((await checks.last("docker"))?.verdict).toBe("failed");
  }, 30_000);
});
