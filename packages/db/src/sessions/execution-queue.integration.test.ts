import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SessionBudget } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { turns } from "../schema.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { executionQueueFlow } from "./execution-queue.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

integration("the execution queue on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "queue_flow_it" });
    pool = new Pool({ connectionString: database.url, max: 2 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("reads both figures through the partial indexes, not a walk of every turn", async () => {
    const { sessionId } = await newPartitionedSession(db, "queue-flow");
    const ago = (seconds: number) =>
      sql`now() - make_interval(secs => ${seconds})`;
    await db.insert(turns).values([
      {
        sessionId,
        sequence: 2,
        message: "ended",
        status: "completed",
        createdAt: ago(130),
        queueSince: ago(125),
        startedAt: ago(120),
        endedAt: ago(60),
      },
      {
        sessionId,
        sequence: 3,
        message: "running",
        status: "running",
        createdAt: ago(40),
        startedAt: ago(30),
      },
    ]);
    const flow = await executionQueueFlow(db, 3600, ANY_SPEND);
    expect(flow.endedTurns).toBe(1);
    // Waits of 5 s and 10 s: 5000 + 0.95 * 5000.
    expect(flow.claimWaitP95Ms).toBe(9750);

    const captured: { query: string; params: unknown[] }[] = [];
    const traced = drizzle(pool, {
      schema,
      logger: { logQuery: (query, params) => captured.push({ query, params }) },
    });
    await executionQueueFlow(traced, 3600, ANY_SPEND);
    const [statement] = captured;
    if (statement === undefined) throw new Error("no statement was sent");
    const client = await pool.connect();
    try {
      // Tables this small would be read whole; ask which index it would use.
      await client.query("SET enable_seqscan = off");
      const { rows } = await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN (COSTS OFF) ${statement.query}`,
        statement.params,
      );
      const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
      expect(plan).not.toContain("Seq Scan on turns");
      expect(plan).toContain("turns_ended_at_idx");
      expect(plan).toContain("turns_unsettled_status_idx");
    } finally {
      client.release(true);
    }
  });
});
