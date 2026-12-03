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
    entry.tag.endsWith("_workspace_mcp_default_on"),
  )?.tag ?? "workspace_mcp_default_on";

let client: PGlite;
let before: string;
let through: string;
const workspaceId = randomUUID();
const [first, second] = [randomUUID(), randomUUID()];
const [tracker, wiki, gone] = [randomUUID(), randomUUID(), randomUUID()];

const agent = (id: string) =>
  client.query(
    "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, $3, $4, 'agent')",
    [id, workspaceId, randomUUID(), `a-${id.slice(0, 8)}`],
  );
const server = (id: string, name: string, deleted = false) =>
  client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, deleted_at, deleted_by) VALUES ($1, $2, $3, $4, 'bearer', $5, $6)",
    [
      id,
      workspaceId,
      name,
      `https://${name}.example.com/mcp`,
      deleted ? new Date() : null,
      deleted ? randomUUID() : null,
    ],
  );
const on = (agentId: string, serverId: string) =>
  client.query(
    "INSERT INTO agent_workspace_mcp_servers (agent_id, workspace_id, server_id) VALUES ($1, $2, $3)",
    [agentId, workspaceId, serverId],
  );
const saved = (
  agentId: string,
  was: string[],
  now: string[],
  operation = "set_agent_workspace_mcp",
) =>
  client.query(
    "INSERT INTO receipts (id, owner_id, operation, target_ref, status, result) VALUES ($1, $2, $3, $4, 'succeeded', $5)",
    [
      randomUUID(),
      workspaceId,
      operation,
      JSON.stringify({ kind: "agent", id: agentId }),
      JSON.stringify({
        agent_id: agentId,
        before: was.map((id) => ({ id, name: id.slice(0, 8) })),
        after: now.map((id) => ({ id, name: id.slice(0, 8) })),
      }),
    ],
  );

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  // Through this migration only: a later one moves the off pairs out.
  through = migrationsThrough(TAG);
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows the pairs name are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await agent(first);
  await agent(second);
  await server(tracker, "tracker");
  await server(wiki, "wiki");
  await server(gone, "gone", true);
  // first: turned both on, then wiki off; tracker is on now.
  await saved(first, [], [tracker, wiki]);
  await saved(first, [tracker, wiki], [tracker]);
  await on(first, tracker);
  // second: turned tracker off, then on again; the server gone since was
  // turned off; another operation's before and after are not a choice.
  await saved(second, [tracker], []);
  await saved(second, [], [tracker]);
  await on(second, tracker);
  await saved(second, [gone], []);
  await saved(second, [wiki], [], "something_else");
  await client.exec("SET session_replication_role = origin");
  await migrate(drizzle(client), { migrationsFolder: through });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
  rmSync(through, { recursive: true, force: true });
});

test("a pair an agent admin turned off stays off; every other pair is on, rows kept as they were", async () => {
  const rows = await client.query<{
    agent_id: string;
    server_id: string;
    enabled: boolean;
  }>(
    "SELECT agent_id, server_id, enabled FROM agent_workspace_mcp_servers ORDER BY agent_id, server_id",
  );
  const pairs = rows.rows
    .map(
      (row) =>
        `${row.agent_id === first ? "first" : "second"} ${row.server_id === tracker ? "tracker" : row.server_id === wiki ? "wiki" : "gone"} ${row.enabled}`,
    )
    .sort();
  expect(pairs).toEqual([
    "first tracker true",
    "first wiki false",
    "second tracker true",
  ]);
});
