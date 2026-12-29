import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, UserId } from "@werft-ai/contracts";
import {
  type Caller,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  SecretKey,
  type WorkspaceMcpSubject,
} from "@werft-ai/platform";
import {
  FAKE_MCP_URL,
  fakeRemote,
} from "@werft-ai/platform/testing/workspace-mcp";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import { workspaceMcpConnections, workspaces } from "../../schema.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import {
  fixtureTeam,
  joinFixtureTeam,
  lowerFixtureTeam,
} from "../../testing/fixture-team.ts";
import { idOf, person } from "../../testing/people.ts";
import {
  activateRelease,
  makeFixtureRelease,
} from "../../testing/spec-pins.ts";
import { createPostgresAgentWorkspaceMcpStore } from "./agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";

const fresh = () => randomBytes(18).toString("base64url");
const read = (name: string) => ({
  name,
  annotations: { readOnlyHint: true },
});

describe("the tools a server lists to each account", () => {
  let client: PGlite;
  let db: Database;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  /** A server that lists other tools to the workspace, to an agent and to two people. */
  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "owner");
    const ada = await person(db, ws, "member");
    const bo = await person(db, ws, "member");
    const agentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: ws,
      managingTeamId: await fixtureTeam(db, ws),
      slug: `agent-${randomUUID().slice(0, 8)}`,
      name: "agent",
    });
    // Open to the workspace: whoever has an agent to use may connect.
    await makeFixtureRelease(db, { workspaceId: ws });
    const shown = new Map<string, unknown[]>();
    const remote = fakeRemote({ toolsOf: (value) => shown.get(value) });
    const account = (...tools: unknown[]) => {
      const value = fresh();
      remote.accepted.add(value);
      shown.set(value, tools);
      return value;
    };
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    });
    const store = createPostgresWorkspaceMcpStore(db, key);
    const service = createWorkspaceMcpService({
      authorization,
      store,
      secretStoreOn: true,
      remote: { http: remote.http, allowsUrl: remote.allowsUrl },
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: () => null,
    });
    const shared = account(read("search"));
    const server = await service.create(admin, {
      name: `tracker-${randomUUID().slice(0, 8)}`,
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: shared,
    });
    const agentTab = createAgentWorkspaceMcpService({
      authorization,
      store: createPostgresAgentWorkspaceMcpStore(db),
      connections: store,
    });
    return {
      ws,
      admin,
      ada,
      bo,
      agentId,
      store,
      service,
      server,
      account,
      shown,
      remote,
      agentTab,
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const personOf = (caller: Caller): WorkspaceMcpSubject => ({
    kind: "user",
    userId: idOf(caller) as UserId,
  });
  const agentOf = (agentId: string): WorkspaceMcpSubject => ({
    kind: "agent",
    agentId: agentId as AgentId,
  });
  const listOf = async (at: World, subject?: WorkspaceMcpSubject) => {
    const record = await at.store.get(at.ws, at.server.id, subject);
    return subject === undefined
      ? record?.tools.map((tool) => tool.name)
      : (record?.connection.toolList?.tools.map((tool) => tool.name) ?? null);
  };

  test("connecting reads the account's own list, and no other account's changes", async () => {
    const at = await world();
    const ada = await at.service.putPersonalBearerToken(at.ada, at.server.id, {
      token: at.account(read("search"), { name: "my_drafts" }),
    });
    await at.service.putPersonalBearerToken(at.bo, at.server.id, {
      token: at.account(),
    });
    await at.service.putAgentBearerToken(at.admin, at.agentId, at.server.id, {
      token: at.account({ name: "file_report" }),
    });

    expect(ada.tool_count).toBe(2);
    expect(await listOf(at, personOf(at.ada))).toEqual(["search", "my_drafts"]);
    expect(await listOf(at, personOf(at.bo))).toEqual([]);
    expect(await listOf(at, personOf(at.admin))).toBe(null);
    expect(await listOf(at, agentOf(at.agentId))).toEqual(["file_report"]);
    expect(await listOf(at)).toEqual(["search"]);
  });

  test("a person's tools are in no answer but how many there are, in their own", async () => {
    const at = await world();
    await at.service.putPersonalBearerToken(at.ada, at.server.id, {
      token: at.account({ name: "my_drafts" }),
    });

    const answers = [
      await at.service.list(at.admin),
      await at.service.listPersonal(at.bo),
      await at.service.listPersonal(at.ada),
      await at.agentTab.list(at.admin, at.agentId),
    ];
    expect(JSON.stringify(answers)).not.toContain("my_drafts");
    const counts = async (caller: Caller) =>
      (await at.service.listPersonal(caller)).items.map(
        (item) => item.tool_count,
      );
    expect(await counts(at.ada)).toEqual([1]);
    expect(await counts(at.bo)).toEqual([null]);
  });

  test("a tool only an agent's own account is listed is named to who manages the workspace or that agent alone, who may set rules for it", async () => {
    const at = await world();
    const lead = await person(db, at.ws, "member");
    await joinFixtureTeam(db, at.ws, idOf(lead));
    await at.service.putAgentBearerToken(at.admin, at.agentId, at.server.id, {
      token: at.account(read("search"), { name: "file_report" }),
    });
    const inWorkspace = async (caller: Caller) =>
      (await at.service.list(caller)).items[0]?.tools.find(
        (tool) => tool.name === "file_report",
      );
    const onTab = async (caller: Caller, agentId = at.agentId) =>
      (await at.agentTab.list(caller, agentId)).items[0]?.tools.find(
        (tool) => tool.name === "file_report",
      );

    expect(await inWorkspace(at.admin)).toMatchObject({
      read_only: false,
      choice: null,
      allowed: false,
      agent_account_only: true,
    });
    await expect(inWorkspace(at.ada)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const other = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: at.ws,
      managingTeamId: await fixtureTeam(db, at.ws),
      slug: `agent-${randomUUID().slice(0, 8)}`,
      name: "other",
    });
    expect(await onTab(at.admin, other)).toBeUndefined();

    await at.service.putTools(at.admin, at.server.id, {
      tool_default: "read_only",
      tool_choices: { file_report: "allow" },
      expected_tool_default: "read_only",
      expected_tool_choices: {},
    });
    expect(await inWorkspace(at.admin)).toMatchObject({
      choice: "allow",
      allowed: true,
    });
    expect(await onTab(lead)).toMatchObject({
      workspace_allowed: true,
      agent_blocked: false,
      agent_account_only: true,
    });
    await at.agentTab.putTools(lead, at.agentId, at.server.id, {
      tool_choices: { file_report: "block" },
      expected_tool_choices: {},
    });
    expect(await onTab(lead)).toMatchObject({ agent_blocked: true });
    // A plain member of its team reads the agent's settings and manages none.
    const published = { workspaceId: at.ws, agentId: at.agentId };
    await activateRelease(db, await makeFixtureRelease(db, published));
    await lowerFixtureTeam(db, at.ws);
    expect(await onTab(lead)).toBeUndefined();
    expect((await at.agentTab.list(lead, at.agentId)).items).toHaveLength(1);
  });

  test("no rule names a tool only a person's account is listed", async () => {
    const at = await world();
    await at.service.putPersonalBearerToken(at.ada, at.server.id, {
      token: at.account({ name: "my_drafts" }),
    });
    const tool_choices = { my_drafts: "block" } as const;
    for (const naming of [
      () =>
        at.service.putTools(at.admin, at.server.id, {
          tool_default: "read_only",
          tool_choices,
          expected_tool_default: "read_only",
          expected_tool_choices: {},
        }),
      () =>
        at.agentTab.putTools(at.admin, at.agentId, at.server.id, {
          tool_choices,
          expected_tool_choices: {},
        }),
    ]) {
      await expect(naming()).rejects.toMatchObject({
        details: { reason_code: "tool_unknown" },
      });
    }
  });

  test("the allow of a tool only an agent's account is listed goes once every account's list was read without it", async () => {
    const at = await world();
    const connect = (token: string) =>
      at.service.putAgentBearerToken(at.admin, at.agentId, at.server.id, {
        token,
      });
    const own = at.account(read("search"), { name: "file_report" });
    await connect(own);
    const allow = { file_report: "allow" } as const;
    const save = async (
      search: Record<string, "allow">,
      before: Record<string, "allow">,
    ) => {
      await at.service.putTools(at.admin, at.server.id, {
        tool_default: "read_only",
        tool_choices: search,
        expected_tool_default: "read_only",
        expected_tool_choices: before,
      });
      return (await at.store.get(at.ws, at.server.id))?.toolChoices;
    };
    const dropped = async () =>
      (await at.service.list(at.admin)).items[0]?.tool_allows_dropped;
    expect(await save(allow, {})).toEqual(allow);
    expect(await dropped()).toBeUndefined();

    // One the server refuses: the agent's tools are unread, and not gone.
    await connect(fresh());
    expect(await dropped()).toBeUndefined();
    expect(await save({ search: "allow" }, {})).toEqual({
      ...allow,
      search: "allow",
    });

    await connect(own);
    at.shown.set(own, [read("search")]);
    await at.service.refreshAgentTools(at.admin, at.agentId, at.server.id);
    // A sign-in that no longer holds may list the tool again once renewed.
    const stands = (state: "active" | "needs_reauth") =>
      db
        .update(workspaceMcpConnections)
        .set({
          state,
          reauthReason: state === "needs_reauth" ? "expired" : null,
        })
        .where(eq(workspaceMcpConnections.subject, `agent:${at.agentId}`));
    await stands("needs_reauth");
    expect(await dropped()).toBeUndefined();
    await stands("active");
    expect(await dropped()).toEqual(["file_report"]);
    expect(await save({}, { search: "allow" })).toEqual({});
    expect(await dropped()).toBeUndefined();
  });

  test("disconnecting takes the list away, and connecting anew reads another", async () => {
    const at = await world();
    await at.service.putPersonalBearerToken(at.ada, at.server.id, {
      token: at.account({ name: "my_drafts" }),
    });
    await at.service.disconnectPersonal(at.ada, at.server.id);
    const [row] = await db
      .select({ toolList: workspaceMcpConnections.toolList })
      .from(workspaceMcpConnections)
      .where(
        and(
          eq(workspaceMcpConnections.serverId, at.server.id),
          eq(workspaceMcpConnections.subject, `user:${idOf(at.ada)}`),
        ),
      );
    expect(row).toEqual({ toolList: null });

    // One the server refuses: connected, and nothing it listed before.
    const refused = await at.service.putPersonalBearerToken(
      at.ada,
      at.server.id,
      { token: fresh() },
    );
    expect(refused.tool_count).toBe(null);
  });

  test("a replaced credential's list is not read as the new one's", async () => {
    const at = await world();
    await at.service.putPersonalBearerToken(at.ada, at.server.id, {
      token: at.account({ name: "my_drafts" }),
    });
    const replaced = await at.service.putPersonalBearerToken(
      at.ada,
      at.server.id,
      { token: fresh() },
    );
    expect(replaced.tool_count).toBe(null);
    expect(await listOf(at, personOf(at.ada))).toBe(null);
  });

  test("reading again takes what the account is shown by then", async () => {
    const at = await world();
    const [mine, agents] = [at.account(read("a")), at.account(read("b"))];
    await at.service.putPersonalBearerToken(at.ada, at.server.id, {
      token: mine,
    });
    await at.service.putAgentBearerToken(at.admin, at.agentId, at.server.id, {
      token: agents,
    });
    at.shown.set(mine, [read("a"), read("a2")]);
    at.shown.set(agents, [read("b2")]);

    const again = await at.service.refreshPersonalTools(at.ada, at.server.id);
    await at.service.refreshAgentTools(at.admin, at.agentId, at.server.id);

    expect(again.tool_count).toBe(2);
    expect(await listOf(at, personOf(at.ada))).toEqual(["a", "a2"]);
    expect(await listOf(at, agentOf(at.agentId))).toEqual(["b2"]);
    expect(await listOf(at)).toEqual(["search"]);
  });

  test("at start an agent's connection with no list is read, a person's never", async () => {
    const at = await world();
    await at.service.putPersonalBearerToken(at.ada, at.server.id, {
      token: at.account(read("mine")),
    });
    await at.service.putAgentBearerToken(at.admin, at.agentId, at.server.id, {
      token: at.account(read("agents")),
    });
    // As a release that kept no lists left them.
    await db
      .update(workspaceMcpConnections)
      .set({ toolList: null })
      .where(eq(workspaceMcpConnections.serverId, at.server.id));

    await at.service.readUnreadAgentTools();

    expect(await listOf(at, agentOf(at.agentId))).toEqual(["agents"]);
    expect(await listOf(at, personOf(at.ada))).toBe(null);
    const sent = at.remote.requests.length;
    await at.service.readUnreadAgentTools();
    expect(at.remote.requests).toHaveLength(sent);
  });
});
