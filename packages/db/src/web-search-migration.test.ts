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
    entry.tag.endsWith("_web_search"),
  )?.tag ?? "web_search";

let client: PGlite;
let before: string;
let through: string;
const [plain, chosen] = [randomUUID(), randomUUID()];
const agentId = randomUUID();

const workspace = (id: string, settings: object) =>
  client.query(
    "INSERT INTO workspaces (id, slug, name, settings) VALUES ($1, $2, 'ws', $3)",
    [id, `w-${id.slice(0, 8)}`, JSON.stringify(settings)],
  );

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  through = migrationsThrough(TAG);
  await migrate(drizzle(client), { migrationsFolder: before });
  await workspace(plain, { agent_access: "open" });
  // A key already there is never overwritten, so the migration may run again.
  await workspace(chosen, { web_search: false });
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, $3, 'a', 'agent')",
    [agentId, plain, randomUUID()],
  );
  await client.exec("SET session_replication_role = origin");
  await migrate(drizzle(client), { migrationsFolder: through });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
  rmSync(through, { recursive: true, force: true });
});

test("a workspace made before keeps web search on; a stored value and the other settings stay", async () => {
  const rows = await client.query<{ id: string; settings: unknown }>(
    "SELECT id, settings FROM workspaces",
  );
  const byId = new Map(rows.rows.map((row) => [row.id, row.settings]));
  expect(byId.get(plain)).toEqual({ agent_access: "open", web_search: true });
  expect(byId.get(chosen)).toEqual({ web_search: false });
});

test("an existing agent is not turned off", async () => {
  const rows = await client.query<{ web_search_off: boolean }>(
    "SELECT web_search_off FROM agents WHERE id = $1",
    [agentId],
  );
  expect(rows.rows).toEqual([{ web_search_off: false }]);
});
