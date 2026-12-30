import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "../schema.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// provider_usage_totals is kept by triggers, one slot per connection. PGlite
// has one connection, so only here do two of them meet.
integration("provider usage totals under concurrent writers", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "provider_usage_totals_it" });
    // More connections than slots, so some share one.
    pool = new Pool({ connectionString: database.url, max: 24 });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function newAttempt() {
    const sessionId = randomUUID();
    const attemptId = `att-${sessionId}`;
    await pool.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch)
       VALUES ($1, 'owner', 'https://example.invalid/r.git', 'main')`,
      [sessionId],
    );
    await pool.query(
      `INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state)
       VALUES ($1, $2, 'local_docker', 1, 'running', 'running')`,
      [`exec-${sessionId}`, sessionId],
    );
    await pool.query(
      `INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at)
       VALUES ($1, $2, $3, 0, 0, 0, 'running', now() + interval '1 hour')`,
      [attemptId, sessionId, `exec-${sessionId}`],
    );
    return { sessionId, attemptId };
  }

  const report = (
    on: Pool | PoolClient,
    at: { sessionId: string; attemptId: string },
    model: string,
  ) =>
    on.query(
      `INSERT INTO provider_usage (exchange_id, session_id, attempt_id, model, input_tokens, output_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, cache_read_input_tokens, estimated, cost_usd, priced_by, recorded_at)
       VALUES ($1, $2, $3, $4, 10, 20, 0, 0, 5, false, 0.001, 'table', clock_timestamp())`,
      [randomUUID(), at.sessionId, at.attemptId, model],
    );

  const summed = async (table: string, calls: string, firstAt: string) =>
    (
      await pool.query(
        `SELECT model, ${calls}::int AS calls, sum(input_tokens)::int AS input,
                sum(cost_usd)::text AS cost, min(${firstAt}) AS first_at
         FROM ${table} GROUP BY model ORDER BY model`,
      )
    ).rows.map((row) => ({ ...row, cost: Number(row.cost) }));

  const expectCounted = async () =>
    expect(
      await summed("provider_usage_totals", "sum(calls)", "first_at"),
    ).toEqual(await summed("provider_usage", "count(*)", "recorded_at"));

  test("reports and deletions of two models at once leave the totals the sum of the calls kept", async () => {
    const sessions = await Promise.all(
      Array.from({ length: 24 }, () => newAttempt()),
    );
    await Promise.all(
      sessions.map(async (at, i) => {
        for (let n = 0; n < 20; n += 1) {
          await report(pool, at, `m-${n % 2}`);
          if (i < 4 && n % 5 === 4) {
            await pool.query(
              "DELETE FROM provider_usage WHERE session_id = $1",
              [at.sessionId],
            );
          }
        }
      }),
    );
    await expectCounted();
  }, 30_000);

  test("a deletion counts again only after the reports under way, one in a slot with no row yet too", async () => {
    const at = await newAttempt();
    await report(pool, at, "m-under-way");
    const db = drizzle(pool, { schema });
    const reporting = await pool.connect();
    let settled = false;
    let deleting: Promise<unknown> = Promise.resolve();
    try {
      await reporting.query("BEGIN");
      const pid = await backendPid(drizzle(reporting, { schema }));
      // Off the slot this connection adds to: its row there is a new one.
      await pool.query(
        `UPDATE provider_usage_totals SET slot = ($1::int + 1) % 16
         WHERE model = 'm-under-way'`,
        [pid],
      );
      const other = await newAttempt();
      await report(reporting, other, "m-under-way");
      deleting = pool
        .query("DELETE FROM provider_usage WHERE session_id = $1", [
          at.sessionId,
        ])
        .finally(() => {
          settled = true;
        });
      expect(await waitsOn(db, pid, () => settled)).toBe(true);
      await reporting.query("COMMIT");
    } finally {
      reporting.release();
    }
    await deleting;
    await expectCounted();
  });
});
