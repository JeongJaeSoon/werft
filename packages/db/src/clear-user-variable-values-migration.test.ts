import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_clear_user_variable_values"),
  )?.tag ?? "clear_user_variable_values";

let client: PGlite;
let before: string;
// No later one: the tables are dropped since.
let through: string;

const countOf = async (table: string) =>
  (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))
    .rows[0]?.n;

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspaces, agents and people these rows name are not under test.
  await client.exec("SET session_replication_role = replica");
  const workspaceId = randomUUID();
  const registered = randomUUID();
  await client.query(
    `INSERT INTO env_variables (id, workspace_id, name, kind, value, deleted_at, deleted_by)
     VALUES ($1, $3, 'PLAIN_ONE', 'plain', 'kept-until-now', NULL, NULL),
            ($2, $3, 'DELETED_ONE', 'plain', NULL, now(), $4),
            (gen_random_uuid(), $3, 'SECRET_ONE', 'secret', NULL, NULL, NULL)`,
    [registered, randomUUID(), workspaceId, randomUUID()],
  );
  await client.query(
    "INSERT INTO env_variable_grants (workspace_id, variable_id, agent_id) VALUES ($1, $2, $3)",
    [workspaceId, registered, randomUUID()],
  );
  await client.query(
    `INSERT INTO receipts (id, owner_id, operation, target_ref, status)
     VALUES ($1, $2, 'set_env_variable', '{}', 'succeeded')`,
    [randomUUID(), workspaceId],
  );
  await client.exec("SET session_replication_role = origin");
  expect(await countOf("env_variables")).toBe(3);
  expect(await countOf("env_variable_grants")).toBe(1);
  through = migrationsThrough(TAG);
  await migrate(drizzle(client), { migrationsFolder: through });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
  rmSync(through, { recursive: true, force: true });
});

test("every registered variable and grant leaves, and the receipts stay", async () => {
  expect(await countOf("env_variables")).toBe(0);
  expect(await countOf("env_variable_grants")).toBe(0);
  expect(await countOf("receipts")).toBe(1);
});
