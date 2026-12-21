import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { installationConfig, providerConnections } from "../schema.ts";
import {
  MODEL_RATES_CARRIED_KEY,
  markSnapshotCarry,
} from "./settings-document.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

/** Long enough for a statement that does not wait to have finished. */
const SETTLE_MS = 400;

// Two connections: the unit tests run on one, which cannot show the wait.
integration("migrate's mark after the schema migration", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "model_rates_carry_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
  });

  afterAll(async () => {
    await pool.end();
    await database.drop();
  });

  test("it waits on the settings lock, then judges again: a connection added meanwhile is not marked over", async () => {
    const db = drizzle(pool, { schema });
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(
        "SELECT pg_advisory_xact_lock(hashtext('catalog-repositories'))",
      );
      const late = markSnapshotCarry(db as unknown as Database);
      const outcome = await Promise.race([
        late.then(() => "done" as const),
        Bun.sleep(SETTLE_MS).then(() => "waited" as const),
      ]);
      expect(outcome).toBe("waited");
      // A console write, as it lands while the mark waits.
      await holder.query(
        "INSERT INTO provider_connections (id, definition, credential_source, origin, models) VALUES ($1, $2, 'stored', 'console', $3)",
        [
          "relay",
          JSON.stringify({
            kind: "litellm",
            endpoint: "http://litellm:4000",
            auth: { kind: "api_key", stored: "connection:relay" },
          }),
          JSON.stringify(["acme/flat-1"]),
        ],
      );
      await holder.query("COMMIT");
      expect(await late).toBe("skipped");
    } finally {
      holder.release();
    }
    expect(
      await db
        .select()
        .from(installationConfig)
        .where(eq(installationConfig.key, MODEL_RATES_CARRIED_KEY)),
    ).toEqual([]);
    expect(await db.select().from(providerConnections)).toHaveLength(1);
  });
});
