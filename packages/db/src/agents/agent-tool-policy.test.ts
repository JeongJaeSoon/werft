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
import { idOf, joinTeam, newTeam, person } from "../testing/people.ts";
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
const screen = async (of?: string) =>
  Object.fromEntries(
    (await mcp.list(owner, agentId)).items
      .filter((row) => of === undefined || row.server_id === of)
      .flatMap((row) => row.tools.map((tool) => [tool.name, tool.permission])),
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
  return deny(made.active_settings?.id, ...denied);
}
/** Has the settings the agent is on deny these by themselves. */
const deny = (first: string | undefined, ...denied: string[]) =>
  denyIn(first, { denied, inConfig: [] });
/** The same, by the tools' own rules (`denied`) or the settings file. */
async function denyIn(
  first: string | undefined,
  { denied, inConfig }: { denied: string[]; inConfig: string[] },
) {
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
  const runtime_config_snapshot =
    inConfig.length === 0
      ? release.runtime_config_snapshot
      : { ...release.runtime_config_snapshot, mcp_deny: inConfig };
  const id = deriveReleaseId({
    ...release,
    policy_pins,
    runtime_config_snapshot,
  });
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "UPDATE agent_releases SET id = $1, policy_pins = $2, runtime_config_snapshot = $4 WHERE id = $3",
    [
      id,
      JSON.stringify(policy_pins),
      first,
      JSON.stringify(runtime_config_snapshot),
    ],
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
    await register(name, tools);
  }
  expect(await screen()).toMatchObject({
    drop: "block",
    keep: "allow",
    one: "block",
    two: "block",
  });
});

const listOf = (tools: readonly string[], description: string | null = null) =>
  JSON.stringify(tools.map((name) => ({ name, description })));
/** Registers a server the workspace allows every tool of, as any release does. */
async function register(
  name: string,
  tools: readonly string[],
  workspace = workspaceId,
) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind, tools, tool_default) VALUES ($1, $2, $3, $4, 'none', $5, 'allow_all')",
    [id, workspace, name, `https://${name}.example.com/mcp`, listOf(tools)],
  );
  await client.query(
    "INSERT INTO workspace_mcp_connections (server_id, subject) VALUES ($1, 'workspace')",
    [id],
  );
  return id;
}
const relist = (id: string, tools: readonly string[], description?: string) =>
  client.query("UPDATE workspace_mcp_servers SET tools = $2 WHERE id = $1", [
    id,
    listOf(tools, description),
  ]);
/** What a connection of its own is listed, an agent's or a person's. */
const listedTo = (id: string, subject: string, tools: readonly string[]) =>
  client.query(
    `INSERT INTO workspace_mcp_connections (server_id, subject, state, auth_kind, generation, tool_list)
     VALUES ($1, $2, 'none', 'bearer', 1, $3)
     ON CONFLICT (server_id, subject) DO UPDATE SET tool_list = excluded.tool_list`,
    [
      id,
      subject,
      JSON.stringify({
        generation: 1,
        kept: 1,
        readAt: new Date().toISOString(),
        incomplete: null,
        tools: tools.map((name) => ({
          name,
          description: null,
          readOnly: true,
        })),
      }),
    ],
  );
const chosen = (
  id: string,
  permissions: Record<string, ToolPermission>,
  expected_permissions: Record<string, ToolPermission>,
) => mcp.putTools(owner, agentId, id, { permissions, expected_permissions });
const rowOf = async (id: string) =>
  (
    await client.query<{ blocked_tools: string[]; only_tools: string[] }>(
      "SELECT blocked_tools, only_tools FROM agent_mcp_server_settings WHERE agent_id = $1 AND server_id = $2",
      [agentId, id],
    )
  ).rows[0];

const EARLIER = ["v0.10.0", "v0.8.0"] as const;
/**
 * The agent's tools of one server as those releases judge them: blocked by
 * name in their own table, by the settings it is on, or by the workspace.
 */
async function asEarlierRead(id: string) {
  const read_ = async (version: (typeof EARLIER)[number]) =>
    Object.fromEntries(
      (
        await client.query<{ tool: string; permission: string }>(
          `WITH listed AS (
             SELECT t ->> 'name' AS tool FROM workspace_mcp_servers, jsonb_array_elements(tools) AS t WHERE id = $2
             UNION
             SELECT t ->> 'name' FROM workspace_mcp_connections, jsonb_array_elements(tool_list -> 'tools') AS t WHERE server_id = $2
           )
           SELECT tool, CASE WHEN tool = ANY (coalesce(o.blocked, '{}'))
               OR EXISTS (
                 SELECT 1 FROM unnest(ARRAY[tool, '*']) AS n
                 WHERE r.policy_pins #>> ARRAY['tools', 'per_tool', 'mcp__' || s.name || '__' || n] = 'deny'
                   OR r.runtime_config_snapshot -> 'mcp_deny' ? ('mcp__' || s.name || '__' || n))
               OR coalesce(s.tool_choices ->> tool, CASE s.tool_default WHEN 'allow_all' THEN 'allow' END, 'block') <> 'allow'
               OR ($3 AND s.tools_off ? tool)
             THEN 'block' ELSE 'allow' END AS permission
           FROM listed
           JOIN workspace_mcp_servers AS s ON s.id = $2
           JOIN agents AS a ON a.id = $1
           JOIN agent_releases AS r ON r.id = a.active_release_id
           LEFT JOIN agent_workspace_mcp_server_tools AS o ON o.agent_id = a.id AND o.server_id = s.id`,
          [agentId, id, version === "v0.10.0"],
        )
      ).rows.map(({ tool, permission }) => [tool, permission]),
    );
  const [newer, older] = await Promise.all(EARLIER.map(read_));
  expect(older).toEqual(newer);
  return newer;
}
/** A person's save of the agent's blocks of a server, as those releases write it. */
const savedByEarlier = (id: string, blocked: readonly string[]) =>
  blocked.length === 0
    ? client.query(
        "DELETE FROM agent_workspace_mcp_server_tools WHERE agent_id = $1 AND server_id = $2",
        [agentId, id],
      )
    : client.query(
        `INSERT INTO agent_workspace_mcp_server_tools (agent_id, workspace_id, server_id, blocked)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (agent_id, server_id) DO UPDATE SET blocked = excluded.blocked, changed_at = now()`,
        [agentId, workspaceId, id, blocked],
      );

test("[보안] v0.10.0 and v0.8.0 read a tool the settings denied as blocked after other settings are saved, and one a person opens there stays open", async () => {
  await denying("read-earlier", "mcp__docs__write");
  await save(undefined, "other words");
  const kept = { look: "allow", write: "block" };
  expect(await asEarlierRead(server)).toMatchObject(kept);
  await save(undefined, "and others");
  expect(await asEarlierRead(server)).toMatchObject(kept);

  await savedByEarlier(server, ["look"]);
  const person_ = { look: "block", write: "allow" } as const;
  expect(await asEarlierRead(server)).toMatchObject(person_);
  // This release again: what the person chose there stands, whatever is saved.
  expect(await screen(server)).toMatchObject(person_);
  await save(undefined, "words after the upgrade");
  expect(await screen(server)).toMatchObject(person_);
  expect(await asEarlierRead(server)).toMatchObject(person_);
  await savedByEarlier(server, []);
  await save(undefined, "and once more");
  expect(await screen(server)).toMatchObject({ look: "allow", write: "allow" });
});

test("[보안] v0.10.0 and v0.8.0 read a denied tool as blocked on a server registered later, by any release and again under the same name", async () => {
  await denying("read-later", "mcp__after__drop", "mcp__afterall__*");
  await save(undefined, "other words");
  const workspace = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'elsewhere', 'elsewhere')",
    [workspace],
  );
  const elsewhere = await register("after", ["drop"], workspace);
  const blocks = { drop: "block", keep: "allow" } as const;
  const first = await register("after", ["drop", "keep"]);
  expect(await asEarlierRead(first)).toEqual(blocks);
  await client.query(
    "UPDATE workspace_mcp_servers SET deleted_at = now(), deleted_by = $2 WHERE id = $1",
    [first, idOf(owner)],
  );
  const again = await register("after", ["drop", "keep"]);
  const whole = await register("afterall", ["one"]);
  await relist(whole, ["one", "two"]);
  expect(await asEarlierRead(again)).toEqual(blocks);
  expect(await asEarlierRead(whole)).toEqual({ one: "block", two: "block" });
  expect(await screen(again)).toEqual(blocks);
  expect(await screen(whole)).toEqual({ one: "block", two: "block" });
  expect(
    (
      await client.query(
        "SELECT 1 FROM agent_mcp_server_settings WHERE server_id = $1",
        [elsewhere],
      )
    ).rows,
  ).toEqual([]);
});

test("[보안] of a server denied whole, v0.10.0 and v0.8.0 read as allowed what a person opened and no tool it lists later", async () => {
  const id = await register("few", ["one", "two"]);
  await denying("read-few", "mcp__few__*");
  await chosen(id, { one: "allow" }, { one: "block" });
  // By name as well, for the releases that read nothing else.
  expect(await rowOf(id)).toEqual({
    blocked_tools: ["two"],
    only_tools: ["one"],
  });
  await save(undefined, "other words");
  await relist(id, ["one", "two", "later"]);
  const now = { one: "allow", two: "block", later: "block" } as const;
  expect(await asEarlierRead(id)).toEqual(now);
  expect(await screen(id)).toEqual(now);

  await listedTo(id, `agent:${agentId}`, ["one", "own"]);
  expect(await asEarlierRead(id)).toEqual({ ...now, own: "block" });

  // A person blocks one and opens another there; then the list grows again.
  await savedByEarlier(id, ["one", "later", "own"]);
  await relist(id, ["one", "two", "later", "newest"]);
  const after = {
    one: "block",
    two: "allow",
    later: "block",
    own: "block",
    newest: "block",
  } as const;
  expect(await asEarlierRead(id)).toEqual(after);
  expect(await screen(id)).toEqual(after);
  await save(undefined, "words after the upgrade");
  await relist(id, ["one", "two", "later", "newest", "last"]);
  expect(await asEarlierRead(id)).toEqual({ ...after, last: "block" });
  expect(await screen(id)).toEqual({ ...after, last: "block" });

  // With every tool opened there, one listed later is still none of them.
  await savedByEarlier(id, []);
  await relist(id, ["one", "two", "later", "newest", "last", "one_more"]);
  const opened_ = {
    one: "allow",
    two: "allow",
    later: "allow",
    own: "allow",
    newest: "allow",
    last: "allow",
    one_more: "block",
  } as const;
  expect(await asEarlierRead(id)).toEqual(opened_);
  expect(await screen(id)).toEqual(opened_);
});

/** As v0.11.0 reads them: blocked by name in the agent's row of this release. */
const asV0110Read = async (id: string) =>
  Object.fromEntries(
    (
      await client.query<{ tool: string; permission: string }>(
        `SELECT t ->> 'name' AS tool, CASE WHEN t ->> 'name' = ANY (coalesce(m.blocked_tools, '{}'))
             OR EXISTS (
               SELECT 1 FROM unnest(ARRAY[t ->> 'name', '*']) AS n
               WHERE r.policy_pins #>> ARRAY['tools', 'per_tool', 'mcp__' || s.name || '__' || n] = 'deny'
                 OR r.runtime_config_snapshot -> 'mcp_deny' ? ('mcp__' || s.name || '__' || n))
             OR coalesce(s.tool_choices ->> (t ->> 'name'), CASE s.tool_default WHEN 'allow_all' THEN 'allow' END, 'block') <> 'allow'
             OR s.tools_off ? (t ->> 'name')
           THEN 'block' ELSE 'allow' END AS permission
         FROM workspace_mcp_servers AS s
         CROSS JOIN jsonb_array_elements(s.tools) AS t
         JOIN agents AS a ON a.id = $1
         JOIN agent_releases AS r ON r.id = a.active_release_id
         LEFT JOIN agent_mcp_server_settings AS m ON m.agent_id = a.id AND m.server_id = s.id
         WHERE s.id = $2`,
        [agentId, id],
      )
    ).rows.map(({ tool, permission }) => [tool, permission]),
  );
/** A person's save of the agent's blocks of a server, as v0.11.0 writes it. */
const savedByV0110 = (id: string, blocked: readonly string[]) =>
  client.query(
    `INSERT INTO agent_mcp_server_settings (agent_id, workspace_id, server_id, blocked_tools, blocked_by_user_id, blocked_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (agent_id, server_id) DO UPDATE SET blocked_tools = excluded.blocked_tools, blocked_by_user_id = excluded.blocked_by_user_id, blocked_at = excluded.blocked_at`,
    [agentId, workspaceId, id, blocked, idOf(owner)],
  );

/** One server's tools `one` and `two`, as they stood before going back. */
const BEFORE_V0110: [string, (name: string, id: string) => Promise<unknown>][] =
  [
    ["allowed", async () => {}],
    [
      "always asked about",
      (_, id) => chosen(id, { one: "ask" }, { one: "allow" }),
    ],
    [
      "always asked about among the few opened",
      async (name, id) => {
        await denying(name, `mcp__${name}__*`);
        await chosen(id, { one: "ask" }, { one: "block" });
      },
    ],
    ["denied by name", (name) => denying(name, `mcp__${name}__one`)],
    ["denied whole", (name) => denying(name, `mcp__${name}__*`)],
    [
      "one of the few opened",
      async (name, id) => {
        await denying(name, `mcp__${name}__*`);
        await chosen(id, { one: "allow" }, { one: "block" });
      },
    ],
  ];

test.each(BEFORE_V0110)(
  "[보안] a tool a person blocks on v0.11.0 is blocked on this release again, %s before",
  async (_, before) => {
    for (const how of ["at once", "opened first"]) {
      const name = `back-${randomUUID().slice(0, 8)}`;
      const id = await register(name, ["one", "two"]);
      await before(name, id);
      await save(undefined, `${name} other words`);
      // Already blocked there, one is blocked by a person once it was opened.
      if ((await asV0110Read(id)).one === "block" && how === "at once")
        continue;
      if (how === "opened first") await savedByV0110(id, ["two"]);
      await savedByV0110(id, ["one", "two"]);
      const blocked = { one: "block", two: "block" } as const;
      expect([how, await asV0110Read(id)]).toEqual([how, blocked]);
      expect([how, await screen(id)]).toEqual([how, blocked]);
    }
  },
);

test("[보안] of the tools always asked about, the one a person opens on v0.11.0 stays open on this release again and the others are asked about", async () => {
  const id = await register("open-asked", ["one", "two", "three"]);
  await denying("open-asked");
  await chosen(id, { one: "ask", two: "ask" }, { one: "allow", two: "allow" });
  expect(await asV0110Read(id)).toEqual({
    one: "block",
    two: "block",
    three: "allow",
  });
  await savedByV0110(id, ["three", "two"]);
  const after = { one: "allow", two: "ask", three: "block" } as const;
  expect(await screen(id)).toEqual(after);
  await save(undefined, "words after the upgrade");
  await relist(id, ["one", "two", "three", "later"]);
  expect(await screen(id)).toEqual({ ...after, later: "allow" });
});

test("[보안] a tool always asked about stays so through every save and list that is not of it", async () => {
  const name = "asks-stay";
  const whole = "asks-stay-few";
  const id = await register(name, ["one", "two", "three"]);
  const few = await register(whole, ["one", "two"]);
  await denying(name, `mcp__${whole}__*`);
  await chosen(id, { one: "ask" }, { one: "allow" });
  await chosen(few, { one: "ask" }, { one: "block" });
  const asked = async (step: string) =>
    expect([step, (await screen(id)).one, (await screen(few)).one]).toEqual([
      step,
      "ask",
      "ask",
    ]);
  const steps: [string, () => Promise<unknown>][] = [
    ["another blocked", () => chosen(id, { two: "block" }, { two: "allow" })],
    ["another opened", () => chosen(id, { two: "allow" }, { two: "block" })],
    [
      "another of the few",
      () => chosen(few, { two: "allow" }, { two: "block" }),
    ],
    [
      "a card that blocks another",
      () =>
        save(
          {
            per_tool: {
              [`mcp__${name}__one`]: "ask",
              [`mcp__${name}__two`]: "block",
              [`mcp__${whole}__one`]: "ask",
            },
          },
          "with a card",
        ),
    ],
    [
      "settings that deny another",
      async () => {
        await deny(await settingsNow(), `mcp__${name}__three`);
        await save(undefined, "past the tools' own rules");
      },
    ],
    [
      "a settings file that denies another",
      async () => {
        await denyIn(await settingsNow(), {
          denied: [],
          inConfig: [`mcp__${whole}__two`],
        });
        await save(undefined, "past the file");
      },
    ],
    [
      "a list with one more",
      async () => {
        await relist(id, ["one", "two", "three", "later"]);
        await relist(few, ["one", "two", "later"]);
      },
    ],
    [
      "a list without it, then with it",
      async () => {
        for (const tools of [["two"], ["one", "two", "newest"]]) {
          await relist(id, tools);
          await relist(few, tools);
        }
      },
    ],
    [
      "an account's own list",
      async () => {
        for (const of of [id, few]) {
          await listedTo(of, `agent:${agentId}`, ["one", "own"]);
        }
      },
    ],
  ];
  for (const [step, run] of steps) {
    await run();
    await asked(step);
  }
});

test("[보안] a write of the blocked tools alone takes no tool it leaves there from those asked about, in either order", async () => {
  const id = await register("apart", ["one", "two"]);
  await denying("apart");
  const write = (column: "ask_tools" | "blocked_tools", tools: string[]) =>
    client.query(
      `INSERT INTO agent_mcp_server_settings (agent_id, workspace_id, server_id, ${column}) VALUES ($1, $2, $3, $4)
       ON CONFLICT (agent_id, server_id) DO UPDATE SET ${column} = excluded.${column}`,
      [agentId, workspaceId, id, tools],
    );
  for (const order of [
    ["ask_tools", "blocked_tools"],
    ["blocked_tools", "ask_tools"],
  ] as const) {
    await client.query(
      "DELETE FROM agent_mcp_server_settings WHERE server_id = $1",
      [id],
    );
    for (const column of order) await write(column, ["one"]);
    expect([order, await screen(id)]).toEqual([
      order,
      { one: "ask", two: "allow" },
    ]);
    await write("blocked_tools", ["one", "two"]);
    expect(await screen(id)).toEqual({ one: "ask", two: "block" });
  }
});

test.each(["tool rules", "settings file"])(
  "[보안] a tool a person opens on v0.11.0 is blocked on this release again where the agent's %s denied the server whole",
  async (by) => {
    const name = `open-${by.replace(" ", "-")}`;
    const id = await register(name, ["one", "two"]);
    const whole = [`mcp__${name}__*`];
    await denying(name);
    await denyIn(
      await settingsNow(),
      by === "settings file"
        ? { denied: [], inConfig: whole }
        : { denied: whole, inConfig: [] },
    );
    await save(undefined, "other words");
    expect(await asV0110Read(id)).toEqual({ one: "block", two: "block" });
    await savedByV0110(id, ["two"]);
    expect(await asV0110Read(id)).toEqual({ one: "allow", two: "block" });
    expect(await screen(id)).toEqual({ one: "block", two: "block" });
    // A list with a tool more is there what it is here.
    await relist(id, ["one", "two", "later"]);
    const blocked = { one: "block", two: "block", later: "block" } as const;
    expect(await asV0110Read(id)).toEqual(blocked);
    expect(await screen(id)).toEqual(blocked);
  },
);

test("[보안] an agent that may use a few tools of a server keeps to those when other settings deny one more", async () => {
  const id = await register("fewer", ["one", "two"]);
  await denying("few-and-denied", "mcp__fewer__*");
  await chosen(id, { one: "allow" }, { one: "block" });
  await save(undefined, "other words");
  await deny(await settingsNow(), "mcp__fewer__two");
  await chosen(id, { two: "ask" }, { two: "block" });
  await relist(id, ["one", "two", "later"]);
  expect(await screen(id)).toEqual({
    one: "allow",
    two: "ask",
    later: "block",
  });
});

test("[보안] a server or a list is stored with the blocks of it or not at all, and a list with no new name writes none", async () => {
  const id = await register("steady", ["one"]);
  await denying("steady", "mcp__steady__*", "mcp__unwritten__drop");
  await save(undefined, "other words");
  const rows = async () =>
    (
      await client.query(
        `SELECT 'now' AS place, xmin::text, blocked_tools AS blocked FROM agent_mcp_server_settings WHERE server_id = $1
         UNION ALL
         SELECT 'earlier', xmin::text, blocked FROM agent_workspace_mcp_server_tools WHERE server_id = $1`,
        [id],
      )
    ).rows;
  const before = await rows();
  expect(before).toHaveLength(2);
  await relist(id, ["one"], "said otherwise");
  await listedTo(id, `agent:${agentId}`, ["one"]);
  await client.query(
    "SELECT agent_mcp_blocks_from_releases($1, NULL, NULL), agent_mcp_blocks_from_list($2, $3)",
    [workspaceId, id, listOf(["one"])],
  );
  expect(await rows()).toEqual(before);

  await client.exec(`
    CREATE FUNCTION refuse_blocks() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no block written'; END $$;
    CREATE TRIGGER refuse_blocks BEFORE INSERT OR UPDATE ON agent_workspace_mcp_server_tools FOR EACH ROW EXECUTE FUNCTION refuse_blocks();`);
  try {
    for (const write of [
      () => relist(id, ["one", "two"]),
      () => listedTo(id, `agent:${agentId}`, ["one", "two"]),
      () => register("unwritten", ["drop"]),
    ]) {
      await expect(write()).rejects.toThrow("no block written");
    }
  } finally {
    await client.exec("DROP FUNCTION refuse_blocks() CASCADE");
  }
  expect(await asEarlierRead(id)).toEqual({ one: "block" });
  expect(
    (
      await client.query(
        "SELECT 1 FROM workspace_mcp_servers WHERE name = 'unwritten'",
      )
    ).rows,
  ).toEqual([]);
});

test("[보안] a tool set to always ask is blocked once the settings deny it and others are saved", async () => {
  const id = await register("asked", ["one", "two"]);
  await denying("asked-then-denied");
  await chosen(id, { one: "ask", two: "ask" }, { one: "allow", two: "allow" });
  await deny(await settingsNow(), "mcp__asked__one");
  await save(undefined, "other words");
  expect(await screen(id)).toEqual({ one: "block", two: "ask" });
  expect(await asEarlierRead(id)).toEqual({ one: "block", two: "block" });
});

test("[보안] v0.10.0 and v0.8.0 read a tool a settings file denied as blocked after other settings are saved", async () => {
  const id = await register("filed", ["one", "two"]);
  await denying("denied-in-file");
  await denyIn(await settingsNow(), {
    denied: [],
    inConfig: ["mcp__filed__one"],
  });
  await save(undefined, "other words");
  const kept = { one: "block", two: "allow" } as const;
  expect((await rowOf(id))?.blocked_tools).toEqual(["one"]);
  expect(await asEarlierRead(id)).toEqual(kept);
  expect(await screen(id)).toEqual(kept);
});

test("[보안] of a server denied whole, v0.10.0 and v0.8.0 read as blocked what the agent's own account alone was listed before", async () => {
  const id = await register("wholly", ["one"]);
  await denying("listed-first", "mcp__wholly__*");
  await listedTo(id, `agent:${agentId}`, ["one", "own"]);
  await save(undefined, "other words");
  expect(await rowOf(id)).toEqual({
    blocked_tools: ["one", "own"],
    only_tools: [],
  });
  expect(await asEarlierRead(id)).toEqual({ one: "block", own: "block" });
});

test.each(["after", "before"] as const)(
  "[보안] a tool only a person's own account is listed, %s a manager allows another, is blocked for the agent and named to nobody else",
  async (when) => {
    const name = `mine_${when}`;
    const id = await register(name, ["one", "two"]);
    await denying(`own-list-${when}`, `mcp__${name}__*`);
    const list = () =>
      listedTo(id, `user:${idOf(teamMember)}`, ["one", "only_theirs"]);
    if (when === "before") await list();
    await chosen(id, { one: "allow" }, { one: "block" });
    if (when === "after") await list();
    expect(await rowOf(id)).toEqual({
      blocked_tools: ["only_theirs", "two"],
      only_tools: ["one"],
    });
    await chosen(id, { two: "ask" }, { two: "block" });
    await save(undefined, "other words");
    expect(await asEarlierRead(id)).toMatchObject({ only_theirs: "block" });
    await save(
      {
        per_tool: {
          [`mcp__${name}__one`]: "block",
          [`mcp__${name}__two`]: "block",
        },
      },
      "and others",
    );
    const refused = (tool: string) =>
      chosen(id, { [tool]: "block" }, { [tool]: "block" }).then(
        () => "saved",
        (error: unknown) => JSON.stringify(error).replaceAll(tool, "TOOL"),
      );
    expect(await refused("only_theirs")).toBe(await refused("never_listed"));
    const told = JSON.stringify([
      await mcp.list(owner, agentId),
      await agents.getAgent(owner, agentId),
      (await client.query("SELECT * FROM receipts")).rows,
    ]);
    expect(told).toContain(name);
    expect(told).not.toContain("only_theirs");
  },
);
