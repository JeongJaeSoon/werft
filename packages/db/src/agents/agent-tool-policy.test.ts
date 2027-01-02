import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentCardRequestSchema,
  type CardToolPolicy,
  type ToolPermission,
} from "@werft-ai/contracts";
import {
  type AgentService,
  type Caller,
  createAgentBuiltinToolsService,
  createAgentService,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  deriveReleaseId,
  SecretKey,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { createPostgresAgentWorkspaceMcpStore } from "../extensions/mcp/agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "../extensions/mcp/workspace-mcp.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { workspaces } from "../schema.ts";
import { joinTeam, newTeam, person } from "../testing/people.ts";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testSessionCatalog,
  testToolCatalogs,
} from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";
import { createPostgresAgentBuiltinToolsStore } from "./builtin-tools.ts";

// The card an API client saves and reads holds the tool permissions the
// agent's settings screens do: one place, two ways in.

let client: PGlite;
let agents: AgentService;
let mcp: ReturnType<typeof createAgentWorkspaceMcpService>;
let builtin: ReturnType<typeof createAgentBuiltinToolsService>;
let owner: Caller;
let teamMember: Caller;
let agentId: string;
const workspaceId = randomUUID();
const server = randomUUID();
const ALL_ALLOWED = { shell: "allow", file_edit: "allow", web: "allow" };
const OTHER_MODEL = "claude-opus-5";
const OTHER_CONNECTION_ID = "other-connection";

beforeAll(async () => {
  const catalog = testSessionCatalog({
    repositories: {},
    models: ["claude-sonnet-5", OTHER_MODEL],
  });
  const connection = catalog.connections[TEST_CONNECTION_ID];
  if (!connection) throw new Error("no connection");
  client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
  });
  agents = createAgentService({
    authorization,
    store: createPostgresAgentStore(db),
    catalog: {
      ...catalog,
      connections: {
        [TEST_CONNECTION_ID]: connection,
        [OTHER_CONNECTION_ID]: connection,
      },
      tool_catalogs: testToolCatalogs(["Read", "Bash"]),
    } as SessionCatalog,
    runtimes: TEST_RUNTIMES,
  });
  mcp = createAgentWorkspaceMcpService({
    authorization,
    store: createPostgresAgentWorkspaceMcpStore(db),
    connections: createPostgresWorkspaceMcpStore(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    ),
  });
  builtin = createAgentBuiltinToolsService({
    authorization,
    store: createPostgresAgentBuiltinToolsStore(db),
  });
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  owner = await person(db, workspaceId, "owner");
  teamMember = await person(db, workspaceId, "member");
  const team = await newTeam(db, owner);
  await joinTeam(db, owner, team, owner, "manager");
  await joinTeam(db, owner, team, teamMember);
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tool_default, tool_choices) VALUES ($1, $2, 'docs', 'https://docs.example.com/mcp', 'none', $3, 'allow_all', $4)",
    [
      server,
      workspaceId,
      JSON.stringify(
        ["look", "write", "wipe"].map((name) => ({ name, description: null })),
      ),
      JSON.stringify({ wipe: "ask" }),
    ],
  );
  await client.query(
    "INSERT INTO workspace_mcp_connections (server_id, subject) VALUES ($1, 'workspace')",
    [server],
  );
  const made = await agents.createAgent(owner, {
    slug: "helper",
    name: "helper",
    card: card("as made"),
    managing_team_id: team,
    connection_id: TEST_CONNECTION_ID,
  });
  agentId = made.agent.id;
});

afterAll(() => client.close());

const card = (agents_md: string, tool_policy?: unknown) =>
  agentCardRequestSchema.parse({
    agents_md,
    model: "claude-sonnet-5",
    capabilities: { mcp: null, ...(tool_policy ? { tool_policy } : {}) },
  });

/** The card a client reads back, as it would be sent again. */
async function read(as: Caller = owner) {
  const detail = await agents.getAgent(as, agentId);
  const current =
    detail.draft?.version_id ?? detail.active_settings?.version_id;
  const version = detail.versions.find(({ id }) => id === current);
  if (!version) throw new Error("no current version");
  return {
    card: version.card,
    policy: version.card.capabilities.tool_policy,
    expected_revisions: {
      behavior_revision: detail.behavior_revision,
      activation_revision: detail.agent.activation_revision,
    },
  };
}
const save = async (tool_policy: unknown, agents_md = "as made") =>
  agents.updateAgent(owner, agentId, {
    card: card(agents_md, tool_policy),
    expected_revisions: (await read()).expected_revisions,
  });
const screen = async () =>
  Object.fromEntries(
    (await mcp.list(owner, agentId)).items.flatMap((row) =>
      row.tools.map((tool) => [tool.name, tool.permission]),
    ),
  );
const onScreen = (
  permissions: Record<string, ToolPermission>,
  expected_permissions: Record<string, ToolPermission>,
) =>
  mcp.putTools(owner, agentId, server, { permissions, expected_permissions });
const receipts = async () =>
  (
    await client.query<{ operation: string }>(
      "SELECT operation FROM receipts WHERE operation LIKE 'set_agent_%' ORDER BY created_at",
    )
  ).rows.map(({ operation }) => operation);

test("what the card says is what the screens show, and what they save is what the card says", async () => {
  expect((await read()).policy).toEqual({
    per_tool: {},
    builtin: ALL_ALLOWED,
  } as CardToolPolicy);

  const saved = await save({
    per_tool: { mcp__docs__look: "ask", mcp__docs__write: "deny" },
    builtin: { shell: "block" },
  });
  expect(await screen()).toEqual({ look: "ask", write: "block", wipe: "ask" });
  expect(await builtin.get(owner, agentId)).toEqual({
    permissions: { shell: "block", file_edit: "allow", web: "allow" },
  });
  expect(await receipts()).toEqual([
    "set_agent_builtin_tools",
    "set_agent_workspace_mcp_tools",
  ]);
  // The tools are the agent's and no version's.
  expect(saved.settings_save.status).toBe("unchanged");
  expect(saved.versions).toHaveLength(1);

  await onScreen({ look: "block" }, { look: "ask" });
  await builtin.put(owner, agentId, async () => ({
    permissions: { web: "ask" },
    expected_permissions: { web: "allow" },
  }));
  expect((await read()).policy).toEqual({
    per_tool: { mcp__docs__look: "block", mcp__docs__write: "block" },
    builtin: { shell: "block", file_edit: "allow", web: "ask" },
  });
});

test("a card sent back as it was read changes nothing, and one that says nothing of tools leaves them", async () => {
  const before = { shown: await screen(), receipts: await receipts() };
  const { card: same, policy, expected_revisions } = await read();
  await agents.updateAgent(owner, agentId, { card: same, expected_revisions });
  await save(undefined, "other instructions");
  expect({ shown: await screen(), receipts: await receipts() }).toEqual(before);
  expect((await read()).policy).toEqual(policy);
});

/** Back to what the workspace lets, as the settings screens would. */
async function opened() {
  for (const [name, now] of Object.entries(await screen())) {
    if (name !== "wipe" && now !== "allow") {
      await onScreen({ [name]: "allow" }, { [name]: now });
    }
  }
  const { permissions } = await builtin.get(owner, agentId);
  await builtin.put(owner, agentId, async () => ({
    permissions: { shell: "allow", file_edit: "allow", web: "allow" },
    expected_permissions: permissions,
  }));
}

test("[보안] a card loosens no tool: one that would, for what it says or leaves out, is refused whole and changes nothing", async () => {
  await opened();
  // Read before someone else tightens the tools, and sent with what it read.
  const stale = await read();
  await onScreen(
    { look: "block", write: "ask" },
    { look: "allow", write: "allow" },
  );
  await builtin.put(owner, agentId, async () => ({
    permissions: { shell: "block" },
    expected_permissions: { shell: "allow" },
  }));
  const held = { ...(await read()), shown: await screen() };
  const sent = (tool_policy: unknown) =>
    agents.updateAgent(owner, agentId, {
      card: card("only the words changed", tool_policy),
      expected_revisions: stale.expected_revisions,
    });
  const MCP = "card.capabilities.tool_policy.per_tool.mcp__docs__";
  for (const [tool_policy, field] of [
    [stale.policy, "card.capabilities.tool_policy.builtin.shell"],
    [{ per_tool: {} }, `${MCP}look`],
    [{ per_tool: { mcp__docs__write: "deny" } }, `${MCP}look`],
    [{ per_tool: { mcp__docs__look: "ask" } }, `${MCP}look`],
    [{ per_tool: { mcp__docs__look: "block" } }, `${MCP}write`],
    [
      { builtin: { shell: "ask", web: "block" } },
      "card.capabilities.tool_policy.builtin.shell",
    ],
  ] as const) {
    await expect(sent(tool_policy)).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
      details: { field, reason_code: "tool_permission_looser" },
    });
  }
  expect({ ...(await read()), shown: await screen() }).toEqual(held);

  // As it is now, or stricter, it is taken.
  await save(
    {
      per_tool: { mcp__docs__look: "block", mcp__docs__write: "block" },
      builtin: { shell: "block", web: "ask" },
    },
    "other instructions",
  );
  expect(await screen()).toEqual({
    look: "block",
    write: "block",
    wipe: "ask",
  });
  await opened();
});

test("one tool it may not hold refuses the whole save", async () => {
  const before = { ...(await read()), shown: await screen() };
  for (const [tool, value, reason_code] of [
    ["mcp__docs__wipe", "allow", "agent_cannot_allow"],
    ["mcp__docs__gone", "block", "tool_unknown"],
    ["mcp__github__open_pull_request", "allow", "tool_unknown"],
    ["mcp__werft__guide", "deny", "tool_unknown"],
  ] as const) {
    await expect(
      save(
        {
          per_tool: { mcp__docs__look: "block", [tool]: value },
          builtin: { file_edit: "block" },
        },
        "never saved",
      ),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      details: {
        field: `card.capabilities.tool_policy.per_tool.${tool}`,
        reason_code,
      },
    });
  }
  expect({ ...(await read()), shown: await screen() }).toEqual(before);
});

test("a new agent starts with what its card says", async () => {
  const { agent } = await agents.getAgent(owner, agentId);
  const make = (slug: string, tool: string) =>
    agents.createAgent(owner, {
      slug,
      name: slug,
      managing_team_id: agent.managing_team_id,
      card: card("made blocked", {
        per_tool: { [tool]: "block" },
        builtin: { web: "block" },
      }),
    });
  const made = await make("blocked", "mcp__docs__look");
  expect(made.versions[0]?.card.capabilities.tool_policy).toEqual({
    per_tool: { mcp__docs__look: "block" },
    builtin: { shell: "allow", file_edit: "allow", web: "block" },
  });
  const [stored] = (
    await client.query<{ card: { capabilities: unknown } }>(
      "SELECT card FROM agent_versions WHERE agent_id = $1",
      [made.agent.id],
    )
  ).rows;
  expect(stored?.card.capabilities).toEqual({ mcp: null });

  await expect(make("refused", "mcp__docs__gone")).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  const { items } = await agents.listAgents(owner, { limit: 10 });
  expect(items.map(({ slug }) => slug)).not.toContain("refused");
});

test("a tool only the agent's own account is listed is in the card of who manages it alone", async () => {
  const readAt = new Date().toISOString();
  await client.query(
    "INSERT INTO workspace_mcp_connections (server_id, subject, state, auth_kind, generation, tool_list) VALUES ($1, $2, 'none', 'bearer', 1, $3)",
    [
      server,
      `agent:${agentId}`,
      JSON.stringify({
        generation: 1,
        kept: 1,
        readAt,
        incomplete: null,
        tools: [{ name: "secret_look", description: null, readOnly: true }],
      }),
    ],
  );
  await save(
    { per_tool: { mcp__docs__secret_look: "block" } },
    "other instructions",
  );
  expect((await read()).policy?.per_tool).toEqual({
    mcp__docs__secret_look: "block",
  });
  expect((await read(teamMember)).policy?.per_tool).toEqual({});
});

/** A new agent whose settings so far deny these by themselves. */
async function denying(slug: string, ...denied: string[]) {
  const { agent } = await agents.getAgent(owner, agentId);
  const made = await agents.createAgent(owner, {
    slug,
    name: slug,
    managing_team_id: agent.managing_team_id,
    card: card("as made"),
    connection_id: TEST_CONNECTION_ID,
  });
  agentId = made.agent.id;
  const first = made.active_settings?.id;
  if (first === undefined) throw new Error("no settings");
  const [release] = (
    await client.query<Parameters<typeof deriveReleaseId>[0]>(
      "SELECT agent_id, card_sha256, connection_id, repository_id, runtime_config_snapshot, effective_tools, policy_pins, instructions_snapshot FROM agent_releases WHERE id = $1",
      [first],
    )
  ).rows;
  const tools = release?.policy_pins.tools;
  if (!release || !tools) throw new Error("no release");
  const policy_pins = {
    tools: {
      ...tools,
      per_tool: {
        ...tools.per_tool,
        ...Object.fromEntries(denied.map((name) => [name, "deny" as const])),
      },
    },
  };
  const id = deriveReleaseId({ ...release, policy_pins });
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "UPDATE agent_releases SET id = $1, policy_pins = $2 WHERE id = $3",
    [id, JSON.stringify(policy_pins), first],
  );
  await client.query(
    "UPDATE agents SET active_release_id = $1 WHERE active_release_id = $2",
    [id, first],
  );
  await client.query(
    "UPDATE agent_activation_events SET release_id = $1 WHERE release_id = $2",
    [id, first],
  );
  await client.exec("SET session_replication_role = origin");
  return id;
}
const settingsNow = async () =>
  (await agents.getAgent(owner, agentId)).active_settings?.id;
const goTo = async (settings_id: string) =>
  agents.activateAgent(owner, agentId, {
    settings_id,
    expected_revision: (await read()).expected_revisions.activation_revision,
  });

test("[보안] a tool the settings denied stays blocked whatever the next settings are, until a manager chooses for it", async () => {
  const first = await denying("kept-blocked", "mcp__docs__write");
  const blocked = { look: "allow", write: "block", wipe: "ask" } as const;
  expect(await screen()).toEqual(blocked);

  const saves: [string, () => Promise<unknown>][] = [
    ["other words", () => save(undefined, "other words")],
    [
      "the card as it was read",
      async () => {
        const { card: read_, expected_revisions } = await read();
        expect(read_.capabilities.tool_policy?.per_tool).toEqual({
          mcp__docs__write: "block",
        });
        await agents.updateAgent(owner, agentId, {
          card: { ...read_, agents_md: "words with the tools as read" },
          expected_revisions,
        });
      },
    ],
    [
      "another model",
      async () =>
        agents.updateAgent(owner, agentId, {
          card: { ...card("other words"), model: OTHER_MODEL },
          expected_revisions: (await read()).expected_revisions,
        }),
    ],
    [
      "another connection",
      async () =>
        agents.updateAgent(owner, agentId, {
          card: { ...card("other words"), model: OTHER_MODEL },
          connection_id: OTHER_CONNECTION_ID,
          expected_revisions: (await read()).expected_revisions,
        }),
    ],
  ];
  const ran = [first];
  for (const [what, doIt] of saves) {
    await doIt();
    const now = await settingsNow();
    if (now === undefined) throw new Error("no settings");
    expect(ran).not.toContain(now);
    ran.push(now);
    expect([what, await screen()]).toEqual([what, blocked]);
  }
  for (const settings of [ran[2], first, ran[1]] as string[]) {
    await goTo(settings);
    expect(await screen()).toEqual(blocked);
  }

  await onScreen({ write: "allow" }, { write: "block" });
  const opened = { ...blocked, write: "allow" } as const;
  expect(await screen()).toEqual(opened);
  // What a manager chose stands, under the settings that denied it too.
  await goTo(first);
  expect(await screen()).toEqual(opened);
  await save(undefined, "words after that");
  expect(await screen()).toEqual(opened);
});

test("[보안] a server registered once the agent is on other settings has blocked what the earlier ones denied under its name", async () => {
  await denying("before-it-was-there", "mcp__later__drop", "mcp__whole__*");
  await save(undefined, "other words");
  for (const [name, tools] of [
    ["later", ["drop", "keep"]],
    ["whole", ["one", "two"]],
  ] as const) {
    const id = randomUUID();
    await client.query(
      "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tool_default) VALUES ($1, $2, $3, $4, 'none', $5, 'allow_all')",
      [
        id,
        workspaceId,
        name,
        `https://${name}.example.com/mcp`,
        JSON.stringify(
          tools.map((tool) => ({ name: tool, description: null })),
        ),
      ],
    );
    await client.query(
      "INSERT INTO workspace_mcp_connections (server_id, subject) VALUES ($1, 'workspace')",
      [id],
    );
  }
  expect(await screen()).toMatchObject({
    drop: "block",
    keep: "allow",
    one: "block",
    two: "block",
  });
});
