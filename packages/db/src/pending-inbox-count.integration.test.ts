import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresPendingRequests } from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("the inbox's count on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "inbox_count_it" });
    pool = new Pool({ connectionString: database.url, max: 2 });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("reads each half of the open requests through its own index, not every request ever asked", async () => {
    const captured: { query: string; params: unknown[] }[] = [];
    const traced = drizzle(pool, {
      schema,
      logger: { logQuery: (query, params) => captured.push({ query, params }) },
    }) as unknown as Database;
    await createPostgresPendingRequests(traced).openPlacesAcross?.(
      randomUUID(),
    );
    // The held half alone asks for a resolved request.
    const half = (held: boolean) => {
      const found = captured.filter(
        ({ query }) =>
          query.includes(`"pending_requests"."resolved_at" is not null`) ===
          held,
      );
      expect(found).toHaveLength(1);
      return found[0] as { query: string; params: unknown[] };
    };
    const explain = async (statement: { query: string; params: unknown[] }) => {
      const client = await pool.connect();
      try {
        // Tables this small would be read whole; ask which index it would use.
        await client.query("SET enable_seqscan = off");
        const { rows } = await client.query<{ "QUERY PLAN": string }>(
          `EXPLAIN (COSTS OFF) ${statement.query}`,
          statement.params,
        );
        return rows.map((row) => row["QUERY PLAN"]).join("\n");
      } finally {
        client.release(true);
      }
    };
    const unresolved = await explain(half(false));
    const held = await explain(half(true));
    // Kept in the job's log, so the plans can be read from a run.
    console.log(`inbox count, unresolved half:\n${unresolved}`);
    console.log(`inbox count, held half:\n${held}`);
    expect(unresolved).toContain(
      "Index Scan using pending_requests_unresolved_session_idx on pending_requests",
    );
    // The sessions paused on an answer now, then their requests by session.
    expect(held).toContain(
      "Index Scan using sessions_owner_awaiting_input_idx on sessions",
    );
    for (const plan of [unresolved, held]) {
      expect(plan).not.toContain("Seq Scan on pending_requests");
    }
  });
});
