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
import { executionQueueSamples } from "../schema.ts";
import { recordQueueSample } from "./queue-samples.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const ANY_SPEND: SessionBudget = {
  costUsd: Number.POSITIVE_INFINITY,
  tokens: null,
};

integration("the scheduler's queue samples on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "queue_samples_it" });
    pool = new Pool({ connectionString: database.url, max: 3 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("two passes sampling the same minute at once leave one row and no error", async () => {
    const { rows } = await pool.query<{ s: number }>(
      "SELECT extract(second FROM clock_timestamp())::float8 AS s",
    );
    const second = Number(rows[0]?.s ?? 0);
    if (second > 55) await Bun.sleep((60.5 - second) * 1000);

    await Promise.all([
      recordQueueSample(db, ANY_SPEND, 4),
      recordQueueSample(db, ANY_SPEND, 4),
    ]);
    await recordQueueSample(db, ANY_SPEND, 4);

    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(executionQueueSamples);
    expect(row?.count).toBe(1);
  });
});
