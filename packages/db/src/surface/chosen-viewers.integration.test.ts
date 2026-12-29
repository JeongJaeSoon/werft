import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  CHOSEN_VIEWERS_EXPECTED,
  chosenViewersThroughTurns,
} from "../testing/chosen-viewers.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("who sees a channel's session, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "chosen_viewers" });
    pool = new Pool({ connectionString: database.url, max: 4 });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  test("[보안] the people or team chosen stay chosen as the channel turns private and public, and those in it alone see it while private", async () => {
    const db = drizzle(pool, { schema }) as unknown as Database;
    expect(await chosenViewersThroughTurns(db)).toEqual(
      CHOSEN_VIEWERS_EXPECTED as never,
    );
  }, 60_000);
});
