import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "0638_mcp_connection_layers";

describe(MIGRATION, () => {
  let client: PGlite;
  let before: string;

  const insertOldForm = () =>
    client.query(
      `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind)
       VALUES ($1, $2, $3, 'https://mcp.example.invalid/v1/mcp', 'bearer')`,
      [randomUUID(), randomUUID(), `tracker-${randomUUID().slice(0, 8)}`],
    );
  const layers = async () =>
    (
      await client.query<{ connection_layers: string[] | null }>(
        "SELECT connection_layers FROM workspace_mcp_servers",
      )
    ).rows.map((row) => row.connection_layers);

  beforeAll(async () => {
    client = new PGlite();
    before = migrationsThrough(MIGRATION, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });
    // The workspace a server names is not what is under test.
    await client.exec("SET session_replication_role = replica");
    await insertOldForm();
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  });

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  test("a row from before, and one an older release writes after, name no layers", async () => {
    await insertOldForm();
    expect(await layers()).toEqual([null, null]);
  });

  test("every statement runs again on a database it already changed", async () => {
    const statements = readFileSync(
      join(MIGRATIONS_FOLDER, `${MIGRATION}.sql`),
      "utf8",
    ).split("--> statement-breakpoint");
    for (const statement of statements) await client.exec(statement);
    expect(await layers()).toEqual([null, null]);
  });
});
