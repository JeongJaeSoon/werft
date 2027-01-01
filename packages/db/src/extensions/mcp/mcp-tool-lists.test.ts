import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId, UserId } from "@werft-ai/contracts";
import {
  agentMcpToolsShown,
  type Caller,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  SecretKey,
  type WorkspaceMcpSubject,
  workspaceMcpToolBlocker,
} from "@werft-ai/platform";
import {
  FAKE_MCP_URL,
  type FakeRemoteOptions,
  fakeRemote,
} from "@werft-ai/platform/testing/workspace-mcp";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  receipts,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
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
import { cutAgentOwnConnections } from "../api-connections/agent-own-connections.ts";
import { NO_CREDENTIAL_ROUTES } from "../api-connections/requests.ts";
import { createPostgresWerftStatusStore } from "../builtin/status.ts";
import { createPostgresAgentWorkspaceMcpStore } from "./agent-workspace-mcp.ts";
import { listedTo, toolRulesOf } from "./tool-rules.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";
import { noteSeenTools } from "./workspace-mcp-tool-lists.ts";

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

  /** More than is read of any server. */
  const CUT_SHORT = [
    [read("another")],
    ...Array.from({ length: 100 }, () =>
      Array.from({ length: 1000 }, () => ({ name: "bad name!" })),
    ),
  ];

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
    const options: FakeRemoteOptions = {
      toolsOf: (value) =>
        options.toolPages === undefined ? shown.get(value) : undefined,
    };
    const remote = fakeRemote(options);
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
      options,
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

  describe("a disconnected account's tools stay and read as unavailable", () => {
    /** Each tool, `false` where it cannot be used now, on the workspace's page and the agent's. */
    const shownOn = async (at: World) => {
      const [server] = (await at.service.list(at.admin)).items;
      const [row] = (await at.agentTab.list(at.admin, at.agentId)).items;
      const usable = (
        tools: readonly { name: string; unavailable?: true | undefined }[] = [],
      ) =>
        Object.fromEntries(
          tools.map((tool) => [tool.name, tool.unavailable !== true]),
        );
      return { page: usable(server?.tools), tab: usable(row?.tools) };
    };
    const both = (tools: Record<string, boolean>) => ({
      page: tools,
      tab: tools,
    });
    const connectAgent = (at: World, ...tools: unknown[]) =>
      at.service.putAgentBearerToken(at.admin, at.agentId, at.server.id, {
        token: at.account(...tools),
      });

    test("the workspace's account alone", async () => {
      const at = await world();
      expect(await shownOn(at)).toEqual(both({ search: true }));
      await at.service.disconnect(at.admin, at.server.id);
      expect(await shownOn(at)).toEqual(both({ search: false }));
    });

    test("an agent's account alone", async () => {
      const at = await world();
      await db
        .delete(workspaceMcpConnections)
        .where(eq(workspaceMcpConnections.serverId, at.server.id));
      await db
        .update(workspaceMcpServers)
        .set({ tools: [], toolsReadOnly: [] })
        .where(eq(workspaceMcpServers.id, at.server.id));
      await connectAgent(at, { name: "file_report" });
      expect(await shownOn(at)).toEqual(both({ file_report: true }));
      await at.service.disconnectAgent(at.admin, at.agentId, at.server.id);
      expect(await shownOn(at)).toEqual(both({ file_report: false }));
    });

    test("both accounts: only what the one taken out was listed", async () => {
      const at = await world();
      await connectAgent(at, { name: "file_report" });
      expect((await shownOn(at)).page).toEqual({
        search: true,
        file_report: true,
      });
      await at.service.disconnect(at.admin, at.server.id);
      expect(await shownOn(at)).toEqual(
        both({ search: false, file_report: true }),
      );

      const other = await world();
      await connectAgent(other, { name: "file_report" });
      await other.service.disconnectAgent(
        other.admin,
        other.agentId,
        other.server.id,
      );
      expect(await shownOn(other)).toEqual(
        both({ search: true, file_report: false }),
      );
    });

    test("an agent whose own sign-in lapsed is not told it can use the workspace's", async () => {
      const at = await world();
      await connectAgent(at, read("search"), { name: "file_report" });
      await db
        .update(workspaceMcpConnections)
        .set({ state: "needs_reauth", reauthReason: "invalid_grant" })
        .where(
          and(
            eq(workspaceMcpConnections.serverId, at.server.id),
            eq(workspaceMcpConnections.subject, `agent:${at.agentId}`),
          ),
        );
      expect(await shownOn(at)).toEqual({
        page: { search: true, file_report: false },
        tab: { search: false, file_report: false },
      });
    });

    test("connecting again reads the tools anew: one that is gone leaves the list, and every word given for them stays", async () => {
      const at = await world();
      const tool_choices = { search: "allow", close: "block" } as const;
      await at.service.putBearerToken(at.admin, at.server.id, {
        token: at.account(read("search"), read("close"), read("old")),
      });
      await at.service.putTools(at.admin, at.server.id, {
        tool_default: "allow_all",
        tool_choices,
        expected_tool_default: "read_only",
        expected_tool_choices: {},
      });
      await at.agentTab.putTools(at.admin, at.agentId, at.server.id, {
        tool_choices: { search: "block" },
        expected_tool_choices: {},
      });
      await at.service.disconnect(at.admin, at.server.id);
      expect(await shownOn(at)).toEqual(
        both({ search: false, close: false, old: false }),
      );

      await at.service.putBearerToken(at.admin, at.server.id, {
        token: at.account(read("search"), read("close")),
      });
      expect(await shownOn(at)).toEqual(both({ search: true, close: true }));
      expect((await at.store.get(at.ws, at.server.id))?.toolChoices).toEqual(
        tool_choices,
      );
      const [row] = (await at.agentTab.list(at.admin, at.agentId)).items;
      expect(
        row?.tools.filter((tool) => tool.agent_blocked).map(({ name }) => name),
      ).toEqual(["search"]);
    });

    test("what an agent's account was listed is not shown to the team that takes the agent over", async () => {
      const at = await world();
      await connectAgent(at, { name: "file_report" });
      await db.transaction((tx) =>
        cutAgentOwnConnections(
          tx as unknown as Database,
          { workspaceId: at.ws, agentId: at.agentId },
          { secretIds: new Set(), serverIds: new Set() },
        ),
      );
      expect(await shownOn(at)).toEqual(both({ search: true }));
    });

    describe("an agent whose managing team changed is not shown the tools of accounts the team before connected", () => {
      const changeTeam = (at: World) =>
        db.transaction((tx) =>
          cutAgentOwnConnections(
            tx as unknown as Database,
            { workspaceId: at.ws, agentId: at.agentId },
            { secretIds: new Set(), serverIds: new Set() },
          ),
        );
      const own = (at: World) =>
        and(
          eq(workspaceMcpConnections.serverId, at.server.id),
          eq(workspaceMcpConnections.subject, `agent:${at.agentId}`),
        );
      /** As the release before this one does: it leaves the list as it is. */
      const changeTeamBefore = (at: World) =>
        db
          .update(workspaceMcpConnections)
          .set({
            state: "none",
            generation: sql`${workspaceMcpConnections.generation} + 1`,
          })
          .where(own(at));
      // Each way an account is taken out that is no change of team.
      const OUT: Record<string, (at: World) => Promise<unknown>> = {
        disconnecting: (at) =>
          at.service.disconnectAgent(at.admin, at.agentId, at.server.id),
        "turning the agents' accounts off": (at) =>
          at.store.setAcceptedAuthKinds({
            workspaceId: at.ws,
            serverId: at.server.id,
            layers: ["workspace"],
            oauth: null,
            acknowledgeDisconnects: true,
            actorUserId: idOf(at.admin),
            principal: at.admin,
          } as never),
        "another OAuth client": async (at) => {
          await db
            .update(workspaceMcpConnections)
            .set({ authKind: "oauth" })
            .where(own(at));
          await db
            .update(workspaceMcpServers)
            .set({ oauth: {} as never })
            .where(eq(workspaceMcpServers.id, at.server.id));
          const saved = await at.store.setOAuthClient({
            workspaceId: at.ws,
            serverId: at.server.id,
            client: { clientId: "client", registered: false },
            clientSecret: null,
            actorUserId: idOf(at.admin),
            principal: at.admin,
          } as never);
          expect(saved.outcome).toBe("saved");
        },
      };
      const hidden = both({ search: true });
      const kept = both({ search: true, file_report: false });

      test.each(Object.entries(OUT))(
        "%s keeps a connected account's list and brings no hidden one back",
        async (_, out) => {
          const at = await world();
          await connectAgent(at, { name: "file_report" });
          await out(at);
          expect(await shownOn(at)).toEqual(kept);
          // Once more, on what is out already.
          await out(at);
          expect(await shownOn(at)).toEqual(kept);
          await changeTeam(at);
          expect(await shownOn(at)).toEqual(hidden);

          const other = await world();
          await connectAgent(other, { name: "file_report" });
          await changeTeam(other);
          expect(await shownOn(other)).toEqual(hidden);
          await out(other);
          expect(await shownOn(other)).toEqual(hidden);
        },
      );

      test("nor where the release before this one changed the team", async () => {
        const at = await world();
        await connectAgent(at, { name: "file_report" });
        await at.service.disconnectAgent(at.admin, at.agentId, at.server.id);
        expect(await shownOn(at)).toEqual(kept);
        await changeTeamBefore(at);
        expect(await shownOn(at)).toEqual(hidden);
        await at.service.disconnectAgent(at.admin, at.agentId, at.server.id);
        expect(await shownOn(at)).toEqual(hidden);
      });

      test("nor once the new team's account, whose list was never read, is out", async () => {
        const at = await world();
        await connectAgent(at, { name: "file_report" });
        await changeTeam(at);
        // One the server refuses: connected, and its list not read.
        await at.service.putAgentBearerToken(
          at.admin,
          at.agentId,
          at.server.id,
          { token: fresh() },
        );
        await at.service.disconnectAgent(at.admin, at.agentId, at.server.id);
        expect(await shownOn(at)).toEqual(hidden);
      });

      describe("in what reading the tools says", () => {
        const receiptOf = async (at: World) => {
          const rows = await db
            .select({ result: receipts.result })
            .from(receipts)
            .where(
              and(
                eq(receipts.ownerId, at.ws),
                eq(receipts.operation, "read_workspace_mcp_tools"),
              ),
            )
            .orderBy(asc(receipts.createdAt));
          return rows.at(-1)?.result;
        };
        /** Connects with a token the server does not take yet; it then lists `tools`. */
        const connectUnread = async (at: World, ...tools: unknown[]) => {
          const token = at.account(...tools);
          at.remote.accepted.delete(token);
          await at.service.putAgentBearerToken(
            at.admin,
            at.agentId,
            at.server.id,
            { token },
          );
          at.remote.accepted.add(token);
        };
        const readAgain = async (at: World) =>
          (
            await at.service.refreshAgentTools(
              at.admin,
              at.agentId,
              at.server.id,
            )
          ).tool_changes;
        const all = {
          added: ["search", "own_report"],
          now_writes: [],
          now_reads: [],
          removed: [],
        };

        test("of the new team's account all is new, in the answer and the receipt", async () => {
          const at = await world();
          await connectAgent(at, { name: "file_report" });
          await changeTeam(at);
          await connectUnread(at, read("search"), { name: "own_report" });
          // Until it is read, no tool of the account can be used.
          expect((await shownOn(at)).tab).toEqual({ search: false });
          expect(await readAgain(at)).toEqual(all);
          expect(await receiptOf(at)).toMatchObject({
            ...all,
            turned_off: ["own_report"],
          });
        });

        test("of a list read as the new team connects, the receipt names none that was on for the account before", async () => {
          const at = await world();
          await connectAgent(at, { name: "file_report" });
          await db
            .update(workspaceMcpServers)
            .set({ toolsOff: { file_report: "new" } })
            .where(eq(workspaceMcpServers.id, at.server.id));
          await db
            .update(workspaceMcpConnections)
            .set({
              toolList: sql`${workspaceMcpConnections.toolList} || '{"on": ["file_report"]}'`,
            })
            .where(own(at));
          await changeTeam(at);
          await connectAgent(at, read("search"), { name: "own_report" });
          expect(await receiptOf(at)).toMatchObject({
            ...all,
            turned_off: ["own_report"],
          });
        });

        test("of the same team's what is gone is named, past sign-ins that were not read and a disconnect", async () => {
          const at = await world();
          await connectAgent(at, { name: "file_report" });
          await connectUnread(at);
          await at.service.disconnectAgent(at.admin, at.agentId, at.server.id);
          await connectUnread(at);
          await connectUnread(at, { name: "own_report" });
          const gone = {
            ...all,
            added: ["own_report"],
            removed: ["file_report"],
          };
          expect(await readAgain(at)).toEqual(gone);
          expect(await receiptOf(at)).toMatchObject(gone);
        });

        test("of the same team's what is gone is named where the release before signed it in again", async () => {
          const at = await world();
          await connectAgent(at, { name: "file_report" });
          await connectUnread(at, { name: "own_report" });
          // It marks no list as the account's own.
          await db
            .update(workspaceMcpConnections)
            .set({
              toolList: sql`${workspaceMcpConnections.toolList} - 'kept'`,
            })
            .where(own(at));
          expect((await readAgain(at))?.removed).toEqual(["file_report"]);
        });
      });

      describe("where the account there is now is read, and not to the list's end", () => {
        /** Another account, whose list is longer than is read of any server. */
        const connectCutShort = async (at: World) => {
          at.options.toolPages = CUT_SHORT;
          await connectAgent(at);
          delete at.options.toolPages;
        };
        const shows = async (at: World) => {
          const { page, tab } = await shownOn(at);
          return [page.file_report, tab.file_report];
        };

        test("of the new team, connected once and again", async () => {
          const at = await world();
          await connectAgent(at, { name: "file_report" });
          await changeTeam(at);
          await connectCutShort(at);
          expect(await shows(at)).toEqual([undefined, undefined]);
          expect(await listOf(at, agentOf(at.agentId))).toBe(null);
          await connectCutShort(at);
          expect(await shows(at)).toEqual([undefined, undefined]);

          await connectAgent(at, { name: "own_report" });
          expect(await listOf(at, agentOf(at.agentId))).toEqual(["own_report"]);
        });

        test.each([
          ["this release", changeTeam],
          ["the release before", changeTeamBefore],
        ])(
          "of the new team, where the account was out before %s changed it",
          async (_, change) => {
            const at = await world();
            await connectAgent(at, { name: "file_report" });
            await at.service.disconnectAgent(
              at.admin,
              at.agentId,
              at.server.id,
            );
            await change(at);
            await connectCutShort(at);
            expect(await shows(at)).toEqual([undefined, undefined]);
            await at.service.disconnectAgent(
              at.admin,
              at.agentId,
              at.server.id,
            );
            expect(await shownOn(at)).toEqual(hidden);
          },
        );

        test("of the same team the list before stands, signed in again or connected again", async () => {
          const at = await world();
          await connectAgent(at, { name: "file_report" });
          await connectCutShort(at);
          expect(await shows(at)).toEqual([true, true]);
          await at.service.disconnectAgent(at.admin, at.agentId, at.server.id);
          await connectCutShort(at);
          expect(await shows(at)).toEqual([true, true]);
          // One the server refuses, in between.
          await at.service.putAgentBearerToken(
            at.admin,
            at.agentId,
            at.server.id,
            { token: fresh() },
          );
          await connectCutShort(at);
          expect(await shows(at)).toEqual([true, true]);
        });
      });
    });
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

  const write = (name: string) => ({ name });

  /**
   * A connection of each place to one server, by that place's own calls:
   * what it lists, reading it again, and how each tool stands there.
   */
  const PLACES = {
    async workspace(at: World) {
      const [own = ""] = at.shown.keys();
      return {
        subject: "workspace",
        list: (...tools: unknown[]) => at.shown.set(own, tools),
        refresh: async () =>
          (await at.service.refreshTools(at.admin, at.server.id)).tool_changes,
        reconnect: (...tools: unknown[]) =>
          at.service.putBearerToken(at.admin, at.server.id, {
            token: at.account(...tools),
          }),
        unread: async () =>
          (await at.service.list(at.admin)).items[0]?.tools_unread,
      };
    },
    async agent(at: World, first: unknown[] = [read("search")]) {
      const { admin, agentId, server } = at;
      const connect = (token: string) =>
        at.service.putAgentBearerToken(admin, agentId, server.id, { token });
      let own = at.account(...first);
      await connect(own);
      return {
        subject: `agent:${agentId}`,
        list: (...tools: unknown[]) => at.shown.set(own, tools),
        refresh: async () =>
          (await at.service.refreshAgentTools(admin, agentId, server.id))
            .tool_changes,
        reconnect(...tools: unknown[]) {
          own = at.account(...tools);
          return connect(own);
        },
        unread: async () =>
          (await at.agentTab.list(admin, agentId)).items[0]?.agent_connection
            ?.tools_unread,
      };
    },
    async person(at: World) {
      const { ada, server } = at;
      const connect = (token: string) =>
        at.service.putPersonalBearerToken(ada, server.id, { token });
      let own = at.account(read("search"));
      await connect(own);
      return {
        subject: `user:${idOf(ada)}`,
        list: (...tools: unknown[]) => at.shown.set(own, tools),
        refresh: async () =>
          (await at.service.refreshPersonalTools(ada, server.id)).tool_changes,
        reconnect(...tools: unknown[]) {
          own = at.account(...tools);
          return connect(own);
        },
        unread: async () =>
          (await at.service.listPersonal(ada)).items[0]?.tools_unread,
      };
    },
  };
  type Place = Awaited<ReturnType<(typeof PLACES)[keyof typeof PLACES]>>;

  /** The tools a session could call on the place's connection now. */
  const callable = async (at: World, { subject }: Place) => {
    const [row] = await db
      .select({
        server: workspaceMcpServers,
        connection: workspaceMcpConnections,
      })
      .from(workspaceMcpServers)
      .innerJoin(
        workspaceMcpConnections,
        eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
      )
      .where(
        and(
          eq(workspaceMcpServers.id, at.server.id),
          eq(workspaceMcpConnections.subject, subject),
        ),
      );
    if (row === undefined) throw new Error("no such connection");
    const listed =
      subject === "workspace"
        ? row.server
        : listedTo(row.server, row.connection);
    return listed.tools
      .map(({ name }) => name)
      .filter(
        (name) =>
          workspaceMcpToolBlocker(toolRulesOf(listed), name, []) === null,
      );
  };
  const rule = (
    at: World,
    tool_default: "allow_all" | "read_only",
    tool_choices: Record<string, "allow" | "block"> = {},
    before: Record<string, "allow" | "block"> = {},
  ) =>
    at.store.get(at.ws, at.server.id).then((record) =>
      at.service.putTools(at.admin, at.server.id, {
        tool_default,
        tool_choices,
        expected_tool_default:
          record?.toolDefault === "allow_all" ? "allow_all" : "read_only",
        expected_tool_choices: before,
      }),
    );
  const receiptsOf = async (at: World, operation: string) =>
    (
      await db
        .select({ result: receipts.result, actor: receipts.actor })
        .from(receipts)
        .where(
          and(eq(receipts.ownerId, at.ws), eq(receipts.operation, operation)),
        )
        .orderBy(asc(receipts.createdAt))
    ).map(({ result, actor }) => ({ ...(result as object), actor }));

  for (const place of ["workspace", "agent", "person"] as const) {
    describe(`tools that changed since, on the ${place}'s connection`, () => {
      for (const byDefault of ["allow_all", "read_only"] as const) {
        test(`${byDefault}: what the first read finds goes by the default, and a tool found later is off, by a new sign-in too`, async () => {
          const at = await world();
          await rule(at, byDefault);
          const own = await PLACES[place](at);
          expect(await callable(at, own)).toEqual(["search"]);

          own.list(read("search"), read("look"), write("create"));
          expect(await own.refresh()).toEqual({
            added: ["look", "create"],
            now_writes: [],
            now_reads: [],
            removed: [],
          });
          expect(await callable(at, own)).toEqual(["search"]);
          expect(await own.refresh()).toEqual({
            added: [],
            now_writes: [],
            now_reads: [],
            removed: [],
          });
          expect(await callable(at, own)).toEqual(["search"]);

          await own.reconnect(read("search"), read("look"), read("signed_in"));
          expect(await callable(at, own)).toEqual(["search"]);
        });
      }

      test("read_only: a tool whose mark changed either way is off, and one that is gone is told", async () => {
        const at = await world();
        const own = await PLACES[place](at);
        await own.reconnect(read("search"));
        // Read first with these, as a connection from before was.
        await db
          .update(workspaceMcpServers)
          .set({ toolsReadAt: null })
          .where(eq(workspaceMcpServers.id, at.server.id));
        await db
          .update(workspaceMcpConnections)
          .set({ toolList: null })
          .where(eq(workspaceMcpConnections.serverId, at.server.id));
        await own.reconnect(
          read("search"),
          read("tidy"),
          write("peek"),
          read("old"),
        );
        expect(await callable(at, own)).toEqual(["search", "tidy", "old"]);

        const relisted = [read("search"), write("tidy"), read("peek")];
        await own.reconnect(...relisted);
        expect(await callable(at, own)).toEqual(["search"]);
        const [told] = (await receiptsOf(at, "read_workspace_mcp_tools")).slice(
          -1,
        );
        const names = (...list: string[]) =>
          place === "person" ? list.length : list;
        expect(told).toMatchObject({
          server_id: at.server.id,
          added: names(),
          now_writes: names("tidy"),
          now_reads: names("peek"),
          removed: names("old"),
          turned_off: names("peek", "tidy"),
          actor: {
            actor_user_id: idOf(place === "person" ? at.ada : at.admin),
          },
        });
      });

      test("a list cut short says nothing is gone and changes no tool", async () => {
        const at = await world();
        const own = await PLACES[place](at);
        own.list(read("search"), read("look"));
        await own.refresh();
        const receiptsBefore = await receiptsOf(at, "read_workspace_mcp_tools");
        at.options.toolPages = CUT_SHORT;

        expect(await own.refresh()).toEqual({
          added: [],
          now_writes: [],
          now_reads: [],
          removed: [],
          unfinished: true,
        });
        expect(await callable(at, own)).toEqual(["search"]);
        expect(await receiptsOf(at, "read_workspace_mcp_tools")).toEqual(
          receiptsBefore,
        );

        delete at.options.toolPages;
        own.list(read("search"), read("look"), read("another"));
        expect((await own.refresh())?.added).toEqual(["another"]);
        expect(await callable(at, own)).toEqual(["search"]);
      });

      test("what a session was given shows as unread until it is read here or is the same again", async () => {
        const at = await world();
        const own = await PLACES[place](at);
        const [row] = await db
          .select({ generation: workspaceMcpConnections.generation })
          .from(workspaceMcpConnections)
          .where(
            and(
              eq(workspaceMcpConnections.serverId, at.server.id),
              eq(workspaceMcpConnections.subject, own.subject),
            ),
          );
        const given = (tools: [string, boolean][], generation?: number) =>
          noteSeenTools(
            db,
            {
              serverId: at.server.id,
              subject: own.subject,
              generation: generation ?? row?.generation ?? -1,
            },
            "",
            tools,
          );
        const two = { added: 2, now_writes: 0, now_reads: 0, removed: 1 };
        const newer: [string, boolean][] = [
          ["look", true],
          ["create", false],
        ];
        expect(await own.unread()).toBeUndefined();
        await given(newer, 0);
        expect(await own.unread()).toBeUndefined();
        await given(newer);
        expect(await own.unread()).toEqual(two);
        // What an earlier credential was given, told late, takes nothing back.
        await given([["search", true]], 0);
        expect(await own.unread()).toEqual(two);
        // Seen, not read here: it turned nothing on or off.
        expect(await callable(at, own)).toEqual(["search"]);
        await given([["search", true]]);
        expect(await own.unread()).toBeUndefined();

        await given(newer);
        expect(await own.unread()).toEqual(two);
        own.list(read("look"), write("create"));
        await own.refresh();
        expect(await own.unread()).toBeUndefined();
      });
    });
  }

  for (const [byDefault, first] of [
    ["allow_all", ["search", "look", "create"]],
    // What writes needs an owner's word, on a first connection too.
    ["read_only", ["search", "look"]],
  ] as const) {
    test(`${byDefault}: an agent first connected after the tools changed goes by the default for those alone, on each screen as it stands`, async () => {
      const at = await world();
      await rule(at, byDefault);
      const shared = await PLACES.workspace(at);
      const now = [read("search"), read("look"), write("create")];
      shared.list(...now);
      const agents = await PLACES.agent(at, now);
      const offOnTab = async () =>
        (await at.agentTab.list(at.admin, at.agentId)).items[0]?.tools
          .filter(({ off }) => off !== undefined)
          .map(({ name }) => name);
      const offInSettings = async () =>
        (await at.service.list(at.admin)).items[0]?.tools
          .filter(({ off }) => off !== undefined)
          .map(({ name }) => name);
      expect(await callable(at, agents)).toEqual([...first]);
      expect(await offOnTab()).toEqual([]);
      // The workspace's own list is as it was read.
      expect(await callable(at, shared)).toEqual(["search"]);

      expect((await shared.refresh())?.added).toEqual(["look", "create"]);
      expect(await callable(at, agents)).toEqual([...first]);
      expect(await offOnTab()).toEqual([]);
      expect(await offInSettings()).toEqual(["look", "create"]);

      agents.list(...now, read("later"));
      expect((await agents.refresh())?.added).toEqual(["later"]);
      expect(await callable(at, agents)).toEqual([...first]);
      expect(await offOnTab()).toEqual(["later"]);
    });
  }

  test("an allow given for a tool that read goes once it writes, so a later save does not send it back", async () => {
    const at = await world();
    const shared = await PLACES.workspace(at);
    await rule(at, "read_only", { search: "allow" });
    shared.list(write("search"));
    await shared.refresh();
    const [listed] = (await at.service.list(at.admin)).items;
    expect(listed?.tools).toMatchObject([
      { name: "search", choice: null, off: "now_writes", allowed: false },
    ]);
  });

  for (const place of ["workspace", "agent"] as const) {
    test(`disconnecting the ${place}'s connection and connecting it again turns no new tool on`, async () => {
      const at = await world();
      await rule(at, "allow_all");
      const own = await PLACES[place](at);
      await (place === "workspace"
        ? at.service.disconnect(at.admin, at.server.id)
        : at.service.disconnectAgent(at.admin, at.agentId, at.server.id));
      if (place === "agent") {
        expect(await listOf(at, agentOf(at.agentId))).toBe(null);
      }
      expect(await callable(at, own)).toEqual(
        place === "workspace" ? ["search"] : [],
      );
      await own.reconnect(read("search"), read("look"));
      expect(await callable(at, own)).toEqual(["search"]);
    });
  }

  test("an owner turns on what the workspace's and an agent's connection is listed, with who did it kept; no one else does", async () => {
    const at = await world();
    const lead = await person(db, at.ws, "member");
    await joinFixtureTeam(db, at.ws, idOf(lead));
    const shared = await PLACES.workspace(at);
    const agents = await PLACES.agent(at);
    shared.list(read("search"), write("create"));
    agents.list(read("search"), read("report"));
    await shared.refresh();
    await agents.refresh();
    const states = async () =>
      (await at.service.list(at.admin)).items[0]?.tools.map(
        ({ name, off, allowed }) => ({ name, off, allowed }),
      );
    expect(await states()).toEqual([
      { name: "search", off: undefined, allowed: true },
      { name: "create", off: "new", allowed: false },
      { name: "report", off: "new", allowed: false },
    ]);
    const onTab = (await at.agentTab.list(lead, at.agentId)).items[0]?.tools;
    expect(onTab?.find(({ name }) => name === "report")).toMatchObject({
      off: "new",
      workspace_allowed: false,
    });

    const turnOn = { create: "allow", report: "allow" } as const;
    for (const caller of [lead, at.ada]) {
      await expect(
        at.service.putTools(caller, at.server.id, {
          tool_default: "read_only",
          tool_choices: turnOn,
          expected_tool_default: "read_only",
          expected_tool_choices: {},
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    // A save that gives a tool no word leaves it off.
    await rule(at, "allow_all");
    expect(await callable(at, shared)).toEqual(["search"]);

    await rule(at, "allow_all", turnOn);
    expect(await callable(at, shared)).toEqual(["search", "create"]);
    expect(await callable(at, agents)).toEqual(["search", "report"]);
    const [saved] = (await receiptsOf(at, "set_workspace_mcp_tools")).slice(-1);
    expect(saved).toMatchObject({
      before: { tools_off: ["create", "report"] },
      after: { tool_choices: turnOn },
      actor: { actor_user_id: idOf(at.admin) },
    });
    expect(JSON.stringify(saved).match(/tools_off/g)).toHaveLength(1);
  });

  const standingOf = (at: World) =>
    createPostgresWerftStatusStore(db, {
      routesOf: async () => NO_CREDENTIAL_ROUTES,
      minReleaseAgeDays: async () => 7,
      waits: async () => [],
      // Not what connections are read from.
      session: {} as Parameters<
        typeof createPostgresWerftStatusStore
      >[1]["session"],
    }).connections({
      workspaceId: at.ws,
      agentId: at.agentId,
      sessionId: null,
      topicId: randomUUID(),
      alone: null,
      outsiders: false,
      opens: true,
    });

  test("the tools off an agent is told of are those its tab shows, to its managers and to others", async () => {
    const at = await world();
    const published = { workspaceId: at.ws, agentId: at.agentId };
    await activateRelease(db, await makeFixtureRelease(db, published));
    const plain = await person(db, at.ws, "member");
    await joinFixtureTeam(db, at.ws, idOf(plain), "member");
    const common = await PLACES.workspace(at);
    common.list(read("search"), read("look"));
    await common.refresh();
    const own = await PLACES.agent(at);
    own.list(read("search"), read("report"));
    await own.refresh();

    const [server] = (await standingOf(at))?.mcpServers ?? [];
    for (const [caller, manages, names] of [
      [at.admin, true, ["look", "report"]],
      [plain, false, ["look"]],
    ] as const) {
      const tab = (await at.agentTab.list(caller, at.agentId)).items[0];
      const shown = tab?.tools.flatMap(({ name, off }) => (off ? [name] : []));
      expect(shown).toEqual([...names]);
      expect(
        agentMcpToolsShown(server?.toolsOff ?? [], manages).map(
          ({ name }) => name,
        ),
      ).toEqual([...names]);
    }
  });

  test("an agent is told its own tools that are off by name alone, with nothing else the server wrote", async () => {
    const at = await world();
    const published = { workspaceId: at.ws, agentId: at.agentId };
    await activateRelease(db, await makeFixtureRelease(db, published));
    const mark = `mark-${randomUUID()}`;
    const marked = (tool: { name: string }) => ({
      ...tool,
      title: mark,
      description: mark,
      inputSchema: { type: "object", properties: { [mark]: { title: mark } } },
    });
    const shared = await PLACES.workspace(at);
    shared.list(read("search"), marked(write("create")), marked(read("look")));
    await shared.refresh();
    const own = await PLACES.person(at);
    own.list(read("search"), marked(read("my_drafts")));
    await own.refresh();

    const told = async () => {
      const found = await standingOf(at);
      expect(JSON.stringify(found)).not.toContain(mark);
      return found?.mcpServers.map(({ toolsOff }) =>
        toolsOff.map(({ name }) => name),
      );
    };
    expect(await told()).toEqual([["create", "look"]]);

    await rule(at, "read_only", { look: "allow" });
    expect(await told()).toEqual([["create"]]);
    await at.agentTab.putTools(at.admin, at.agentId, at.server.id, {
      tool_choices: { create: "block" },
      expected_tool_choices: {},
    });
    expect(await told()).toEqual([[]]);
  });

  test("a person turns on what is off in their own list alone, as far as the workspace's rules go", async () => {
    const at = await world();
    const own = await PLACES.person(at);
    await at.service.putPersonalBearerToken(at.bo, at.server.id, {
      token: at.account(read("search"), read("drafts")),
    });
    own.list(read("search"), read("drafts"), write("send"));
    await own.refresh();
    const off = async (caller: Caller) =>
      (await at.service.listPersonal(caller)).items[0]?.tools_off;
    expect(await off(at.ada)).toEqual([
      { name: "drafts", reason: "new", can_turn_on: true },
      { name: "send", reason: "new", can_turn_on: false },
    ]);
    expect(await off(at.bo)).toBeUndefined();

    const turnOn = (caller: Caller, ...tools: string[]) =>
      at.service.turnOnPersonalTools(caller, at.server.id, { tools });
    for (const [caller, tool, reason] of [
      [at.ada, "send", "tool_blocked"],
      [at.ada, "search", "tool_unknown"],
      [at.bo, "drafts", "tool_unknown"],
    ] as const) {
      await expect(turnOn(caller, tool)).rejects.toMatchObject({
        details: { reason_code: reason },
      });
    }
    await expect(turnOn(at.admin, "drafts")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(turnOn(at.ada, "drafts", "send")).rejects.toThrow();
    // The write judges again who asks, under its own lock.
    const written = await at.store.turnOnOwnTools({
      principal: at.admin,
      actorUserId: idOf(at.admin),
      subject: { kind: "user", userId: idOf(at.ada) as UserId },
      workspaceId: at.ws,
      serverId: at.server.id,
      tools: ["drafts"],
    });
    expect(written.outcome).toBe("actor_inactive");
    expect(await callable(at, own)).toEqual(["search"]);

    await turnOn(at.ada, "drafts");
    expect(await callable(at, own)).toEqual(["search", "drafts"]);
    const [saved] = (await receiptsOf(at, "set_workspace_mcp_tools")).slice(-1);
    // Who reads it goes by whose it says it is.
    expect(saved).toMatchObject({
      subject: `user:${idOf(at.ada)}`,
      turned_on: 1,
      actor: { actor_user_id: idOf(at.ada) },
    });
    expect(JSON.stringify(saved)).not.toContain("drafts");
  });

  test("a tool an owner turned off for the workspace's list is off in a person's too, for an owner to turn on", async () => {
    const at = await world();
    const shared = await PLACES.workspace(at);
    shared.list(read("search"), read("look"));
    await shared.refresh();
    const own = await PLACES.person(at);
    await own.reconnect(read("search"), read("look"));
    expect(await callable(at, own)).toEqual(["search"]);
    const [item] = (await at.service.listPersonal(at.ada)).items;
    expect(item?.tools_off).toEqual([
      { name: "look", reason: "new", can_turn_on: false },
    ]);
    await rule(at, "read_only", { look: "allow" });
    expect(await callable(at, own)).toEqual(["search", "look"]);
  });

  const settingsOf = async (at: World) =>
    (await at.service.list(at.admin)).items[0];
  const anotherAgent = async (at: World): Promise<World> => ({
    ...at,
    agentId: await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: at.ws,
      managingTeamId: await fixtureTeam(db, at.ws),
      slug: `agent-${randomUUID().slice(0, 8)}`,
      name: "another",
    }),
  });
  /** What takes an agent's connection away, or its sign-in. */
  const GONE = {
    "was disconnected": (at: World) =>
      at.service.disconnectAgent(at.admin, at.agentId, at.server.id),
    "was given a credential the server refuses": (at: World) =>
      at.service.putAgentBearerToken(at.admin, at.agentId, at.server.id, {
        token: fresh(),
      }),
    "moved to another managing team": (at: World) =>
      db.transaction((tx) =>
        cutAgentOwnConnections(
          tx as unknown as Database,
          { workspaceId: at.ws, agentId: at.agentId },
          { secretIds: new Set(), serverIds: new Set() },
        ),
      ),
    async "was of a layer the server stopped taking"(at: World) {
      const layers = async (
        connection_layers: ("workspace" | "agent" | "user")[],
        expected_connection_layers: typeof connection_layers,
      ) =>
        at.service.putConnectionLayers(at.admin, at.server.id, {
          connection_layers,
          expected_connection_layers,
          acknowledge_disconnects: true,
        });
      await layers(["workspace", "user"], ["workspace", "agent", "user"]);
      await layers(["workspace", "agent", "user"], ["workspace", "user"]);
    },
  };

  for (const [how, goes] of Object.entries(GONE)) {
    test(`a tool off stays off, and one listed since is off, for an agent whose connection ${how}, until an owner turns it on`, async () => {
      const at = await world();
      await rule(at, "allow_all");
      const common = await PLACES.workspace(at);
      const own = await PLACES.agent(at);
      own.list(read("search"), write("wipe"));
      await own.refresh();
      expect(await callable(at, own)).toEqual(["search"]);

      await goes(at);
      // Every other account is read meanwhile, and none is listed it.
      await common.refresh();
      await PLACES.agent(await anotherAgent(at));
      await own.reconnect(read("search"), write("wipe"), write("later"));
      expect(await callable(at, own)).toEqual(["search"]);

      await rule(at, "allow_all", { wipe: "allow" });
      expect(await callable(at, own)).toEqual(["search", "wipe"]);
    });
  }

  test("a tool off that leaves the workspace's list stays off for a person still listed it, and an owner may turn it on there", async () => {
    const at = await world();
    await rule(at, "allow_all");
    const common = await PLACES.workspace(at);
    const own = await PLACES.person(at);
    const now = [read("search"), write("wipe")];
    common.list(...now);
    await common.refresh();
    own.list(...now);
    await own.refresh();
    const later = await PLACES.person({ ...at, ada: at.bo });
    common.list(read("search"));
    await common.refresh();
    expect(await callable(at, own)).toEqual(["search"]);
    later.list(...now);
    await later.refresh();
    expect(await callable(at, later)).toEqual(["search"]);

    const settings = await settingsOf(at);
    expect(settings?.tools.map(({ name }) => name)).toEqual(["search"]);
    expect(settings?.unlisted_tools_off).toEqual([
      { name: "wipe", reason: "new" },
    ]);
    await rule(at, "allow_all", { wipe: "allow" });
    for (const one of [own, later]) {
      expect(await callable(at, one)).toEqual(["search", "wipe"]);
    }
    expect((await settingsOf(at))?.unlisted_tools_off).toBeUndefined();
  });

  const EXISTING = {
    workspace: PLACES.workspace,
    person: PLACES.person,
    "another agent": async (at: World) => PLACES.agent(await anotherAgent(at)),
  };
  for (const [place, connected] of Object.entries(EXISTING)) {
    for (const byDefault of ["allow_all", "read_only"] as const) {
      test(`${byDefault}: what an agent is listed on its first connection goes by the default for it alone, and is off on the ${place}'s connection`, async () => {
        const at = await world();
        await rule(at, byDefault);
        const before = await connected(at);
        const now = [read("search"), read("look"), write("wipe")];
        const first =
          byDefault === "allow_all"
            ? ["search", "look", "wipe"]
            : ["search", "look"];
        const own = await PLACES.agent(at, now);
        expect(await callable(at, own)).toEqual(first);

        before.list(...now);
        await before.refresh();
        expect(await callable(at, before)).toEqual(["search"]);
        await own.refresh();
        expect(await callable(at, own)).toEqual(first);

        await rule(at, byDefault, { look: "allow", wipe: "allow" });
        if (place === "person") {
          await at.service.turnOnPersonalTools(at.ada, at.server.id, {
            tools: ["look", "wipe"],
          });
        }
        for (const one of [before, own]) {
          expect(await callable(at, one)).toEqual(["search", "look", "wipe"]);
        }
      });
    }

    test(`a tool that turned to reading is off on the ${place}'s connection, though an agent was first listed it as one that reads`, async () => {
      const at = await world();
      const before = await connected(at);
      await db
        .update(workspaceMcpServers)
        .set({ toolsReadAt: null })
        .where(eq(workspaceMcpServers.id, at.server.id));
      await db
        .update(workspaceMcpConnections)
        .set({ toolList: null })
        .where(eq(workspaceMcpConnections.serverId, at.server.id));
      before.list(read("search"), write("wipe"));
      await before.refresh();
      const now = [read("search"), read("wipe")];
      const own = await PLACES.agent(at, now);
      expect(await callable(at, own)).toEqual(["search", "wipe"]);

      before.list(...now);
      await before.refresh();
      expect(await callable(at, before)).toEqual(["search"]);
      expect(await callable(at, own)).toEqual(["search", "wipe"]);
    });
  }

  for (const place of ["agent", "person"] as const) {
    test(`a tool already on for the ${place} stays on there when the workspace's connection is first listed it, until its own list changes`, async () => {
      const at = await world();
      const common = await PLACES.workspace(at);
      const own = await PLACES[place](at);
      // Read first with these, as a connection from before was.
      await db
        .update(workspaceMcpConnections)
        .set({ toolList: null })
        .where(eq(workspaceMcpConnections.subject, own.subject));
      const now = [read("search"), read("look"), read("peek"), read("tidy")];
      own.list(...now);
      await own.refresh();
      const all = ["search", "look", "peek", "tidy"];
      expect(await callable(at, own)).toEqual(all);

      common.list(...now);
      await common.refresh();
      expect(await callable(at, common)).toEqual(["search"]);
      expect(await callable(at, own)).toEqual(all);
      await own.refresh();
      expect(await callable(at, own)).toEqual(all);
      if (place === "agent") {
        const tab = (await at.agentTab.list(at.admin, at.agentId)).items[0];
        expect(tab?.tools.flatMap(({ off }) => off ?? [])).toEqual([]);
        expect(tab?.tools.every((tool) => tool.workspace_allowed)).toBe(true);
      } else {
        const [mine] = (await at.service.listPersonal(at.ada)).items;
        expect(mine?.tools_off).toBeUndefined();
      }

      // One gone and back, and one that wrote for a while.
      own.list(read("search"), read("look"), write("tidy"));
      await own.refresh();
      own.list(...now);
      await own.refresh();
      expect(await callable(at, own)).toEqual(["search", "look"]);
      // One that writes now is off wherever it was on.
      common.list(read("search"), write("look"));
      await common.refresh();
      expect(await callable(at, own)).toEqual(["search"]);
    });
  }

  for (const [byDefault, was, after] of [
    ["allow_all", ["search", "create"], ["search", "create"]],
    // The marks that release did not keep come with the next read.
    ["read_only", ["create"], ["search", "create"]],
  ] as const) {
    test(`${byDefault}: what a server from an earlier release let through stays on when its tools are read again`, async () => {
      const at = await world();
      const shared = await PLACES.workspace(at);
      const id = randomUUID();
      const kept = [
        { name: "search", description: null },
        { name: "create", description: null },
      ];
      await client.query(
        `INSERT INTO workspace_mcp_servers
           (id, workspace_id, name, url, auth_kind, accepted_auth_kinds, network, tools, tools_read_at, tool_default, tool_choices)
         SELECT $1, workspace_id, 'earlier', url, auth_kind, accepted_auth_kinds, network, $2, now(), $3, '{"create": "allow"}'
         FROM workspace_mcp_servers WHERE id = $4`,
        [id, JSON.stringify(kept), byDefault, at.server.id],
      );
      await db
        .insert(workspaceMcpConnections)
        .values({ serverId: id, subject: "workspace" });
      const earlier = { ...at, server: { ...at.server, id } };
      const on = () => callable(earlier, shared);
      expect(await on()).toEqual([...was]);

      const token = at.account(
        read("search"),
        write("create"),
        read("added_since"),
      );
      await at.service.putBearerToken(at.admin, id, { token });
      expect(await on()).toEqual([...after]);
    });
  }
});
