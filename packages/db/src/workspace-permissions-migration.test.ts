import { test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./schema.ts";
import { checkPermissionMigration } from "./testing/permission-migration.ts";

test("workspace permissions roll back failed DDL and restore the original grants before replay", async () => {
  const client = new PGlite();
  try {
    await checkPermissionMigration(drizzle(client, { schema }));
  } finally {
    await client.close();
  }
}, 120000);
