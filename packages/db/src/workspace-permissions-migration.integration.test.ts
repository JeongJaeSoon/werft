import { test } from "bun:test";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema.ts";
import { checkPermissionMigration } from "./testing/permission-migration.ts";

test.skipIf(!testDatabaseUrl())(
  "PostgreSQL rolls back failed permission DDL, preserves memberships and restores a revision",
  async () => {
    const database = await createTempDatabase({
      migrate: false,
      prefix: "workspace_permissions",
    });
    const pool = new Pool({ connectionString: database.url, max: 2 });
    try {
      await checkPermissionMigration(drizzle(pool, { schema }));
    } finally {
      await pool.end();
      await database.drop();
    }
  },
  120000,
);
