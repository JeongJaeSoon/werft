import { describe, expect, test } from "bun:test";
import {
  agentWorkspaceMcpServerListSchema,
  apiErrorResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  putAgentWorkspaceMcpServersResponseSchema,
  putAgentWorkspaceMcpToolsResponseSchema,
  REQUEST_BODY_MAX_BYTES,
} from "@werft-ai/contracts";
import {
  type AgentWorkspaceMcpServerRow,
  type AgentWorkspaceMcpStore,
  createAgentWorkspaceMcpService,
  createAuthorizationPolicy,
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

function appWith(more: readonly string[] = []) {
  const known = new Set([TRACKER, WIKI, ...more]);
  const on = new Set<string>([TRACKER]);
  let blocked: string[] = [];
  const rows = (): AgentWorkspaceMcpServerRow[] => [
    {
      serverId: TRACKER,
      name: "tracker",
      on: on.has(TRACKER),
      state: "active",
      connectedBy: { userId: CONNECTOR, displayName: "Ada" },
      toolCount: 2,
      toolDefault: "read_only",
      tools: [
        {
          name: "search_issues",
          readOnly: true,
          workspaceAllowed: true,
          agentBlocked: blocked.includes("search_issues"),
        },
        {
          name: "close_issue",
          readOnly: false,
          workspaceAllowed: false,
          agentBlocked: blocked.includes("close_issue"),
        },
      ],
    },
    {
      serverId: WIKI,
      name: "wiki",
      on: on.has(WIKI),
      state: "none",
      connectedBy: null,
      toolCount: 0,
      toolDefault: "allow_all",
      tools: [],
    },
    ...more.map((serverId, i) => ({
      serverId,
      name: `more${i}`,
      on: on.has(serverId),
      state: "none" as const,
      connectedBy: null,
      toolCount: 0,
      toolDefault: "allow_all" as const,
      tools: [],
    })),
  ];
  const toolPuts: string[][] = [];
  const puts: string[][] = [];
  const store: AgentWorkspaceMcpStore = {
    list: async (_workspaceId, agentId) => (agentId === AGENT ? rows() : null),
    async put(input) {
      if (input.agentId !== AGENT) return { outcome: "not_found" };
      const at = input.serverIds.findIndex((id) => !known.has(id));
      if (at >= 0) return { outcome: "server_unknown", at };
      puts.push([...input.serverIds]);
      const same =
        input.serverIds.length === on.size &&
        input.serverIds.every((id) => on.has(id));
      on.clear();
      for (const id of input.serverIds) on.add(id);
      return {
        outcome: "saved",
        receiptId: same ? null : crypto.randomUUID(),
      };
    },
    async putTools(input) {
      if (input.agentId !== AGENT) return { outcome: "not_found" };
      if (input.serverId !== TRACKER) return { outcome: "server_unknown" };
      const unknown = input.blocked.find(
        (name) => name !== "search_issues" && name !== "close_issue",
      );
      if (unknown !== undefined)
        return { outcome: "tool_unknown", tool: unknown };
      toolPuts.push([...input.blocked]);
      const same = JSON.stringify(blocked) === JSON.stringify(input.blocked);
      blocked = [...input.blocked];
      return {
        outcome: "saved",
        receiptId: same ? null : crypto.randomUUID(),
      };
    },
  };
  const app = createApiApp({
    authMode: "api-key",
    identity,
    keyStore,
    registerRoutes: (router) =>
      registerAgentWorkspaceMcpRoutes(
        router,
        createAgentWorkspaceMcpService({
          authorization: createAuthorizationPolicy({}),
          store,
        }),
      ),
  });
  const call = async (
    method: "GET" | "PUT",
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
      cookie: cookieFor("admin"),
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
          tool_default: "read_only",
          tools: [
            {
              name: "search_issues",
              read_only: true,
              workspace_allowed: true,
              agent_blocked: false,
            },
            {
              name: "close_issue",
              read_only: false,
              workspace_allowed: false,
              agent_blocked: false,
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
          tool_default: "allow_all",
          tools: [],
        },
      ],
    });
    expect(read.text).not.toContain("url");
  });

  test("an admin saves the whole set; the same set again writes no receipt", async () => {
    const { call, puts } = appWith();
    const admin = cookieFor("admin");
    const saved = await call("PUT", serversPath(), {
      cookie: admin,
      body: { server_ids: [WIKI.toUpperCase()] },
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
    const cleared = await call("PUT", serversPath(), {
      cookie: admin,
      body: { server_ids: [] },
    });
    expect(cleared.status).toBe(200);
    expect(puts.at(-1)).toEqual([]);
  });

  test("an admin turns on a ninth server: servers are not counted, all nine are saved and listed on", async () => {
    const more = Array.from({ length: 7 }, () => crypto.randomUUID());
    const { call, puts } = appWith(more);
    const nine = [TRACKER, WIKI, ...more];
    const saved = await call("PUT", serversPath(), {
      cookie: cookieFor("admin"),
      body: { server_ids: nine },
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
    const owner = cookieFor("admin");
    const unknown = await call("PUT", serversPath(), {
      cookie: owner,
      body: { server_ids: [TRACKER, ELSEWHERE] },
    });
    expect(unknown.status).toBe(400);
    expect(reason(unknown.json)).toBe("server_unknown");
    expect(apiErrorResponseSchema.parse(unknown.json).error.details).toEqual(
      expect.objectContaining({ field: "server_ids.1" }),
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
    const owner = cookieFor("admin");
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
  test("an agent manager blocks a tool; the same blocks again write no receipt", async () => {
    const { call, toolPuts } = appWith();
    const admin = cookieFor("admin");
    const saved = await call("PUT", toolsPath(), {
      cookie: admin,
      body: { tool_choices: { search_issues: "block" } },
    });
    expect(saved.status).toBe(200);
    const parsed = putAgentWorkspaceMcpToolsResponseSchema.parse(saved.json);
    expect(parsed.receipt_id).not.toBeNull();
    expect(
      parsed.servers.items[0]?.tools.map((tool) => [
        tool.name,
        tool.agent_blocked,
      ]),
    ).toEqual([
      ["search_issues", true],
      ["close_issue", false],
    ]);
    const again = await call("PUT", toolsPath(), {
      cookie: admin,
      body: { tool_choices: { search_issues: "block" } },
    });
    expect(
      putAgentWorkspaceMcpToolsResponseSchema.parse(again.json).receipt_id,
    ).toBeNull();
    expect(toolPuts).toEqual([["search_issues"], ["search_issues"]]);
  });

  test("allow would widen the workspace's rules: 400 agent_cannot_allow, nothing saved", async () => {
    const { call, toolPuts } = appWith();
    const widened = await call("PUT", toolsPath(), {
      cookie: cookieFor("admin"),
      body: { tool_choices: { close_issue: "allow" } },
    });
    expect(widened.status).toBe(400);
    expect(reason(widened.json)).toBe("agent_cannot_allow");
    expect(apiErrorResponseSchema.parse(widened.json).error.details).toEqual(
      expect.objectContaining({ field: "tool_choices.close_issue" }),
    );
    expect(toolPuts).toEqual([]);
  });

  test("a tool not listed is 400; a server or agent not found is 404; a member or a key is 403", async () => {
    const { call, toolPuts } = appWith();
    const owner = cookieFor("admin");
    const unknown = await call("PUT", toolsPath(), {
      cookie: owner,
      body: { tool_choices: { drop_everything: "block" } },
    });
    expect(unknown.status).toBe(400);
    expect(reason(unknown.json)).toBe("tool_unknown");
    expect(
      (
        await call("PUT", toolsPath(AGENT, ELSEWHERE), {
          cookie: owner,
          body: { tool_choices: {} },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call("PUT", toolsPath(MISSING), {
          cookie: owner,
          body: { tool_choices: {} },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call("PUT", toolsPath(), {
          cookie: cookieFor("member"),
          body: { tool_choices: {} },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call("PUT", toolsPath(), {
          key: true,
          body: { tool_choices: {} },
        })
      ).status,
    ).toBe(403);
    for (const bad of [
      {},
      { tool_choices: { close_issue: "ask" } },
      { tool_choices: {}, extra: 1 },
    ]) {
      expect(
        (await call("PUT", toolsPath(), { cookie: owner, body: bad })).status,
      ).toBe(400);
    }
    const huge = await call("PUT", toolsPath(), {
      cookie: owner,
      body: { tool_choices: {}, pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
    });
    expect(huge.status).toBe(413);
    expect(toolPuts).toEqual([]);
  });
});
