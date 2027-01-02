import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type ToolPermission } from "@werft-ai/contracts";
import {
  callerFor,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  type Principal,
  SecretKey,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseIdentityReader } from "./access-control/identity-reader.ts";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
} from "./extensions/mcp/agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "./extensions/mcp/workspace-mcp.ts";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkspaceMcpEgressStore,
} from "./index.ts";
import type { Database } from "./queries.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { makeFixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

const READ_AT = "2026-12-04T00:00:00.000Z";

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const admin = randomUUID();
const [older, fresh] = [randomUUID(), randomUUID()];
let release: string;
let agentId: string;

const asAdmin = () => ({
  actorUserId: admin,
  principal: {
    ownerId: workspaceId,
    requestId: `req-${randomUUID()}`,
    actor: {
      principal: { kind: "user", id: admin },
      userId: admin,
      workspaceId,
      apiKeyId: null,
    },
  } satisfies Principal,
});
const owner = () =>
  callerFor(
    {
      kind: "user",
      id: admin,
      workspace_id: workspaceId,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    randomUUID(),
  );
const agentService = () =>
  createAgentWorkspaceMcpService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
    }),
    store: createPostgresAgentWorkspaceMcpStore(db),
    connections: servers(),
  });
const sealing = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const servers = () => createPostgresWorkspaceMcpStore(db, sealing);

async function connect(id: string) {
  await client.query(
    "INSERT INTO workspace_mcp_connections (server_id, subject) VALUES ($1, 'workspace')",
    [id],
  );
}
const toolsOf = (names: string[]) =>
  JSON.stringify(names.map((name) => ({ name, description: null })));

const start = async () =>
  Object.fromEntries(
    ((await captureWorkspaceMcpStart(db, release))?.servers ?? []).map(
      (server) => [server.name, server.tools],
    ),
  );
const defaults = async () =>
  (
    await client.query<{ name: string; tool_default: string }>(
      "SELECT name, tool_default FROM workspace_mcp_servers WHERE workspace_id = $1 ORDER BY name",
      [workspaceId],
    )
  ).rows;

async function sessionOf(): Promise<string> {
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
  const id = accepted.response.session_id;
  await client.query("UPDATE sessions SET workspace_id = $1 WHERE id = $2", [
    workspaceId,
    id,
  ]);
  return id;
}
const receiptOf = async (operation: string) =>
  (
    await client.query<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts WHERE operation = $1 ORDER BY created_at DESC LIMIT 1",
      [operation],
    )
  ).rows[0]?.result;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  await client.query(
    "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'argon2id$placeholder', 'owner')",
    [admin, `${admin}@example.invalid`],
  );
  release = await makeFixtureRelease(db, { workspaceId });
  agentId =
    (
      await client.query<{ agent_id: string }>(
        "SELECT agent_id FROM agent_releases WHERE id = $1",
        [release],
      )
    ).rows[0]?.agent_id ?? "";
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, admin],
  );
  // As a server from before the tool rules reads.
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tool_default) VALUES ($1, $2, 'older', 'https://older.example.com/mcp', 'none', $3, 'allow_all')",
    [older, workspaceId, toolsOf(["look", "wipe"])],
  );
  await connect(older);
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tools_read_only, tools_read_at, tools_hints_read_at) VALUES ($1, $2, 'fresh', 'https://fresh.example.com/mcp', 'none', $3, ARRAY['find'], $4, $4)",
    [fresh, workspaceId, toolsOf(["find", "drop"]), READ_AT],
  );
  await connect(fresh);
});

afterAll(() => client.close());

test("a server that allows all allows every tool; one registered with no word lets only its read-only tools", async () => {
  expect(await defaults()).toEqual([
    { name: "fresh", tool_default: "read_only" },
    { name: "older", tool_default: "allow_all" },
  ]);
  expect(await start()).toEqual({
    older: ["mcp__older__look", "mcp__older__wipe"],
    fresh: ["mcp__fresh__find"],
  });
});

test("a tool list read again without its read-only marks counts every tool as one that may write", async () => {
  await client.query(
    "UPDATE workspace_mcp_servers SET tools_read_at = now() WHERE id = $1",
    [fresh],
  );
  expect((await start()).fresh).toEqual([]);
  await client.query(
    "UPDATE workspace_mcp_servers SET tools_read_at = tools_hints_read_at WHERE id = $1",
    [fresh],
  );
  expect((await start()).fresh).toEqual(["mcp__fresh__find"]);
});

const putTools = (
  serverId: string,
  permissions: Record<string, ToolPermission>,
  expected: Record<string, ToolPermission>,
) =>
  servers().setToolPermissions({
    ...asAdmin(),
    workspaceId,
    serverId,
    permissions,
    expected,
  });

test("an owner's word wins over what the tool started with, and the receipt holds before and after", async () => {
  const chosen = { drop: "allow", find: "block" } as const;
  const saved = await putTools(fresh, chosen, { drop: "block", find: "allow" });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  expect(saved.receiptId).not.toBeNull();
  expect(await receiptOf("set_workspace_mcp_tools")).toEqual({
    server_id: fresh,
    name: "fresh",
    before: { drop: "block", find: "allow" },
    after: chosen,
  });
  expect((await start()).fresh).toEqual(["mcp__fresh__drop"]);

  await client.query(
    "UPDATE workspace_mcp_servers SET tools = $1, tools_read_at = now(), tools_hints_read_at = now() WHERE id = $2",
    [toolsOf(["find", "drop", "grab"]), fresh],
  );
  await client.query(
    "UPDATE workspace_mcp_servers SET tools = $1 WHERE id = $2",
    [toolsOf(["look", "wipe", "push"]), older],
  );
  expect(await start()).toEqual({
    older: ["mcp__older__look", "mcp__older__wipe", "mcp__older__push"],
    fresh: ["mcp__fresh__drop"],
  });

  const same = await putTools(fresh, chosen, chosen);
  if (same.outcome !== "saved") throw new Error(same.outcome);
  expect(same.receiptId).toBeNull();
  expect(
    (await putTools(fresh, { gone: "allow" }, { gone: "block" })).outcome,
  ).toBe("tool_unknown");
});

const agentPut = (
  permissions: Record<string, ToolPermission>,
  expected_permissions: Record<string, ToolPermission>,
) =>
  agentService().putTools(owner(), agentId, older, {
    permissions,
    expected_permissions,
  });
const agentRow = async () =>
  (
    await client.query<{ blocked_tools: string[]; ask_tools: string[] }>(
      "SELECT blocked_tools, ask_tools FROM agent_mcp_server_settings WHERE agent_id = $1 AND server_id = $2",
      [agentId, older],
    )
  ).rows[0];

test("an agent narrows what the workspace allows, to a block or to asking, and takes it back", async () => {
  const saved = await agentPut(
    { wipe: "block", push: "ask" },
    { wipe: "allow", push: "allow" },
  );
  expect(saved.receipt_id).not.toBeNull();
  expect(await receiptOf("set_agent_workspace_mcp_tools")).toEqual({
    agent_id: agentId,
    server_id: older,
    name: "older",
    before: { push: "allow", wipe: "allow" },
    after: { push: "ask", wipe: "block" },
  });
  // A release that knows no asking blocks what is in `blocked_tools`.
  expect(await agentRow()).toEqual({
    blocked_tools: ["push", "wipe"],
    ask_tools: ["push"],
  });
  expect((await start()).older).toEqual([
    "mcp__older__look",
    "mcp__older__push",
  ]);

  expect((await agentPut({ push: "ask" }, { push: "ask" })).receipt_id).toBe(
    null,
  );
  await agentPut({ push: "allow" }, { push: "ask" });
  expect(await agentRow()).toEqual({
    blocked_tools: ["wipe"],
    ask_tools: [],
  });
});

test("an agent may make no tool looser than the workspace has it, and keeps its own where the workspace loosens", async () => {
  await putTools(
    older,
    { look: "ask", push: "block" },
    { look: "allow", push: "allow" },
  );
  for (const [tool, wanted, now] of [
    ["look", "allow", "ask"],
    ["push", "allow", "block"],
    ["push", "ask", "block"],
  ] as const) {
    await expect(
      agentPut({ [tool]: wanted }, { [tool]: now }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      details: {
        reason_code: "agent_cannot_allow",
        field: `permissions.${tool}`,
      },
    });
  }
  expect(await agentRow()).toEqual({ blocked_tools: ["wipe"], ask_tools: [] });

  await agentPut({ look: "ask" }, { look: "ask" });
  await putTools(
    older,
    { look: "allow", push: "allow" },
    { look: "ask", push: "block" },
  );
  const [row] = (await agentService().list(owner(), agentId)).items.filter(
    (item) => item.server_id === older,
  );
  expect(
    row?.tools.map((tool) => [
      tool.name,
      tool.permission,
      tool.workspace_permission,
    ]),
  ).toEqual([
    ["look", "ask", "allow"],
    ["wipe", "block", "allow"],
    ["push", "allow", "allow"],
  ]);
});

test("[보안] an agent keeps nothing of a server of another workspace", async () => {
  const [elsewhere, theirs] = [randomUUID(), randomUUID()];
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'elsewhere')",
    [elsewhere, `ws-${elsewhere.slice(0, 8)}`],
  );
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tool_default) VALUES ($1, $2, 'theirs', 'https://theirs.example.com/mcp', 'none', $3, 'allow_all')",
    [theirs, elsewhere, toolsOf(["look"])],
  );
  await expect(
    agentService().putTools(owner(), agentId, theirs, {
      permissions: { look: "block" },
      expected_permissions: { look: "allow" },
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("a tool blocked after the session started is refused at the egress, which names who blocks it", async () => {
  await agentPut(
    { look: "allow", wipe: "allow" },
    { look: "ask", wipe: "block" },
  );
  const sessionId = await sessionOf();
  const state = () =>
    createPostgresWorkspaceMcpEgressStore(db).sessionState({
      sessionId,
      attemptId: "att_x",
      server: "older",
    });
  expect((await state())?.tools).toEqual([
    "mcp__older__look",
    "mcp__older__push",
    "mcp__older__wipe",
  ]);
  await putTools(older, { wipe: "block" }, { wipe: "allow" });
  await agentPut({ push: "block" }, { push: "allow" });
  const now = await state();
  expect(now?.tools).toEqual(["mcp__older__look"]);
  expect(now?.toolBlocks).toEqual({
    mcp__older__wipe: "admin",
    mcp__older__push: "agent",
  });

  await client.query(
    `UPDATE workspace_mcp_servers SET tools_off = '{"look": "new"}' WHERE id = $1`,
    [older],
  );
  const off = await state();
  expect(off?.tools).toEqual([]);
  expect(off?.toolBlocks).toMatchObject({ mcp__older__look: "not_turned_on" });
  expect((await start()).older).toEqual([]);
});

test("deleting a server or an agent takes the agent's tool blocks with it", async () => {
  const blocks = async () =>
    (
      await client.query<{ agent_id: string; server_id: string }>(
        "SELECT agent_id, server_id FROM agent_mcp_server_settings WHERE blocked_tools <> '{}' ORDER BY server_id",
      )
    ).rows;
  expect(await blocks()).toEqual([{ agent_id: agentId, server_id: older }]);
  const deleted = await servers().delete({
    ...asAdmin(),
    workspaceId,
    serverId: older,
  });
  expect(deleted.outcome).toBe("deleted");
  expect(await blocks()).toEqual([]);

  const other = randomUUID();
  await fixtureAgent(db, {
    id: other,
    workspaceId,
    slug: `other-${other.slice(0, 8)}`,
    name: "other agent",
    status: "active",
    managingTeamId: await fixtureTeam(db, workspaceId),
  });
  await client.query(
    "INSERT INTO agent_mcp_server_settings (agent_id, workspace_id, server_id, blocked_tools, blocked_by_user_id, blocked_at) VALUES ($1, $2, $3, ARRAY['find'], $4, now())",
    [other, workspaceId, fresh, admin],
  );
  expect(await blocks()).toEqual([{ agent_id: other, server_id: fresh }]);
  // The fixture's additional team row holds the agent; the blocks must not.
  await client.query("DELETE FROM agent_admin_teams WHERE agent_id = $1", [
    other,
  ]);
  await client.query("DELETE FROM agents WHERE id = $1", [other]);
  expect(await blocks()).toEqual([]);
});
