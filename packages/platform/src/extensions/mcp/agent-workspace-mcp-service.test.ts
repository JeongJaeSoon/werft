import { describe, expect, test } from "bun:test";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../../access-control/policy.ts";
import { SessionServiceError } from "../../access-control/service-errors.ts";
import type {
  AgentWorkspaceMcpStore,
  PutAgentWorkspaceMcpServersResult,
  PutAgentWorkspaceMcpToolsResult,
} from "../ports/agent-workspace-mcp-store.ts";
import { createAgentWorkspaceMcpService } from "./agent-workspace-mcp-service.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const USER = "019a0000-0000-7000-8000-0000000000d1";
const SERVER = "019a0000-0000-7000-8000-0000000000e1";

const owner = (surface: "web" | "api") =>
  callerFor(
    {
      kind: "user",
      id: USER,
      workspace_id: WORKSPACE,
      role: "owner",
      scopes: ["sessions:read", "sessions:write"],
    },
    { kind: surface },
    crypto.randomUUID(),
  );

type Put = Parameters<AgentWorkspaceMcpStore["put"]>[0];
type PutTools = Parameters<AgentWorkspaceMcpStore["putTools"]>[0];

function serviceWith(
  result: PutAgentWorkspaceMcpServersResult,
  toolsResult: PutAgentWorkspaceMcpToolsResult = {
    outcome: "saved",
    receiptId: null,
  },
) {
  const puts: Put[] = [];
  const toolPuts: PutTools[] = [];
  const store: AgentWorkspaceMcpStore = {
    list: async () => [],
    async put(input) {
      puts.push(input);
      return result;
    },
    async putTools(input) {
      toolPuts.push(input);
      return toolsResult;
    },
  };
  return {
    puts,
    toolPuts,
    service: createAgentWorkspaceMcpService({
      authorization: createAuthorizationPolicy({}),
      store,
      connections: { list: async () => [] },
    }),
  };
}

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    const failure = error as {
      code: string;
      details?: { reason_code?: string; field?: string };
    };
    return `${failure.code}:${failure.details?.reason_code ?? ""}:${failure.details?.field ?? ""}`;
  }
  return "saved";
};

describe("the agent workspace MCP service", () => {
  test("only a signed-in console user saves, and the store gets that person", async () => {
    const { service, puts } = serviceWith({
      outcome: "saved",
      receiptId: null,
    });
    expect(
      await refusal(service.put(owner("api"), AGENT, { server_ids: [] })),
    ).toBe("FORBIDDEN:web_session_required:");
    expect(puts).toHaveLength(0);
    await service.put(owner("web"), AGENT, {
      add_server_ids: [SERVER.toUpperCase()],
    });
    await service.put(owner("web"), AGENT, {
      server_ids: [SERVER.toUpperCase()],
      seen_server_ids: [SERVER.toUpperCase()],
    });
    const by = { workspaceId: WORKSPACE, agentId: AGENT, userId: USER };
    expect(puts).toMatchObject([
      { ...by, change: { add: [SERVER], remove: [] } },
      { ...by, change: { whole: [SERVER] }, seenServerIds: [SERVER] },
    ]);
  });

  test("each store refusal maps to its error", async () => {
    const cases: [PutAgentWorkspaceMcpServersResult, string][] = [
      [
        { outcome: "server_unknown", at: 2 },
        "BAD_REQUEST:server_unknown:server_ids.2",
      ],
      [{ outcome: "list_changed" }, "REVISION_CONFLICT:list_changed:"],
      [{ outcome: "not_found" }, "NOT_FOUND::"],
      [{ outcome: "actor_inactive" }, "FORBIDDEN::"],
      [{ outcome: "outranked" }, "FORBIDDEN:role:"],
    ];
    for (const [result, expected] of cases) {
      const { service } = serviceWith(result);
      expect(
        await refusal(
          service.put(owner("web"), AGENT, { server_ids: [SERVER] }),
        ),
      ).toBe(expected);
    }
  });

  test("an id named twice in any case is refused before the store", async () => {
    const { service, puts } = serviceWith({
      outcome: "saved",
      receiptId: null,
    });
    expect(
      await refusal(
        service.put(owner("web"), AGENT, {
          server_ids: [SERVER, SERVER.toUpperCase()],
        }),
      ),
    ).toBe("BAD_REQUEST:duplicate:server_ids.1");
    expect(puts).toHaveLength(0);
  });

  test("an agent manager may block tools but not allow one: allow is 400 before the store", async () => {
    const { service, toolPuts } = serviceWith({
      outcome: "saved",
      receiptId: null,
    });
    expect(
      await refusal(
        service.putTools(owner("web"), AGENT, SERVER, {
          tool_choices: { search_issues: "block", close_issue: "allow" },
          expected_tool_choices: {},
        }),
      ),
    ).toBe("BAD_REQUEST:agent_cannot_allow:tool_choices.close_issue");
    expect(toolPuts).toHaveLength(0);
    expect(
      await refusal(
        service.putTools(owner("api"), AGENT, SERVER, {
          tool_choices: { close_issue: "block" },
          expected_tool_choices: {},
        }),
      ),
    ).toBe("FORBIDDEN:web_session_required:");
    expect(toolPuts).toHaveLength(0);
    expect(
      await refusal(
        service.putTools(owner("web"), AGENT, SERVER.toUpperCase(), {
          tool_choices: { search_issues: "block", close_issue: "block" },
          expected_tool_choices: { search_issues: "block" },
        }),
      ),
    ).toBe("saved");
    expect(toolPuts).toEqual([
      expect.objectContaining({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        serverId: SERVER,
        blocked: ["close_issue", "search_issues"],
        expectedBlocked: ["search_issues"],
        userId: USER,
      }),
    ]);
  });

  test("each tool store refusal maps to its error", async () => {
    const cases: [PutAgentWorkspaceMcpToolsResult, string][] = [
      [
        { outcome: "tool_unknown", tool: "gone" },
        "BAD_REQUEST:tool_unknown:tool_choices.gone",
      ],
      [{ outcome: "stale" }, "VERSION_MISMATCH::"],
      [{ outcome: "server_unknown" }, "NOT_FOUND::"],
      [{ outcome: "not_found" }, "NOT_FOUND::"],
      [{ outcome: "actor_inactive" }, "FORBIDDEN::"],
      [{ outcome: "outranked" }, "FORBIDDEN:role:"],
    ];
    for (const [result, expected] of cases) {
      const { service } = serviceWith(
        { outcome: "saved", receiptId: null },
        result,
      );
      expect(
        await refusal(
          service.putTools(owner("web"), AGENT, SERVER, {
            tool_choices: { gone: "block" },
            expected_tool_choices: {},
          }),
        ),
      ).toBe(expected);
    }
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT = crypto.randomUUID();

  async function seen(run: Promise<unknown>): Promise<unknown> {
    try {
      return await run;
    } catch (thrown) {
      if (!(thrown instanceof SessionServiceError)) throw thrown;
      return {
        code: thrown.code,
        message: thrown.message,
        status: API_ERROR_DEFINITIONS[thrown.code].status,
        retry: thrown.retry,
        details: thrown.details,
      };
    }
  }

  const error = (
    code: string,
    message: string,
    status: number,
    details: unknown = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );
  const saved = (receiptId: string | null) => ({
    servers: { items: [] },
    receipt_id: receiptId,
  });

  const PUT: [Record<string, unknown>, unknown][] = [
    [{ outcome: "saved", receiptId: RECEIPT }, saved(RECEIPT)],
    [{ outcome: "saved", receiptId: null }, saved(null)],
    [
      { outcome: "server_unknown", at: 2 },
      error("BAD_REQUEST", "server_ids.2: server_unknown", 400, {
        field: "server_ids.2",
        reason_code: "server_unknown",
      }),
    ],
    [{ outcome: "not_found" }, NOT_FOUND],
    [{ outcome: "actor_inactive" }, INACTIVE],
    [{ outcome: "outranked" }, OUTRANKED],
    [{ outcome: "no_such_outcome" }, NOT_FOUND],
    [{ outcome: "toString" }, NOT_FOUND],
    [{ outcome: "constructor" }, NOT_FOUND],
    [{ outcome: "__proto__" }, NOT_FOUND],
  ];
  for (const [result, expected] of PUT) {
    test(`put → ${result.outcome}${result.receiptId === null ? " (null)" : ""}`, async () => {
      const { service } = serviceWith(
        result as unknown as PutAgentWorkspaceMcpServersResult,
      );
      expect(
        await seen(service.put(owner("web"), AGENT, { server_ids: [SERVER] })),
      ).toEqual(expected);
    });
  }

  const PUT_TOOLS: [Record<string, unknown>, unknown][] = [
    [{ outcome: "saved", receiptId: RECEIPT }, saved(RECEIPT)],
    [{ outcome: "saved", receiptId: null }, saved(null)],
    [
      { outcome: "tool_unknown", tool: "gone" },
      error("BAD_REQUEST", "tool_choices.gone: tool_unknown", 400, {
        field: "tool_choices.gone",
        reason_code: "tool_unknown",
      }),
    ],
    [{ outcome: "server_unknown" }, NOT_FOUND],
    [{ outcome: "not_found" }, NOT_FOUND],
    [{ outcome: "actor_inactive" }, INACTIVE],
    [{ outcome: "outranked" }, OUTRANKED],
    [{ outcome: "no_such_outcome" }, NOT_FOUND],
    [{ outcome: "toString" }, NOT_FOUND],
    [{ outcome: "constructor" }, NOT_FOUND],
    [{ outcome: "__proto__" }, NOT_FOUND],
  ];
  for (const [result, expected] of PUT_TOOLS) {
    test(`putTools → ${result.outcome}${result.receiptId === null ? " (null)" : ""}`, async () => {
      const { service } = serviceWith(
        { outcome: "saved", receiptId: null },
        result as unknown as PutAgentWorkspaceMcpToolsResult,
      );
      expect(
        await seen(
          service.putTools(owner("web"), AGENT, SERVER, {
            tool_choices: { gone: "block" },
            expected_tool_choices: {},
          }),
        ),
      ).toEqual(expected);
    });
  }
});
