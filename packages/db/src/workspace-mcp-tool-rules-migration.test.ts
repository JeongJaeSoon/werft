import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  type Principal,
  SecretKey,
} from "@werft-ai/platform";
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
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";
import { makeFixtureRelease, TEST_MODEL } from "./testing/spec-pins.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_workspace_mcp_tool_rules"),
  )?.tag ?? "workspace_mcp_tool_rules";

const READ_AT = "2026-12-04T00:00:00.000Z";

let client: PGlite;
let db: Database;
let before: string;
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
      role: "admin",
      scopes: [...scopesForRole("admin")],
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
const startedTools = async (sessionId: string) =>
  Object.fromEntries(
    (
      await client.query<{
        start: { servers: { name: string; tools: string[] }[] };
      }>("SELECT workspace_mcp_start AS start FROM sessions WHERE id = $1", [
        sessionId,
      ])
    ).rows[0]?.start.servers.map((server) => [server.name, server.tools]) ?? [],
  );
// As a control-host from before tool rules writes it: every stored tool.
const unfiltered = JSON.stringify({
  servers: [
    {
      id: older,
      name: "older",
      url: "https://older.example.com/mcp",
      tools: ["mcp__older__look", "mcp__older__wipe"],
    },
    {
      id: fresh,
      name: "fresh",
      url: "https://fresh.example.com/mcp",
      tools: ["mcp__fresh__find", "mcp__fresh__drop"],
    },
  ],
});
const receiptOf = async (operation: string) =>
  (
    await client.query<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts WHERE operation = $1 ORDER BY created_at DESC LIMIT 1",
      [operation],
    )
  ).rows[0]?.result;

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
  await client.query(
    "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'argon2id$placeholder', 'admin')",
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
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
    [workspaceId, admin],
  );
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools) VALUES ($1, $2, 'older', 'https://older.example.com/mcp', 'none', $3)",
    [older, workspaceId, toolsOf(["look", "wipe"])],
  );
  await connect(older);

  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  // An agent with no monthly budget starts no session.
  await client.exec(
    "INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd) SELECT workspace_id, 'agent', id, 1 FROM agents",
  );

  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tools_read_only, tools_read_at, tools_hints_read_at) VALUES ($1, $2, 'fresh', 'https://fresh.example.com/mcp', 'none', $3, ARRAY['find'], $4, $4)",
    [fresh, workspaceId, toolsOf(["find", "drop"]), READ_AT],
  );
  await connect(fresh);
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

test("a server from before the migration allows every tool; one registered after lets only its read-only tools", async () => {
  expect(await defaults()).toEqual([
    { name: "fresh", tool_default: "read_only" },
    { name: "older", tool_default: "allow_all" },
  ]);
  expect(await start()).toEqual({
    older: ["mcp__older__look", "mcp__older__wipe"],
    fresh: ["mcp__fresh__find"],
  });
});

test("a session start an earlier control-host writes with every tool keeps only the tools the rules allow", async () => {
  const sessionId = await sessionOf();
  expect(await startedTools(sessionId)).toEqual({
    older: ["mcp__older__look", "mcp__older__wipe"],
    fresh: ["mcp__fresh__find"],
  });
  await client.query(
    "UPDATE sessions SET workspace_mcp_start = $1 WHERE id = $2",
    [unfiltered, sessionId],
  );
  expect(await startedTools(sessionId)).toEqual({
    older: ["mcp__older__look", "mcp__older__wipe"],
    fresh: ["mcp__fresh__find"],
  });
});

test("a session start keeps what the agent's or its holder's own account is listed as read-only, and no other account's", async () => {
  const sessionId = await sessionOf();
  await client.query(
    "UPDATE sessions SET created_by_user_id = $1 WHERE id = $2",
    [admin, sessionId],
  );
  const lists = {
    [`agent:${agentId}`]: { name: "count", readOnly: true },
    [`user:${admin}`]: { name: "mine", readOnly: true },
    [`user:${randomUUID()}`]: { name: "theirs", readOnly: true },
    [`agent:${randomUUID()}`]: { name: "drop", readOnly: false },
  };
  for (const [subject, tool] of Object.entries(lists)) {
    await client.query(
      "INSERT INTO workspace_mcp_connections (server_id, subject, auth_kind, tool_list) VALUES ($1, $2, 'bearer', $3)",
      [fresh, subject, JSON.stringify({ tools: [tool] })],
    );
  }
  const tools = ["count", "mine", "theirs", "drop"];
  await client.query(
    "UPDATE sessions SET workspace_mcp_start = $1 WHERE id = $2",
    [
      JSON.stringify({
        servers: [
          {
            id: fresh,
            name: "fresh",
            url: "https://fresh.example.com/mcp",
            tools: tools.map((tool) => `mcp__fresh__${tool}`),
          },
        ],
      }),
      sessionId,
    ],
  );
  expect(await startedTools(sessionId)).toEqual({
    fresh: ["mcp__fresh__count", "mcp__fresh__mine"],
  });
  await client.query(
    "DELETE FROM workspace_mcp_connections WHERE server_id = $1 AND subject <> 'workspace'",
    [fresh],
  );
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

test("an admin's word wins over the default, a tool added later takes the server's default, and the receipt holds before and after", async () => {
  const saved = await servers().setToolRules({
    ...asAdmin(),
    workspaceId,
    serverId: fresh,
    toolDefault: "read_only",
    choices: { drop: "allow", find: "block" },
    expected: { toolDefault: "read_only", choices: {} },
  });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  expect(saved.receiptId).not.toBeNull();
  expect(await receiptOf("set_workspace_mcp_tools")).toMatchObject({
    server_id: fresh,
    name: "fresh",
    before: { tool_default: "read_only", tool_choices: {} },
    after: {
      tool_default: "read_only",
      tool_choices: { drop: "allow", find: "block" },
    },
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

  const same = await servers().setToolRules({
    ...asAdmin(),
    workspaceId,
    serverId: fresh,
    toolDefault: "read_only",
    choices: { find: "block", drop: "allow" },
    expected: {
      toolDefault: "read_only",
      choices: { find: "block", drop: "allow" },
    },
  });
  if (same.outcome !== "saved") throw new Error(same.outcome);
  expect(same.receiptId).toBeNull();
  expect(
    (
      await servers().setToolRules({
        ...asAdmin(),
        workspaceId,
        serverId: fresh,
        toolDefault: "read_only",
        choices: { gone: "allow" },
        expected: {
          toolDefault: "read_only",
          choices: { find: "block", drop: "allow" },
        },
      })
    ).outcome,
  ).toBe("tool_unknown");
});

test("an agent's blocks narrow what the workspace allows; allow is refused before anything is saved", async () => {
  const saved = await agentService().putTools(owner(), agentId, older, {
    tool_choices: { wipe: "block" },
    expected_tool_choices: {},
  });
  expect(saved.receipt_id).not.toBeNull();
  expect(await receiptOf("set_agent_workspace_mcp_tools")).toMatchObject({
    agent_id: agentId,
    server_id: older,
    name: "older",
    before: [],
    after: ["wipe"],
  });
  expect((await start()).older).toEqual([
    "mcp__older__look",
    "mcp__older__push",
  ]);

  let refusal: unknown;
  try {
    await agentService().putTools(owner(), agentId, older, {
      tool_choices: { look: "allow" },
      expected_tool_choices: { wipe: "block" },
    });
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toMatchObject({
    code: "BAD_REQUEST",
    details: { reason_code: "agent_cannot_allow", field: "tool_choices.look" },
  });
  expect((await start()).older).toEqual([
    "mcp__older__look",
    "mcp__older__push",
  ]);
});

test("a tool blocked after the session started is refused at the egress, which names who blocks it", async () => {
  await agentService().putTools(owner(), agentId, older, {
    tool_choices: {},
    expected_tool_choices: { wipe: "block" },
  });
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
  await servers().setToolRules({
    ...asAdmin(),
    workspaceId,
    serverId: older,
    toolDefault: "allow_all",
    choices: { wipe: "block" },
    expected: { toolDefault: "allow_all", choices: {} },
  });
  await agentService().putTools(owner(), agentId, older, {
    tool_choices: { push: "block" },
    expected_tool_choices: {},
  });
  const now = await state();
  expect(now?.tools).toEqual(["mcp__older__look"]);
  expect(now?.toolBlocks).toEqual({
    mcp__older__wipe: "admin",
    mcp__older__push: "agent",
  });
});

test("deleting a server or an agent takes the agent's tool blocks with it", async () => {
  const blocks = async () =>
    (
      await client.query<{ agent_id: string; server_id: string }>(
        "SELECT agent_id, server_id FROM agent_workspace_mcp_server_tools ORDER BY server_id",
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
    "INSERT INTO agent_workspace_mcp_server_tools (agent_id, workspace_id, server_id, blocked, changed_by_user_id) VALUES ($1, $2, $3, ARRAY['find'], $4)",
    [other, workspaceId, fresh, admin],
  );
  expect(await blocks()).toEqual([{ agent_id: other, server_id: fresh }]);
  // The fixture's admin team row holds the agent; the blocks must not.
  await client.query("DELETE FROM agent_admin_teams WHERE agent_id = $1", [
    other,
  ]);
  await client.query("DELETE FROM agents WHERE id = $1", [other]);
  expect(await blocks()).toEqual([]);
});

// Last: it puts back this migration's own function, which a later one replaced.
test("running the migration again changes nothing", async () => {
  const state = async () => ({
    rows: (
      await client.query(
        "SELECT id, tool_default, tool_choices, tools_read_only, tools_hints_read_at FROM workspace_mcp_servers ORDER BY id",
      )
    ).rows,
    columnDefault: (
      await client.query(
        "SELECT column_default FROM information_schema.columns WHERE table_name = 'workspace_mcp_servers' AND column_name = 'tool_default'",
      )
    ).rows,
    triggers: (
      await client.query(
        "SELECT tgname FROM pg_trigger WHERE tgname = 'sessions_workspace_mcp_tool_rules'",
      )
    ).rows,
  });
  const was = await state();
  const sql = readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), "utf8");
  for (const statement of sql.split("--> statement-breakpoint")) {
    await client.exec(statement);
  }
  expect(await state()).toEqual(was);
  expect(was.columnDefault).toEqual([{ column_default: "'read_only'::text" }]);
  expect(was.triggers).toEqual([
    { tgname: "sessions_workspace_mcp_tool_rules" },
  ]);
});
