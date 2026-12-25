// A server an import made (`network: 'unchecked'`): nothing uses it until a
// manager connects it here, by the steps registering takes.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  SecretKey,
  SessionServiceError,
  type WorkspaceMcpServerNetwork,
} from "@werft-ai/platform";
import {
  FAKE_MCP_URL,
  type FakeRemoteOptions,
  fakeRemote,
} from "@werft-ai/platform/testing/workspace-mcp";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../../access-control/agent-authority.ts";
import { createDatabaseIdentityReader } from "../../access-control/identity-reader.ts";
import { createPostgresWorkspaceMcpEgressStore } from "../../index.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentReleases,
  agents,
  agentVersions,
  receipts,
  secretValues,
  sessions,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { sessionWorkspaceMcpOf } from "../../sessions/workspace-mcp-egress.ts";
import { fixtureAgent } from "../../testing/fixture-agent.ts";
import { fixtureTeam } from "../../testing/fixture-team.ts";
import { idOf, person } from "../../testing/people.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "../../testing/spec-pins.ts";
import { installDefaultsForNewAgent } from "../bundles/default-installs.ts";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
} from "./agent-workspace-mcp.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";
import { agentsUsingWorkspaceMcp } from "./workspace-mcp-agents.ts";

const fake = () => `fake-${randomBytes(12).toString("hex")}`;

async function refusalOf(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    const details = error.details as { reason_code?: string } | null;
    return details?.reason_code ?? error.code;
  }
  return "answered";
}

describe("an unchecked workspace MCP server", () => {
  let client: PGlite;
  let db: Database;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  const store = () => createPostgresWorkspaceMcpStore(db, key);

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    return { ws, admin: await person(db, ws, "admin") };
  }

  /** The rows an import writes. */
  async function imported(
    ws: string,
    values: Partial<typeof workspaceMcpServers.$inferInsert> = {},
  ) {
    const id = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id,
      workspaceId: ws,
      name: `tracker-${id.slice(0, 8)}`,
      url: FAKE_MCP_URL,
      authKind: "bearer",
      network: "unchecked",
      toolChoices: { search_issues: "allow", gone_tool: "block" },
      ...values,
    });
    await db
      .insert(workspaceMcpConnections)
      .values({ serverId: id, subject: "workspace" });
    return id;
  }

  function services(
    options: FakeRemoteOptions = {},
    judged: WorkspaceMcpServerNetwork | (() => WorkspaceMcpServerNetwork) = {
      network: "public",
    },
  ) {
    const remote = fakeRemote(options);
    const authorization = createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
      agents: createDatabaseAgentAuthority(db),
    });
    const connections = store();
    return {
      remote,
      service: createWorkspaceMcpService({
        authorization,
        store: connections,
        secretStoreOn: true,
        remote: { http: remote.http, allowsUrl: remote.allowsUrl },
        serverUrlProblem: () => null,
        serverNetwork: async () =>
          typeof judged === "function" ? judged() : judged,
        redirectUriFor: (id) =>
          `https://console.example.com/settings/workspace/mcp-servers/${id}/callback`,
      }),
      tab: createAgentWorkspaceMcpService({
        authorization,
        store: createPostgresAgentWorkspaceMcpStore(db),
        connections,
      }),
    };
  }

  const rowOf = async (serverId: string) => {
    const [row] = await db
      .select()
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, serverId));
    if (!row) throw new Error("no row");
    return row;
  };
  const stateOf = async (serverId: string) => {
    const [row] = await db
      .select({ state: workspaceMcpConnections.state })
      .from(workspaceMcpConnections)
      .where(
        and(
          eq(workspaceMcpConnections.serverId, serverId),
          eq(workspaceMcpConnections.subject, "workspace"),
        ),
      );
    return row?.state;
  };
  const secretsOf = async (serverId: string) =>
    (
      await db
        .select({ purpose: secretValues.purpose })
        .from(secretValues)
        .where(like(secretValues.ownerRef, `workspace_mcp:${serverId}:%`))
    ).map((row) => row.purpose);
  const connectReceipts = async (ws: string) =>
    (
      await db
        .select({ result: receipts.result })
        .from(receipts)
        .where(
          and(
            eq(receipts.operation, "connect_workspace_mcp_server"),
            eq(receipts.ownerId, ws),
          ),
        )
    ).map((row) => row.result);

  /** Still unchecked, with nothing kept of the attempt. */
  async function untouched(ws: string, serverId: string) {
    const row = await rowOf(serverId);
    expect(row.network).toBe("unchecked");
    expect(row.deletedAt).toBeNull();
    expect(row.toolsReadAt).toBeNull();
    expect(Object.keys(row.toolChoices).sort()).toEqual([
      "gone_tool",
      "search_issues",
    ]);
    expect(await stateOf(serverId)).toBe("none");
    expect(await secretsOf(serverId)).toEqual([]);
    expect(await connectReceipts(ws)).toEqual([]);
  }

  async function agentWorld() {
    const { ws, admin } = await world();
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId: ws,
      managingTeamId: await fixtureTeam(db, ws),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role: "r",
        instructions: "i",
        model: "m",
        capabilities: { tools: null, mcp: null, forbidden: [] },
      },
      contentSha256: "0".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: { tools: [], mcp: [] },
      policyPins: {},
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 0 })
      .where(eq(agents.id, agentId));
    // Tools as a read would have left them, so only the check keeps it out.
    const serverId = await imported(ws, {
      authKind: "none",
      tools: [{ name: "search_issues", description: null }],
      toolDefault: "allow_all",
      toolChoices: {},
    });
    return { ws, admin, agentId, releaseId, serverId };
  }

  test("an older release cannot connect it: the database takes no connection", async () => {
    const { ws } = await world();
    const serverId = await imported(ws);
    const write = db
      .update(workspaceMcpConnections)
      .set({ state: "active", connectedAt: new Date() })
      .where(eq(workspaceMcpConnections.serverId, serverId))
      .execute();
    await expect(write).rejects.toThrow();
    expect(await stateOf(serverId)).toBe("none");
  });

  test("OAuth metadata may be missing only while it is unchecked", async () => {
    const { ws } = await world();
    const serverId = await imported(ws, { authKind: "oauth" });
    await expect(
      db
        .update(workspaceMcpServers)
        .set({ network: "public" })
        .where(eq(workspaceMcpServers.id, serverId))
        .execute(),
    ).rejects.toThrow();
  });

  test("a session start does not capture it", async () => {
    const { releaseId } = await agentWorld();
    expect(
      await db.transaction((tx) => captureWorkspaceMcpStart(tx, releaseId)),
    ).toBeNull();
  });

  test("the egress proxy does not serve it to a session that names it", async () => {
    const { ws, releaseId, serverId } = await agentWorld();
    const { name } = await rowOf(serverId);
    const snapshot = {
      servers: [{ id: serverId, name, tools: [`mcp__${name}__search_issues`] }],
    };
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/app.git",
      branch: "main",
      ...sessionPinColumns(),
      agentReleaseId: releaseId,
      workspaceMcpStart: snapshot,
    });
    const state = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
      sessionId,
      attemptId: randomUUID(),
      server: name,
    });
    expect(state?.available).toBe(false);
    expect(state?.url).toBeNull();
  });

  test("a snapshot without URLs does not read its URL from the row", async () => {
    const { ws, releaseId, serverId } = await agentWorld();
    const { name } = await rowOf(serverId);
    const snapshot = {
      servers: [{ id: serverId, name, tools: [`mcp__${name}__search_issues`] }],
    };
    expect(
      await sessionWorkspaceMcpOf(db, {
        agentReleaseId: releaseId,
        workspaceId: ws,
        workspaceMcpStart: snapshot,
      }),
    ).toEqual([]);
  });

  test("a new agent starts with it off", async () => {
    const { ws, admin, serverId } = await agentWorld();
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId: ws,
      managingTeamId: await fixtureTeam(db, ws),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "new",
    });
    const installed = await db.transaction((tx) =>
      installDefaultsForNewAgent(tx, {
        workspaceId: ws,
        agentId,
        createdBy: idOf(admin),
      }),
    );
    expect(installed.mcpServersOff).toEqual([serverId]);
  });

  test("no agent is said to use it", async () => {
    const { ws, admin } = await agentWorld();
    expect(await agentsUsingWorkspaceMcp(db, ws, idOf(admin))).toEqual(
      new Map(),
    );
  });

  test("the agent's tab lists it as unchecked, with no connection of its own", async () => {
    const { admin, agentId, serverId } = await agentWorld();
    await db
      .update(workspaceMcpServers)
      .set({ authKind: "bearer" })
      .where(eq(workspaceMcpServers.id, serverId));
    const { items } = await services().tab.list(admin, agentId);
    expect(items[0]?.unchecked).toBe(true);
    expect(items[0]?.agent_connection?.allowed).toBe(false);
  });

  test("the list says it is unchecked, and a person's own list leaves it out", async () => {
    const { ws, admin } = await world();
    await imported(ws);
    const { service } = services();
    expect((await service.list(admin)).items[0]?.unchecked).toBe(true);
    expect((await service.listPersonal(admin)).items).toEqual([]);
  });

  test("the pass for rows from before the network column leaves it", async () => {
    const { ws } = await world();
    const serverId = await imported(ws);
    expect((await store().unjudged()).map((row) => row.serverId)).not.toContain(
      serverId,
    );
    expect(await store().carryOperatorPrivate(ws, serverId)).toEqual({
      outcome: "unchanged",
    });
    expect((await rowOf(serverId)).network).toBe("unchecked");
  });

  const tokenBody = () => ({ token: fake() });
  const doors: [
    string,
    (
      context: ReturnType<typeof services>,
      at: { admin: Caller; agentId: string; serverId: string },
    ) => Promise<unknown>,
  ][] = [
    [
      "the workspace's token",
      ({ service }, at) =>
        service.putBearerToken(at.admin, at.serverId, tokenBody()),
    ],
    [
      "a person's token",
      ({ service }, at) =>
        service.putPersonalBearerToken(at.admin, at.serverId, tokenBody()),
    ],
    [
      "an agent's token",
      ({ service }, at) =>
        service.putAgentBearerToken(
          at.admin,
          at.agentId,
          at.serverId,
          tokenBody(),
        ),
    ],
    [
      "the workspace's sign-in",
      ({ service }, at) => service.startOAuth(at.admin, at.serverId),
    ],
    [
      "a person's sign-in",
      ({ service }, at) => service.startPersonalOAuth(at.admin, at.serverId),
    ],
    [
      "an agent's sign-in",
      ({ service }, at) =>
        service.startAgentOAuth(at.admin, at.agentId, at.serverId),
    ],
    [
      "an OAuth client",
      ({ service }, at) =>
        service.putOAuthClient(at.admin, at.serverId, { client_id: "by-hand" }),
    ],
    [
      "reading its tools",
      ({ service }, at) => service.refreshTools(at.admin, at.serverId),
    ],
    [
      "saving tool rules",
      ({ service }, at) =>
        service.putTools(at.admin, at.serverId, {
          tool_default: "read_only",
          tool_choices: {},
          expected_tool_default: "read_only",
          expected_tool_choices: {},
        }),
    ],
    [
      "changing what it takes",
      ({ service }, at) =>
        service.putAcceptedAuthKinds(at.admin, at.serverId, {
          accepted_auth_kinds: ["bearer", "oauth"],
          expected_accepted_auth_kinds: ["bearer"],
        }),
    ],
  ];
  test.each(doors)("is refused: %s", async (_, call) => {
    const { admin, agentId, serverId } = await agentWorld();
    await db
      .update(workspaceMcpServers)
      .set({ authKind: "bearer", acceptedAuthKinds: ["bearer", "oauth"] })
      .where(eq(workspaceMcpServers.id, serverId));
    const context = services();
    expect(await refusalOf(call(context, { admin, agentId, serverId }))).toBe(
      "connection_unchecked",
    );
    expect(context.remote.requests).toEqual([]);
    expect(await secretsOf(serverId)).toEqual([]);
    expect((await rowOf(serverId)).network).toBe("unchecked");
  });

  test("[connect] a private address waits for the acknowledgement, and nothing is sent", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws);
    const context = services({}, { network: "private" });
    expect(
      await refusalOf(
        context.service.connect(admin, serverId, { token: fake() }),
      ),
    ).toBe("private_address_unacknowledged");
    expect(context.remote.requests).toEqual([]);
    await untouched(ws, serverId);
  });

  test("[connect] an address that may not be called stays unchecked", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws);
    const context = services({}, { problem: "address_not_allowed" });
    expect(
      await refusalOf(
        context.service.connect(admin, serverId, { token: fake() }),
      ),
    ).toBe("address_not_allowed");
    expect(context.remote.requests).toEqual([]);
    await untouched(ws, serverId);
  });

  test("[connect] a token the server refuses leaves it unchecked, the row kept", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws);
    const context = services({ oauth: false, accepted: [fake()] });
    expect(
      await refusalOf(
        context.service.connect(admin, serverId, { token: fake() }),
      ),
    ).not.toBe("answered");
    await untouched(ws, serverId);
  });

  test("[connect] a token server without a token asks for one", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws);
    expect(
      await refusalOf(services().service.connect(admin, serverId, {})),
    ).toBe("token_required");
    await untouched(ws, serverId);
  });

  test("[connect] with its token it is read, and the receipt says how", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws);
    const token = fake();
    const context = services(
      { oauth: false, accepted: [token] },
      { network: "private" },
    );
    const server = await context.service.connect(admin, serverId, {
      token,
      acknowledge_private: true,
    });
    expect(server.unchecked).toBeUndefined();
    expect(server.connection.state).toBe("active");
    const row = await rowOf(serverId);
    expect(row.network).toBe("private");
    expect(row.toolChoices).toEqual({
      gone_tool: "block",
      search_issues: "allow",
    });
    expect(await secretsOf(serverId)).toEqual(["mcp_bearer_token"]);
    expect(await connectReceipts(ws)).toEqual([
      expect.objectContaining({
        network: "private",
        acknowledged_private: true,
      }),
    ]);
    expect(JSON.stringify(await connectReceipts(ws))).not.toContain(token);
    expect(await refusalOf(context.service.connect(admin, serverId, {}))).toBe(
      "already_checked",
    );
  });

  test("[connect] a server with no sign-in ends at the tool reading", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws, { authKind: "none" });
    const context = services({ oauth: false, anonymous: true });
    const server = await context.service.connect(admin, serverId, {});
    expect(server.unchecked).toBeUndefined();
    expect(server.connection.state).toBe("active");
    expect(server.tools.map((tool) => tool.name)).toEqual(["search_issues"]);
  });

  async function signIn(
    context: ReturnType<typeof services>,
    admin: Caller,
    serverId: string,
  ) {
    const started = await context.service.startOAuth(admin, serverId);
    const state = new URL(started.authorization_url).searchParams.get("state");
    return context.service.completeOAuth(admin, serverId, {
      code: fake(),
      state: state ?? "",
      iss: "https://auth.example.com",
    });
  }

  test("[connect] an OAuth server stays unchecked until the sign-in reads its tools", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws, { authKind: "oauth" });
    const context = services();
    const pending = await context.service.connect(admin, serverId, {});
    expect(pending.unchecked).toBe(true);
    expect(pending.oauth).not.toBeNull();
    await untouched(ws, serverId);

    const server = await signIn(context, admin, serverId);
    expect(server.unchecked).toBeUndefined();
    const row = await rowOf(serverId);
    expect(row.network).toBe("public");
    expect(row.oauth).not.toHaveProperty("checked");
    expect(row.toolChoices).toEqual({
      gone_tool: "block",
      search_issues: "allow",
    });
    expect(await connectReceipts(ws)).toEqual([
      expect.objectContaining({ network: "public" }),
    ]);
  });

  test.each([["bearer"], ["none"], ["oauth"]] as const)(
    "[connect] an allow of a tool the server lacks goes with the first whole list, and a block stays: %s",
    async (authKind) => {
      const { ws, admin } = await world();
      const token = fake();
      const words = {
        gone_allow: "allow",
        gone_block: "block",
        search_issues: "allow",
      } as const;
      const kept = { gone_block: "block", search_issues: "allow" } as const;
      const remote: FakeRemoteOptions = {
        oauth: authKind === "oauth",
        anonymous: authKind === "none",
        accepted: [token],
        // More than is read of any server, so the list is cut short.
        toolPages: Array.from({ length: 100 }, () =>
          Array.from({ length: 1000 }, () => ({ name: "bad name!" })),
        ),
      };
      const context = services(remote);
      const connected = async () => {
        const serverId = await imported(ws, { authKind, toolChoices: words });
        await context.service.connect(
          admin,
          serverId,
          authKind === "bearer" ? { token } : {},
        );
        if (authKind === "oauth") await signIn(context, admin, serverId);
        return serverId;
      };

      const cut = await connected();
      expect((await rowOf(cut)).toolsIncomplete).not.toBeNull();
      expect((await rowOf(cut)).toolChoices).toEqual(words);
      expect((await connectReceipts(ws)).at(-1)).not.toHaveProperty(
        "dropped_allows",
      );

      delete remote.toolPages;
      const read = await connected();
      expect((await rowOf(read)).toolChoices).toEqual(kept);
      expect(await connectReceipts(ws)).toContainEqual(
        expect.objectContaining({
          server_id: read,
          dropped_allows: ["gone_allow"],
        }),
      );

      // The one cut short: as any server's, with the save after a whole list.
      await context.service.refreshTools(admin, cut);
      await context.service.putTools(admin, cut, {
        tool_default: "read_only",
        tool_choices: { search_issues: "allow" },
        expected_tool_default: "read_only",
        expected_tool_choices: { search_issues: "allow" },
      });
      expect((await rowOf(cut)).toolChoices).toEqual(kept);
    },
  );

  test("[connect] an address that turned private before the sign-in ended is not connected", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws, { authKind: "oauth" });
    let judged: WorkspaceMcpServerNetwork = { network: "public" };
    const context = services({}, () => judged);
    await context.service.connect(admin, serverId, {});
    const started = await context.service.startOAuth(admin, serverId);
    judged = { network: "private" };
    const sent = context.remote.requests.length;
    expect(
      await refusalOf(
        context.service.completeOAuth(admin, serverId, {
          code: fake(),
          state:
            new URL(started.authorization_url).searchParams.get("state") ?? "",
          iss: "https://auth.example.com",
        }),
      ),
    ).toBe("private_address_unacknowledged");
    expect(context.remote.requests).toHaveLength(sent);
    const row = await rowOf(serverId);
    expect(row.network).toBe("unchecked");
    expect(await stateOf(serverId)).toBe("none");
    expect(await connectReceipts(ws)).toEqual([]);
  });

  test("[connect] an address without its query waits for it, and nothing is sent", async () => {
    const { ws, admin } = await world();
    const url = `${FAKE_MCP_URL}?`;
    const serverId = await imported(ws, { url });
    const context = services();
    expect(
      await refusalOf(
        context.service.connect(admin, serverId, { token: fake() }),
      ),
    ).toBe("address_unfinished");
    expect(context.remote.requests).toEqual([]);
    expect((await rowOf(serverId)).url).toBe(url);
    await untouched(ws, serverId);
  });

  for (const [query, whole] of [
    ["key=a b&site=eu", `${FAKE_MCP_URL}?key=a%20b&site=eu`],
    ["", FAKE_MCP_URL],
  ] as const) {
    test(`[connect] the query ${JSON.stringify(query)} finishes the address of each kind`, async () => {
      const { ws, admin } = await world();
      const token = fake();
      const url = `${FAKE_MCP_URL}?`;
      const byToken = await imported(ws, { url });
      const context = services({ oauth: false, accepted: [token] });
      await context.service.connect(admin, byToken, {
        token,
        url_query: query,
      });
      expect((await rowOf(byToken)).url).toBe(whole);
      expect(new Set(context.remote.requests.map((it) => it.url))).toEqual(
        new Set([whole]),
      );

      const bySignIn = await imported(ws, { url, authKind: "oauth" });
      const signing = services({ resource: { resource: whole } });
      await signing.service.connect(admin, bySignIn, { url_query: query });
      const server = await signIn(signing, admin, bySignIn);
      expect(server.unchecked).toBeUndefined();
      expect(server.url).toBe(whole);
      if (query !== "") {
        expect(JSON.stringify(await connectReceipts(ws))).not.toContain("site");
      }
    });
  }

  test("[connect] a sign-in whose tool reading fails leaves it unchecked", async () => {
    const { ws, admin } = await world();
    const serverId = await imported(ws, { authKind: "oauth" });
    const context = services({
      // Issued, and then not taken by the server.
      token: () => ({
        status: 200,
        json: { access_token: fake(), token_type: "Bearer" },
      }),
    });
    await context.service.connect(admin, serverId, {});
    expect(await refusalOf(signIn(context, admin, serverId))).not.toBe(
      "answered",
    );
    const row = await rowOf(serverId);
    expect(row.network).toBe("unchecked");
    expect(row.toolsReadAt).toBeNull();
    expect(await stateOf(serverId)).toBe("none");
    expect(await secretsOf(serverId)).not.toContain("mcp_access_token");
    expect(await connectReceipts(ws)).toEqual([]);
  });

  test("[connect] a manager only", async () => {
    const { ws } = await world();
    const serverId = await imported(ws);
    const member = await person(db, ws, "member");
    expect(
      await refusalOf(services().service.connect(member, serverId, {})),
    ).not.toBe("answered");
    await untouched(ws, serverId);
  });
});
