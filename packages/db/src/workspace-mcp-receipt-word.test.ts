import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type ListChange, type Principal, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
  workspaceMcpTurnedOff,
} from "./extensions/mcp/agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "./extensions/mcp/workspace-mcp.ts";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkspaceMcpEgressStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import { makeFixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

/**
 * Which of the workspace's MCP servers an agent has on: the servers left off
 * are kept apart, and a trigger reads what a console from before that says in
 * its receipt.
 */

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const admin = randomUUID();
const [s1, s2] = [randomUUID(), randomUUID()];
/** A new one for each test, that nobody chose servers for. */
let release: string;
let agent: string;

const principal = { ownerId: workspaceId } as Principal;
const nameOf = (id: string) => (id === s1 ? "s1" : id === s2 ? "s2" : id);

async function server(id: string, name: string) {
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tool_default) VALUES ($1, $2, $3, $4, 'none', $5, 'allow_all')",
    [
      id,
      workspaceId,
      name,
      `https://${name}.example.com/mcp`,
      JSON.stringify([{ name: "read", description: null }]),
    ],
  );
  await client.query(
    "INSERT INTO workspace_mcp_connections (server_id, subject) VALUES ($1, 'workspace')",
    [id],
  );
}

const onRow = (serverId: string) =>
  client.query(
    "INSERT INTO agent_workspace_mcp_servers (agent_id, workspace_id, server_id, added_by_user_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
    [agent, workspaceId, serverId, admin],
  );

async function writeReceipt(
  before: string[],
  after: string[],
  status = "succeeded",
) {
  const listed = (ids: string[]) =>
    JSON.stringify(ids.map((id) => ({ id, name: nameOf(id) })));
  await client.query(
    `INSERT INTO receipts (id, owner_id, operation, target_ref, status, result)
     VALUES ($1, $2, 'set_agent_workspace_mcp', $3, $7,
       jsonb_build_object('agent_id', $4::text, 'before', $5::jsonb, 'after', $6::jsonb))`,
    [
      randomUUID(),
      workspaceId,
      JSON.stringify({
        resource: { kind: "agent", id: agent },
        workspace_id: workspaceId,
      }),
      agent,
      listed(before),
      listed(after),
      status,
    ],
  );
}

// A save by a control-host from before default-on, as v0.6.6 makes it: its
// rows are the servers it reads as on, a save makes them the servers named,
// and its receipt names both lists.
async function olderSave(serverIds: string[]) {
  const found = await client.query<{ server_id: string }>(
    "SELECT server_id FROM agent_workspace_mcp_servers WHERE agent_id = $1 ORDER BY server_id",
    [agent],
  );
  await client.query(
    "DELETE FROM agent_workspace_mcp_servers WHERE agent_id = $1 AND NOT (server_id = ANY($2::uuid[]))",
    [agent, serverIds],
  );
  for (const serverId of serverIds) await onRow(serverId);
  await writeReceipt(
    found.rows.map((row) => row.server_id),
    serverIds,
  );
}

// A save by this release, the way the Access tab makes it.
const store = () => createPostgresAgentWorkspaceMcpStore(db);
const saveHere = (serverIds: string[]) =>
  store().put({
    workspaceId,
    agentId: agent,
    change: {
      add: serverIds,
      remove: [s1, s2].filter((id) => !serverIds.includes(id)),
    },
    userId: admin,
    principal,
  });

const start = async () =>
  (await captureWorkspaceMcpStart(db, release))?.servers.map(
    (started) => started.name,
  ) ?? [];

const pairs = async () => {
  const names = async (table: string) =>
    (
      await client.query<{ server_id: string }>(
        `SELECT server_id FROM ${table} WHERE agent_id = $1`,
        [agent],
      )
    ).rows
      .map((row) => nameOf(row.server_id))
      .sort();
  return {
    on: await names("agent_workspace_mcp_servers"),
    off: await names("agent_workspace_mcp_servers_off"),
  };
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'owner')",
    [admin, `${admin}@example.invalid`],
  );
  await makeFixtureRelease(db, { workspaceId });
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, admin],
  );
  await server(s1, "s1");
  await server(s2, "s2");
});

beforeEach(async () => {
  release = await makeFixtureRelease(db, { workspaceId });
  const { rows } = await client.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [release],
  );
  agent = rows[0]?.agent_id ?? "";
});

afterAll(() => client.close());

test("a save keeps the servers left off apart and leaves rows only for the ones left on", async () => {
  expect(await start()).toEqual(["s1", "s2"]);
  expect(await saveHere([s2])).toMatchObject({ outcome: "saved" });
  expect(await pairs()).toEqual({ on: ["s2"], off: ["s1"] });
  expect(await start()).toEqual(["s2"]);
  const off = (serverId: string) =>
    workspaceMcpTurnedOff(db, { agentId: agent, serverId });
  expect([await off(s1), await off(s2)]).toEqual([true, false]);

  expect(await saveHere([s1])).toMatchObject({ outcome: "saved" });
  expect(await pairs()).toEqual({ on: ["s1"], off: ["s2"] });
  expect(await start()).toEqual(["s1"]);

  expect(await saveHere([])).toMatchObject({ outcome: "saved" });
  expect(await pairs()).toEqual({ on: [], off: ["s1", "s2"] });
  expect(await start()).toEqual([]);
  expect(
    (await store().list(workspaceId, agent))?.map((r) => `${r.name} ${r.on}`),
  ).toEqual(["s1 false", "s2 false"]);
});

test("a save from an earlier console takes effect at once", async () => {
  // A session started while every server was on for the agent.
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal: { ownerId: workspaceId },
    idempotencyKey: randomUUID(),
    payloadHash: "h",
    model: TEST_MODEL,
    repository: "none",
    agentReleaseId: release,
    message: "go",
    limits: { storageLimitBytes: 1e15 },
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const sessionId = accepted.response.session_id;
  await client.query("UPDATE sessions SET workspace_id = $1 WHERE id = $2", [
    workspaceId,
    sessionId,
  ]);
  const reaches = async (serverName: string) =>
    (
      await createPostgresWorkspaceMcpEgressStore(db).sessionState({
        sessionId,
        attemptId: "att_x",
        server: serverName,
      })
    )?.available;

  await olderSave([s2]);
  // s1 had no row there, so the earlier console showed it off: no word.
  expect(await pairs()).toEqual({ on: ["s2"], off: [] });
  await olderSave([]);
  expect(await pairs()).toEqual({ on: [], off: ["s2"] });
  expect(await start()).toEqual(["s1"]);
  expect(await reaches("s2")).toBe(false);
  await olderSave([s1, s2]);
  expect(await pairs()).toEqual({ on: ["s1", "s2"], off: [] });
  expect(await start()).toEqual(["s1", "s2"]);
  expect(await reaches("s2")).toBe(true);
});

test("a save here of the servers already on mends a pair left in both tables", async () => {
  await saveHere([s2]);
  // No receipt: nothing but a row written beside the off pair.
  await onRow(s1);
  expect(await pairs()).toEqual({ on: ["s1", "s2"], off: ["s1"] });
  expect(await saveHere([s2])).toMatchObject({ outcome: "saved" });
  expect(await pairs()).toEqual({ on: ["s2"], off: ["s1"] });
  // Saved again unchanged, it writes nothing.
  expect(await saveHere([s2])).toEqual({ outcome: "saved", receiptId: null });
});

test("saves from this release and from an earlier console in turn leave the pair as the newest receipt says", async () => {
  for (let turn = 0; turn < 2; turn++) {
    await saveHere([s2]);
    expect(await pairs()).toEqual({ on: ["s2"], off: ["s1"] });
    await olderSave([s1, s2]);
    expect(await pairs()).toEqual({ on: ["s1", "s2"], off: [] });
  }
  expect(await start()).toEqual(["s1", "s2"]);
  await olderSave([s2]);
  expect(await pairs()).toEqual({ on: ["s2"], off: ["s1"] });
  expect(await start()).toEqual(["s2"]);
});

test("two people's switches both stay", async () => {
  const save = (change: ListChange, seenServerIds?: string[]) =>
    store().put({
      workspaceId,
      agentId: agent,
      change,
      seenServerIds,
      userId: admin,
      principal,
    });
  await save({ add: [], remove: [s1] });
  await save({ add: [], remove: [s2] });
  expect(await start()).toEqual([]);
  await save({ add: [s1], remove: [] });
  expect(await start()).toEqual(["s1"]);

  // A whole list is taken only when it is the one saved already.
  const changed = { outcome: "list_changed" as const };
  expect(await save({ whole: [s2] })).toEqual(changed);
  expect(await save({ whole: [s1, s2] }, [s1, s2])).toEqual(changed);
  expect(await save({ whole: [] }, [s1])).toEqual(changed);
  const same = { outcome: "saved" as const, receiptId: null };
  expect(await save({ whole: [s1] })).toEqual(same);
  expect(await save({ whole: [] }, [s2])).toEqual(same);
  expect(await start()).toEqual(["s1"]);
});

test("a failed save's receipt moves no pair", async () => {
  await writeReceipt([s1, s2], [s2], "failed");
  expect(await pairs()).toEqual({ on: [], off: [] });
  expect(await start()).toEqual(["s1", "s2"]);
});

// Last: it deletes a server.
test("deleting a server takes its off pairs and its rows", async () => {
  await saveHere([s1]);
  expect(await pairs()).toEqual({ on: ["s1"], off: ["s2"] });
  const deleted = await createPostgresWorkspaceMcpStore(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  ).delete({ actorUserId: admin, principal, workspaceId, serverId: s2 });
  expect(deleted.outcome).toBe("deleted");
  expect(await pairs()).toEqual({ on: ["s1"], off: [] });
});
