import type { Database } from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import { createLogger } from "@werft-ai/observability";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";

/** PostgreSQL where there is a server, as in CI; PGlite elsewhere. */
export const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];

/** A migrated database of its own for one test. */
export async function openDatabase(
  engine: string,
): Promise<{ db: Database; close: () => Promise<void> }> {
  if (engine === "PGlite") {
    const client = await migratedPGlite();
    return {
      db: drizzle(client, { schema }) as unknown as Database,
      close: () => client.close(),
    };
  }
  const database = await createTempDatabase({ prefix: "slack" });
  // Planning the outbox's statements for each call's values takes longer than
  // the rest of a test: a connection plans each once.
  const url = new URL(database.url);
  url.searchParams.set("options", "-c plan_cache_mode=force_generic_plan");
  const pool = createEnforcedPool(
    url.toString(),
    createLogger({ level: "error" }),
    "slack",
    JOB_POOL_TIMEOUTS,
    { max: 8, keepStatements: true },
  );
  return {
    db: drizzlePostgres(pool, { schema }),
    close: async () => {
      await pool.end();
      await database.drop();
    },
  };
}
