import { describe, expect, test } from "bun:test";
import {
  agentMcpConnectionResponseSchema,
  agentWorkspaceMcpServerListSchema,
  apiErrorResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  disconnectAgentMcpConnectionResponseSchema,
  putAgentWorkspaceMcpServersResponseSchema,
  putAgentWorkspaceMcpToolsResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  startWorkspaceMcpOAuthResponseSchema,
  type ToolPermission,
} from "@werft-ai/contracts";
import {
  type AgentWorkspaceMcpServerRow,
  type AgentWorkspaceMcpStore,
  changedList,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
  SessionServiceError,
  toolPermissionsRefusal,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../../testing/web-session.ts";
import { recordRouteErrors } from "../../../route-error-coverage.ts";
import { registerAgentWorkspaceMcpRoutes } from "./agent-mcp.ts";

const createApiApp = recordRouteErrors(
  "routes/extensions/mcp/agent-workspace-mcp.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const MISSING = "019a0000-0000-7000-8000-0000000000c9";
const TRACKER = "019a0000-0000-7000-8000-0000000000d1";
const WIKI = "019a0000-0000-7000-8000-0000000000d2";
const ELSEWHERE = "019a0000-0000-7000-8000-0000000000d9";
const CONNECTOR = "019a0000-0000-7000-8000-0000000000e1";

const { cookieFor, identity, keyStore, key: KEY } = fakeWebSessions(WORKSPACE);

type Connections = Parameters<typeof registerAgentWorkspaceMcpRoutes>[2];
type WorkspaceMcpServerRecord = Awaited<
  ReturnType<
    Parameters<typeof createAgentWorkspaceMcpService>[0]["connections"]["list"]
  >
>[number];

function appWith(
  more: readonly string[] = [],
  connections: Partial<Connections> = {},
  agentConnections: readonly WorkspaceMcpServerRecord[] = [],
) {
  const known = new Set([TRACKER, WIKI, ...more]);
  const on = new Set<string>([TRACKER]);
  const workspace: Record<string, ToolPermission> = {
    search_issues: "allow",
    close_issue: "ask",
  };
  let permissions = workspace;
  const rows = (): AgentWorkspaceMcpServerRow[] => [
    {
      serverId: TRACKER,
      name: "tracker",
      on: on.has(TRACKER),
      state: "active",
      connectedBy: { userId: CONNECTOR, displayName: "Ada" },
      toolCount: 2,
      tools: Object.keys(workspace).map((name) => ({
        name,
        description: null,
        readOnly: name === "search_issues",
        permission: permissions[name] ?? "block",
        workspacePermission: workspace[name] ?? "block",
        blockedForAgent: permissions[name] === "block",
        agentAccountOnly: false,
        available: true,
      })),
    },
    {
      serverId: WIKI,
      name: "wiki",
      on: on.has(WIKI),
      state: "none",
      connectedBy: null,
      toolCount: 0,
      tools: [],
    },
    ...more.map((serverId, i) => ({
      serverId,
      name: `more${i}`,
      on: on.has(serverId),
      state: "none" as const,
      connectedBy: null,
      toolCount: 0,
      tools: [],
    })),
  ];
  const toolPuts: unknown[] = [];
  const puts: string[][] = [];
  const store: AgentWorkspaceMcpStore = {
    list: async (_workspaceId, agentId) => (agentId === AGENT ? rows() : null),
    async put(input) {
      if (input.agentId !== AGENT) return { outcome: "not_found" };
      const { change } = input;
      const named = "whole" in change ? change.whole : change.add;
      const at = named.findIndex((id) => !known.has(id));
      if (at >= 0) return { outcome: "server_unknown", at };
      const after = changedList([...on], change);
      if (after === null) return { outcome: "list_changed" };
      puts.push(after);
      const same = after.length === on.size && after.every((id) => on.has(id));
      on.clear();
      for (const id of after) on.add(id);
      return {
        outcome: "saved",
        receiptId: same ? null : crypto.randomUUID(),
      };
    },
    async putTools(input) {
      if (input.agentId !== AGENT) return { outcome: "not_found" };
      if (input.serverId !== TRACKER) return { outcome: "server_unknown" };
      const refusal = toolPermissionsRefusal(
        input,
        new Set(Object.keys(workspace)),
        (name) => permissions[name] ?? "block",
      );
      if (refusal !== null) return refusal;
      if (input.permissions.close_issue === "allow")
        return { outcome: "too_loose", tool: "close_issue" };
      toolPuts.push(input.permissions);
      const before = permissions;
      permissions = { ...before, ...input.permissions };
      const same = JSON.stringify(before) === JSON.stringify(permissions);
      return {
        outcome: "saved",
        receiptId: same ? null : crypto.randomUUID(),
      };
    },
  };
  const app = createApiApp({
    identity,
    keyStore,
    registerRoutes: (router) =>
      registerAgentWorkspaceMcpRoutes(
        router,
        createAgentWorkspaceMcpService({
          authorization: createAuthorizationPolicy({}),
          store,
          connections: { list: async () => [...agentConnections] },
        }),
        connections as Connections,
      ),
  });
  const call = async (
    method: "GET" | "PUT" | "POST",
    path: string,
    request: { cookie?: string; key?: boolean; body?: unknown } = {},
  ) => {
    const response = await app.request(path, {
      method,
      headers: {
        ...(request.cookie ? { Cookie: request.cookie } : {}),
        ...(request.key ? { Authorization: `Bearer ${KEY.plaintext}` } : {}),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
        ...(request.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      ...(request.body === undefined
        ? {}
        : { body: JSON.stringify(request.body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      json: text ? JSON.parse(text) : null,
    };
  };
  return { call, puts, toolPuts };
}

const serversPath = (id = AGENT) => `/v1/agents/${id}/mcp/workspace-servers`;
const reason = (json: unknown) =>
  (
    apiErrorResponseSchema.parse(json).error.details as {
      reason_code?: string;
    } | null
  )?.reason_code;

describe("the agent workspace MCP servers API", () => {
  test("GET lists every workspace server with on, its connection and who connected it", async () => {
    const { call } = appWith();
    const read = await call("GET", serversPath(), {
      cookie: cookieFor("owner"),
    });
    expect(read.status).toBe(200);
    expect(agentWorkspaceMcpServerListSchema.parse(read.json)).toEqual({
      items: [
        {
          server_id: TRACKER,
          name: "tracker",
          on: true,
          state: "active",
          connected_by: { user_id: CONNECTOR, display_name: "Ada" },
          tool_count: 2,
          tools: [
            {
              name: "search_issues",
              description: null,
              read_only: true,
              permission: "allow",
              workspace_permission: "allow",
            },
            {
              name: "close_issue",
              description: null,
              read_only: false,
              permission: "ask",
              workspace_permission: "ask",
            },
          ],
        },
        {
          server_id: WIKI,
          name: "wiki",
          on: false,
          state: "none",
          connected_by: null,
          tool_count: 0,
          tools: [],
        },
      ],
    });
    expect(read.text).not.toContain("url");
  });

  test("an owner turns servers on and off; the same set again writes no receipt, and a whole list that is not the saved one is 409", async () => {
    const { call, puts } = appWith();
    const admin = cookieFor("owner");
    const saved = await call("PUT", serversPath(), {
      cookie: admin,
      body: {
        add_server_ids: [WIKI.toUpperCase()],
        remove_server_ids: [TRACKER],
      },
    });
    expect(saved.status).toBe(200);
    const parsed = putAgentWorkspaceMcpServersResponseSchema.parse(saved.json);
    expect(parsed.receipt_id).not.toBeNull();
    expect(parsed.servers.items.map((row) => [row.name, row.on])).toEqual([
      ["tracker", false],
      ["wiki", true],
    ]);
    expect(puts).toEqual([[WIKI]]);
    const again = await call("PUT", serversPath(), {
      cookie: admin,
      body: { server_ids: [WIKI] },
    });
    expect(
      putAgentWorkspaceMcpServersResponseSchema.parse(again.json).receipt_id,
    ).toBeNull();
    const other = await call("PUT", serversPath(), {
      cookie: admin,
      body: { server_ids: [] },
    });
    expect(other.status).toBe(409);
    expect(reason(other.json)).toBe("list_changed");
    expect(puts.at(-1)).toEqual([WIKI]);
  });

  test("an owner turns on a ninth server: servers are not counted, all nine are saved and listed on", async () => {
    const more = Array.from({ length: 7 }, () => crypto.randomUUID());
    const { call, puts } = appWith(more);
    const nine = [TRACKER, WIKI, ...more];
    const saved = await call("PUT", serversPath(), {
      cookie: cookieFor("owner"),
      body: { add_server_ids: nine },
    });
    expect(saved.status).toBe(200);
    expect(puts).toEqual([nine]);
    const parsed = putAgentWorkspaceMcpServersResponseSchema.parse(saved.json);
    expect(parsed.servers.items.filter((row) => row.on)).toHaveLength(9);
  });

  test("a member outside the agent finds none and cannot save; an API key cannot read or save", async () => {
    const { call, puts } = appWith();
    const member = cookieFor("member");
    expect((await call("GET", serversPath(), { cookie: member })).status).toBe(
      404,
    );
    expect((await call("GET", serversPath(), { key: true })).status).toBe(403);
    expect(
      (
        await call("PUT", serversPath(), {
          cookie: member,
          body: { server_ids: [TRACKER] },
        })
      ).status,
    ).toBe(403);
    const byKey = await call("PUT", serversPath(), {
      key: true,
      body: { server_ids: [TRACKER] },
    });
    expect(byKey.status).toBe(403);
    expect(puts).toEqual([]);
  });

  test("an id outside the workspace or named twice answers 400 with its place", async () => {
    const { call, puts } = appWith();
    const owner = cookieFor("owner");
    const unknown = await call("PUT", serversPath(), {
      cookie: owner,
      body: { add_server_ids: [TRACKER, ELSEWHERE] },
    });
    expect(unknown.status).toBe(400);
    expect(reason(unknown.json)).toBe("server_unknown");
    expect(apiErrorResponseSchema.parse(unknown.json).error.details).toEqual(
      expect.objectContaining({ field: "add_server_ids.1" }),
    );
    const twice = await call("PUT", serversPath(), {
      cookie: owner,
      body: { server_ids: [TRACKER, TRACKER.toUpperCase()] },
    });
    expect(twice.status).toBe(400);
    expect(reason(twice.json)).toBe("duplicate");
    expect(puts).toEqual([]);
  });

  test("an unknown agent is not found; a malformed, too long or huge body is refused", async () => {
    const { call } = appWith();
    const owner = cookieFor("owner");
    expect(
      (await call("GET", serversPath(MISSING), { cookie: owner })).status,
    ).toBe(404);
    expect(
      (
        await call("PUT", serversPath(MISSING), {
          cookie: owner,
          body: { server_ids: [] },
        })
      ).status,
    ).toBe(404);
    for (const bad of [
      {},
      { server_ids: "tracker" },
      { server_ids: ["tracker"] },
      { server_ids: [], extra: 1 },
      { server_ids: [], add_server_ids: [] },
      { seen_server_ids: [] },
    ]) {
      expect(
        (await call("PUT", serversPath(), { cookie: owner, body: bad })).status,
      ).toBe(400);
    }
    const huge = await call("PUT", serversPath(), {
      cookie: owner,
      body: { server_ids: [], pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
    });
    expect(huge.status).toBe(413);
  });
});

const toolsPath = (id = AGENT, server = TRACKER) =>
  `/v1/agents/${id}/mcp/workspace-servers/${server}/tools`;

describe("the agent workspace MCP tools API", () => {
  const BLOCK_SEARCH = {
    permissions: { search_issues: "block" },
    expected_permissions: { search_issues: "allow" },
  };

  test("an agent manager blocks a tool; the same again writes no receipt, and over another than was read it is 412", async () => {
    const { call, toolPuts } = appWith();
    const admin = cookieFor("owner");
    const saved = await call("PUT", toolsPath(), {
      cookie: admin,
      body: BLOCK_SEARCH,
    });
    expect(saved.status).toBe(200);
    const parsed = putAgentWorkspaceMcpToolsResponseSchema.parse(saved.json);
    expect(parsed.receipt_id).not.toBeNull();
    expect(
      parsed.servers.items[0]?.tools.map((tool) => [
        tool.name,
        tool.permission,
        tool.workspace_permission,
      ]),
    ).toEqual([
      ["search_issues", "block", "allow"],
      ["close_issue", "ask", "ask"],
    ]);
    const again = await call("PUT", toolsPath(), {
      cookie: admin,
      body: {
        permissions: { search_issues: "block" },
        expected_permissions: { search_issues: "block" },
      },
    });
    expect(
      putAgentWorkspaceMcpToolsResponseSchema.parse(again.json).receipt_id,
    ).toBeNull();
    const late = await call("PUT", toolsPath(), {
      cookie: admin,
      body: BLOCK_SEARCH,
    });
    expect(late.status).toBe(412);
    expect(toolPuts).toEqual([
      { search_issues: "block" },
      { search_issues: "block" },
    ]);
  });

  test("one looser than the workspace's: 400 agent_cannot_allow, nothing saved", async () => {
    const { call, toolPuts } = appWith();
    const widened = await call("PUT", toolsPath(), {
      cookie: cookieFor("owner"),
      body: {
        permissions: { close_issue: "allow" },
        expected_permissions: { close_issue: "ask" },
      },
    });
    expect(widened.status).toBe(400);
    expect(reason(widened.json)).toBe("agent_cannot_allow");
    expect(apiErrorResponseSchema.parse(widened.json).error.details).toEqual(
      expect.objectContaining({ field: "permissions.close_issue" }),
    );
    expect(toolPuts).toEqual([]);
  });

  test("a tool not listed is 400; a server or agent not found is 404; a member or a key is 403", async () => {
    const { call, toolPuts } = appWith();
    const owner = cookieFor("owner");
    const unknown = await call("PUT", toolsPath(), {
      cookie: owner,
      body: {
        permissions: { drop_everything: "block" },
        expected_permissions: { drop_everything: "block" },
      },
    });
    expect(unknown.status).toBe(400);
    expect(reason(unknown.json)).toBe("tool_unknown");
    expect(
      (
        await call("PUT", toolsPath(AGENT, ELSEWHERE), {
          cookie: owner,
          body: BLOCK_SEARCH,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call("PUT", toolsPath(MISSING), {
          cookie: owner,
          body: BLOCK_SEARCH,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call("PUT", toolsPath(), {
          cookie: cookieFor("member"),
          body: BLOCK_SEARCH,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call("PUT", toolsPath(), {
          key: true,
          body: BLOCK_SEARCH,
        })
      ).status,
    ).toBe(403);
    for (const body of [
      {},
      { permissions: {}, expected_permissions: {} },
      { permissions: { search_issues: "block" } },
      { ...BLOCK_SEARCH, expected_permissions: { close_issue: "ask" } },
      { ...BLOCK_SEARCH, permissions: { search_issues: "always" } },
      { ...BLOCK_SEARCH, extra: 1 },
    ]) {
      expect(
        (await call("PUT", toolsPath(), { cookie: owner, body })).status,
      ).toBe(400);
    }
    const huge = await call("PUT", toolsPath(), {
      cookie: owner,
      body: { ...BLOCK_SEARCH, pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
    });
    expect(huge.status).toBe(413);
    expect(toolPuts).toEqual([]);
  });
});

const connectionPath = (end: string, id = AGENT, server = TRACKER) =>
  `/v1/agents/${id}/mcp/workspace-servers/${server}/${end}`;

const agentConnected = {
  id: TRACKER,
  url: "https://mcp.example.com/v1/mcp",
  iconVersion: null,
  authKind: "oauth",
  acceptedAuthKinds: ["bearer", "oauth"],
  connectionLayers: ["workspace", "agent"],
  bearerLast4: "ab12",
  connection: {
    state: "active",
    authKind: "bearer",
    reauthReason: null,
    connectedBy: { userId: CONNECTOR, displayName: "Ada" },
    connectedAt: new Date("2026-12-01T00:00:00.000Z"),
    account: null,
  },
} as unknown as WorkspaceMcpServerRecord;

describe("the agent's own MCP connection API", () => {
  test("a token goes to the writer with the agent and the server; the answer is the agent's tab, with no token", async () => {
    const token = crypto.randomUUID();
    const written: unknown[][] = [];
    const { call } = appWith(
      [],
      {
        async putAgentBearerToken(_caller, agentId, serverId, body) {
          written.push([agentId, serverId, body.token]);
        },
      },
      [agentConnected],
    );
    const saved = await call("PUT", connectionPath("token"), {
      cookie: cookieFor("owner"),
      body: { token },
    });
    expect(saved.status).toBe(200);
    expect(written).toEqual([[AGENT, TRACKER, token]]);
    const items = agentMcpConnectionResponseSchema.parse(saved.json).servers
      .items;
    expect(items.map((item) => item.agent_connection)).toEqual([
      {
        allowed: true,
        workspace_allowed: true,
        accepted_auth_kinds: ["bearer", "oauth"],
        auth_kind: "bearer",
        bearer_last4: "ab12",
        state: "active",
        reauth_reason: null,
        connected_by: { user_id: CONNECTOR, display_name: "Ada" },
        connected_at: "2026-12-01T00:00:00.000Z",
        sign_in_ready: true,
        tool_count: null,
      },
      undefined,
    ]);
    expect(saved.text).not.toContain(token);
  });

  test("reading the tools again answers what changed on that server's agent connection alone", async () => {
    const tool_changes = {
      added: ["export_issues"],
      now_writes: [],
      now_reads: [],
      removed: ["old_search"],
    };
    const { call } = appWith(
      [],
      { refreshAgentTools: async () => ({ tool_changes }) },
      [agentConnected, { ...agentConnected, id: WIKI }],
    );
    const read = await call("POST", connectionPath("tools/refresh"), {
      cookie: cookieFor("owner"),
    });
    expect(read.status).toBe(200);
    const { items } = agentMcpConnectionResponseSchema.parse(read.json).servers;
    expect(
      items.map((item) => [
        item.server_id,
        item.agent_connection?.tool_changes,
      ]),
    ).toEqual([
      [TRACKER, tool_changes],
      [WIKI, undefined],
    ]);
  });

  test("a service account's key, its folders and what uses it go to the writer with the agent and the server", async () => {
    const seen: unknown[][] = [];
    const { call } = appWith([], {
      async putAgentServiceAccount(_caller, agentId, serverId, body) {
        seen.push(["put", agentId, serverId, body]);
      },
      async listAgentFolders(_caller, agentId, serverId) {
        seen.push(["folders", agentId, serverId]);
        return { folders: ["Desk"], more: false };
      },
      async getAgentImpact(_caller, agentId, serverId) {
        seen.push(["impact", agentId, serverId]);
        return { agents: 1, channels: 2, routines: 3 };
      },
      async agentFolderChoices(_caller, agentId, serverId, named) {
        seen.push(["choices", agentId, serverId, named]);
        return { folders: [], more: false };
      },
      async getAgentDefaultFolder(_caller, agentId, serverId) {
        seen.push(["default", agentId, serverId]);
        return { folder: null };
      },
      async putAgentDefaultFolder(_caller, agentId, serverId, body) {
        seen.push(["set", agentId, serverId, body]);
        return { folder: null, receipt_id: null };
      },
    });
    const cookie = cookieFor("owner");
    const saved = await call("PUT", connectionPath("service-account"), {
      cookie,
      body: { key: "{}" },
    });
    expect(saved.status).toBe(200);
    expect(
      agentMcpConnectionResponseSchema.parse(saved.json).servers.items,
    ).toHaveLength(2);
    expect(
      (await call("GET", connectionPath("folders"), { cookie })).json,
    ).toEqual({ folders: ["Desk"], more: false });
    expect(
      (await call("GET", connectionPath("impact"), { cookie })).json,
    ).toEqual({ agents: 1, channels: 2, routines: 3 });
    const folder = connectionPath("default-folder");
    const body = { folder_id: "sales", expected_folder_id: null };
    for (const [method, path, sent, answer] of [
      [
        "GET",
        `${connectionPath("folder-choices")}?name=sal`,
        undefined,
        { folders: [], more: false },
      ],
      ["GET", folder, undefined, { folder: null }],
      ["PUT", folder, body, { folder: null, receipt_id: null }],
    ] as const) {
      expect((await call(method, path, { cookie, body: sent })).json).toEqual(
        answer,
      );
    }
    expect(seen).toEqual([
      ["put", AGENT, TRACKER, { key: "{}" }],
      ["folders", AGENT, TRACKER],
      ["impact", AGENT, TRACKER],
      ["choices", AGENT, TRACKER, "sal"],
      ["default", AGENT, TRACKER],
      ["set", AGENT, TRACKER, body],
    ]);
  });

  test("start answers where to sign in, complete hands on the code, disconnect says whether the token was revoked", async () => {
    const seen: unknown[][] = [];
    const { call } = appWith([], {
      async startAgentOAuth(_caller, agentId, serverId) {
        seen.push(["start", agentId, serverId]);
        return {
          authorization_url: "https://auth.example.com/authorize?state=s",
          expires_at: "2026-12-01T00:10:00.000Z",
        };
      },
      async completeAgentOAuth(_caller, agentId, serverId, body) {
        seen.push(["complete", agentId, serverId, body]);
      },
      async disconnectAgent(_caller, agentId, serverId) {
        seen.push(["disconnect", agentId, serverId]);
        return true;
      },
    });
    const admin = cookieFor("owner");
    const started = await call("POST", connectionPath("oauth/start"), {
      cookie: admin,
    });
    expect(startWorkspaceMcpOAuthResponseSchema.parse(started.json)).toEqual({
      authorization_url: "https://auth.example.com/authorize?state=s",
      expires_at: "2026-12-01T00:10:00.000Z",
    });
    const completed = await call("POST", connectionPath("oauth/complete"), {
      cookie: admin,
      body: { code: "example-code", state: "s" },
    });
    expect(completed.status).toBe(200);
    expect(
      agentMcpConnectionResponseSchema.parse(completed.json).servers.items,
    ).toHaveLength(2);
    const cut = await call("POST", connectionPath("disconnect"), {
      cookie: admin,
    });
    expect(
      disconnectAgentMcpConnectionResponseSchema.parse(cut.json).revoked,
    ).toBe(true);
    expect(seen).toEqual([
      ["start", AGENT, TRACKER],
      ["complete", AGENT, TRACKER, { code: "example-code", state: "s" }],
      ["disconnect", AGENT, TRACKER],
    ]);
  });

  test("each writer refusal keeps its status; no session is 401; a malformed or huge body or a server id that is no id never reaches the writer", async () => {
    const codes = [
      ["BAD_REQUEST", 400],
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const;
    const requests = [
      ["PUT", "token", { token: crypto.randomUUID() }],
      ["PUT", "service-account", { key: "{}" }],
      ["GET", "folders", undefined],
      ["GET", "impact", undefined],
      ["GET", "folder-choices", undefined],
      ["GET", "default-folder", undefined],
      [
        "PUT",
        "default-folder",
        { folder_id: null, expected_folder_id: "sales" },
      ],
      ["POST", "oauth/start", undefined],
      ["POST", "oauth/complete", { code: "c", state: "s" }],
      ["POST", "tools/refresh", undefined],
      ["POST", "disconnect", undefined],
    ] as const;
    for (const [code, status] of codes) {
      const fail = async (): Promise<never> => {
        throw new SessionServiceError(code, "no");
      };
      const no = () => Promise.reject(new SessionServiceError(code, "no"));
      const { call } = appWith([], {
        putAgentServiceAccount: no,
        listAgentFolders: no,
        getAgentImpact: no,
        agentFolderChoices: no,
        getAgentDefaultFolder: no,
        putAgentDefaultFolder: no,
        putAgentBearerToken: fail,
        startAgentOAuth: fail,
        completeAgentOAuth: fail,
        refreshAgentTools: fail,
        disconnectAgent: fail,
      });
      for (const [method, end, body] of requests) {
        const answered = await call(method, connectionPath(end), {
          cookie: cookieFor("owner"),
          body,
        });
        expect([end, answered.status]).toEqual([end, status]);
        expect(apiErrorResponseSchema.parse(answered.json).error.code).toBe(
          code,
        );
      }
    }

    const { call: late } = appWith([], {
      putAgentDefaultFolder: () =>
        Promise.reject(new SessionServiceError("VERSION_MISMATCH", "no")),
    });
    const overlapped = await late("PUT", connectionPath("default-folder"), {
      cookie: cookieFor("owner"),
      body: { folder_id: null, expected_folder_id: "sales" },
    });
    expect(overlapped.status).toBe(412);

    const reached: string[] = [];
    const { call } = appWith([], {
      async putAgentBearerToken() {
        reached.push("token");
      },
      async startAgentOAuth() {
        reached.push("start");
        throw new Error("unreachable");
      },
      async completeAgentOAuth() {
        reached.push("complete");
      },
      async disconnectAgent() {
        reached.push("disconnect");
        return null;
      },
    });
    for (const [method, end, body] of requests) {
      expect((await call(method, connectionPath(end), { body })).status).toBe(
        401,
      );
    }
    const owner = cookieFor("owner");
    for (const [end, bad] of [
      ["token", {}],
      ["token", { token: crypto.randomUUID(), extra: 1 }],
      ["service-account", { key: "" }],
      ["default-folder", { folder_id: "sales" }],
      ["oauth/complete", { code: "c" }],
    ] as const) {
      const method = end === "oauth/complete" ? "POST" : "PUT";
      expect(
        (await call(method, connectionPath(end), { cookie: owner, body: bad }))
          .status,
      ).toBe(400);
      expect(
        (
          await call(method, connectionPath(end), {
            cookie: owner,
            body: { pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
          })
        ).status,
      ).toBe(413);
    }
    expect(
      (
        await call("PUT", connectionPath("token", AGENT, "tracker"), {
          cookie: owner,
          body: { token: crypto.randomUUID() },
        })
      ).status,
    ).toBe(404);
    expect(reached).toEqual([]);
  });
});
