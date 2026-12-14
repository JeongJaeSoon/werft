import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Principal } from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/pglite";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
  workspaceMcpTurnedOff,
} from "./extensions/mcp/agent-workspace-mcp.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";
import { makeFixtureRelease } from "./testing/spec-pins.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_workspace_mcp_off_apart"),
  )?.tag ?? "workspace_mcp_off_apart";

let client: PGlite;
let db: Database;
let before: string;
const workspaceId = randomUUID();
const admin = randomUUID();
const [s1, s2, gone] = [randomUUID(), randomUUID(), randomUUID()];
// a02: an agent admin turned s1 off and it had no row. a12: s2 was on
// before default-on, s1 turned off. a10: never touched.
const release: Record<"a02" | "a10" | "a12", string> = {
  a02: "",
  a10: "",
  a12: "",
};
const agent: Record<"a02" | "a10" | "a12", string> = {
  a02: "",
  a10: "",
  a12: "",
};
let onRowsBefore: unknown[];

const rowsOf = async (table: string, order: string) =>
  (await client.query(`SELECT * FROM ${table} ORDER BY ${order}`)).rows;

// A control-host from before default-on, as it read the table: a row is a
// server the agent has on (captureWorkspaceMcpStart and the egress check of
// the release before it, written out).
async function olderStart(releaseId: string): Promise<string[]> {
  const rows = await client.query<{ name: string }>(
    `SELECT s.name FROM agent_releases r
     JOIN agent_workspace_mcp_servers w ON w.agent_id = r.agent_id
     JOIN workspace_mcp_servers s ON s.workspace_id = w.workspace_id AND s.id = w.server_id
     WHERE r.id = $1 AND s.deleted_at IS NULL ORDER BY s.name`,
    [releaseId],
  );
  return rows.rows.map((row) => row.name);
}
async function olderEgressOn(
  agentId: string,
  serverId: string,
): Promise<boolean> {
  const rows = await client.query<{ on_row: string | null }>(
    `SELECT w.server_id AS on_row FROM workspace_mcp_servers s
     LEFT JOIN agent_workspace_mcp_servers w
       ON w.server_id = s.id AND w.workspace_id = $1 AND w.agent_id = $2
     WHERE s.workspace_id = $1 AND s.id = $3 AND s.deleted_at IS NULL LIMIT 1`,
    [workspaceId, agentId, serverId],
  );
  return rows.rows[0]?.on_row !== null && rows.rows[0] !== undefined;
}
// Its save: the agent's rows become the servers named, nothing else.
async function olderSave(agentId: string, serverIds: string[]) {
  await client.query(
    "DELETE FROM agent_workspace_mcp_servers WHERE agent_id = $1 AND NOT (server_id = ANY($2::uuid[]))",
    [agentId, serverIds],
  );
  for (const serverId of serverIds) {
    await client.query(
      "INSERT INTO agent_workspace_mcp_servers (agent_id, workspace_id, server_id, added_by_user_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
      [agentId, workspaceId, serverId, admin],
    );
  }
}

const start = async (releaseId: string) =>
  (await captureWorkspaceMcpStart(db, releaseId))?.servers.map(
    (server) => server.name,
  ) ?? [];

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
const row = (agentId: string, serverId: string, enabled: boolean) =>
  client.query(
    "INSERT INTO agent_workspace_mcp_servers (agent_id, workspace_id, server_id, added_by_user_id, added_at, enabled) VALUES ($1, $2, $3, $4, '2026-12-01T00:00:00Z', $5)",
    [agentId, workspaceId, serverId, admin, enabled],
  );

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client) as unknown as Database;
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The fixture inserts a release as today's schema has it, with a column a
  // later migration adds; that migration adds it only if missing.
  await client.query(
    "ALTER TABLE agent_releases ADD COLUMN instructions_length integer",
  );
  for (const name of ["a02", "a10", "a12"] as const) {
    release[name] = await makeFixtureRelease(db, { workspaceId });
    const found = await client.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [release[name]],
    );
    agent[name] = found.rows[0]?.agent_id ?? "";
  }
  await server(s1, "s1");
  await server(s2, "s2");
  await server(gone, "gone", true);
  // What the default-on migration left: off pairs as enabled = false rows.
  await row(agent.a02, s1, false);
  await row(agent.a12, s1, false);
  await row(agent.a12, s2, true);
  await row(agent.a12, gone, true);
  onRowsBefore = (
    await rowsOf("agent_workspace_mcp_servers", "agent_id, server_id")
  ).filter((r) => (r as { enabled: boolean }).enabled);
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

const nameOf = (id: string) =>
  id === s1 ? "s1" : id === s2 ? "s2" : id === gone ? "gone" : id;
const agentName = (id: string) =>
  Object.entries(agent).find(([, value]) => value === id)?.[0] ?? id;

test("the migration moves every off pair out and keeps the on rows as they were", async () => {
  const off = await client.query<{
    agent_id: string;
    server_id: string;
    workspace_id: string;
    turned_off_by_user_id: string;
    turned_off_at: Date;
  }>("SELECT * FROM agent_workspace_mcp_servers_off");
  expect(
    off.rows
      .map(
        (r) =>
          `${agentName(r.agent_id)} ${nameOf(r.server_id)} ${r.workspace_id === workspaceId} ${r.turned_off_by_user_id === admin} ${r.turned_off_at.toISOString()}`,
      )
      .sort(),
  ).toEqual([
    "a02 s1 true true 2026-12-01T00:00:00.000Z",
    "a12 s1 true true 2026-12-01T00:00:00.000Z",
  ]);
  expect(
    await rowsOf("agent_workspace_mcp_servers", "agent_id, server_id"),
  ).toEqual(onRowsBefore);
  expect(
    (await rowsOf("agent_workspace_mcp_servers", "agent_id, server_id"))
      .map((r) => {
        const on = r as { agent_id: string; server_id: string };
        return `${agentName(on.agent_id)} ${nameOf(on.server_id)}`;
      })
      .sort(),
  ).toEqual(["a12 gone", "a12 s2"]);
});

test("running the migration again changes nothing", async () => {
  const sql = readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), "utf8");
  const offBefore = await rowsOf(
    "agent_workspace_mcp_servers_off",
    "agent_id, server_id",
  );
  const onBefore = await rowsOf(
    "agent_workspace_mcp_servers",
    "agent_id, server_id",
  );
  for (const statement of sql.split("--> statement-breakpoint")) {
    await client.exec(statement);
  }
  expect(
    await rowsOf("agent_workspace_mcp_servers_off", "agent_id, server_id"),
  ).toEqual(offBefore);
  expect(
    await rowsOf("agent_workspace_mcp_servers", "agent_id, server_id"),
  ).toEqual(onBefore);
  expect(offBefore).toHaveLength(2);
});

test("a control-host from before default-on reads every off pair as off", async () => {
  expect(await olderStart(release.a02)).toEqual([]);
  expect(await olderStart(release.a10)).toEqual([]);
  expect(await olderStart(release.a12)).toEqual(["s2"]);
  expect(await olderEgressOn(agent.a02, s1)).toBe(false);
  expect(await olderEgressOn(agent.a12, s1)).toBe(false);
  expect(await olderEgressOn(agent.a12, s2)).toBe(true);
});

test("this control-host keeps the off pairs off and every other server on", async () => {
  expect(await start(release.a02)).toEqual(["s2"]);
  expect(await start(release.a10)).toEqual(["s1", "s2"]);
  expect(await start(release.a12)).toEqual(["s2"]);
  expect(
    await workspaceMcpTurnedOff(db, { agentId: agent.a02, serverId: s1 }),
  ).toBe(true);
  expect(
    await workspaceMcpTurnedOff(db, { agentId: agent.a02, serverId: s2 }),
  ).toBe(false);
});

test("a save by a control-host from before default-on leaves an off pair off", async () => {
  // Its console showed s1 off for a02 (no row); saving s2 on, or turning
  // s1 on too, deletes no off pair.
  await olderSave(agent.a02, [s2]);
  expect(await start(release.a02)).toEqual(["s2"]);
  await olderSave(agent.a02, [s1, s2]);
  expect(await start(release.a02)).toEqual(["s2"]);
  // Saving none deletes a12's on rows; s1 stays off, s2 is on by default.
  await olderSave(agent.a12, []);
  expect(await start(release.a12)).toEqual(["s2"]);
  expect(
    await workspaceMcpTurnedOff(db, { agentId: agent.a12, serverId: s1 }),
  ).toBe(true);
});

test("a save here keeps off pairs apart and leaves rows only for the servers left on", async () => {
  const store = createPostgresAgentWorkspaceMcpStore(db);
  const save = (serverIds: string[]) =>
    store.put({
      workspaceId,
      agentId: agent.a10,
      serverIds,
      userId: admin,
      principal: { ownerId: workspaceId } as Principal,
      managerRoles: ["admin"],
    });
  const pairs = async () => ({
    on: (
      await client.query<{ server_id: string; enabled: boolean }>(
        "SELECT server_id, enabled FROM agent_workspace_mcp_servers WHERE agent_id = $1",
        [agent.a10],
      )
    ).rows
      .map((r) => `${nameOf(r.server_id)} ${r.enabled}`)
      .sort(),
    off: (
      await client.query<{ server_id: string }>(
        "SELECT server_id FROM agent_workspace_mcp_servers_off WHERE agent_id = $1",
        [agent.a10],
      )
    ).rows
      .map((r) => nameOf(r.server_id))
      .sort(),
  });

  expect(await save([s2])).toMatchObject({ outcome: "saved" });
  expect(await pairs()).toEqual({ on: ["s2 true"], off: ["s1"] });
  expect(await start(release.a10)).toEqual(["s2"]);
  expect(await olderStart(release.a10)).toEqual(["s2"]);

  expect(await save([s1])).toMatchObject({ outcome: "saved" });
  expect(await pairs()).toEqual({ on: ["s1 true"], off: ["s2"] });
  expect(await start(release.a10)).toEqual(["s1"]);
  expect(await olderStart(release.a10)).toEqual(["s1"]);

  expect(await save([])).toMatchObject({ outcome: "saved" });
  expect(await pairs()).toEqual({ on: [], off: ["s1", "s2"] });
  expect(await start(release.a10)).toEqual([]);
  expect(await olderStart(release.a10)).toEqual([]);
  expect(
    (await store.list(workspaceId, agent.a10))?.map((r) => `${r.name} ${r.on}`),
  ).toEqual(["s1 false", "s2 false"]);
});
