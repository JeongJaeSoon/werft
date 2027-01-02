import { describe, expect, test } from "bun:test";
import { createMcpConnectionChoice } from "../../access-control/index.ts";
import type {
  WorkspaceMcpEgressStore,
  WorkspaceMcpServerRefusalRecord,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";
import {
  type McpServerRefusalReport,
  mcpServerRefusalRecorder,
  recordWorkspaceMcpServerRefusal,
} from "./mcp-server-refusal.ts";

const SESSION = crypto.randomUUID();
const ATTEMPT = crypto.randomUUID();
const SERVER_ID = crypto.randomUUID();
const OWNER = crypto.randomUUID();

const state: WorkspaceMcpSessionState = {
  ownerId: OWNER,
  workspaceId: OWNER,
  agentId: "agent-1",
  releaseId: "rel-1",
  serverId: SERVER_ID,
  available: true,
  url: "https://linear.example.test/mcp",
  network: "public",
  connection: { state: "active", generation: 4 },
  authKind: "oauth",
  agentConnection: null,
  personConnection: null,
  place: null,
  askedBy: "user",
  askedFromOutside: null,
  tools: ["mcp__linear__create_issue"],
  toolBlocks: {},
  turnId: "3",
  requesterSlackKind: null,
  attemptRequesters: "inside",
  actor: {
    principal: { kind: "user", id: "user-1" },
    actor_user_id: "user-1",
    agent_id: "agent-1",
  },
  routine: null,
  answersIn: ["web"],
};

function storeOf(over: Partial<WorkspaceMcpSessionState> | null = {}) {
  const recorded: Array<{ record: unknown; cap: unknown }> = [];
  const asked: unknown[] = [];
  const store: Pick<WorkspaceMcpEgressStore, "sessionState" | "recordRefusal"> =
    {
      async sessionState(input) {
        asked.push(input);
        return over === null ? null : { ...state, ...over };
      },
      async recordRefusal(record, cap) {
        recorded.push({ record, cap });
        return record.id;
      },
    };
  const connections = { chosen: createMcpConnectionChoice({}) };
  return { deps: { store, connections }, recorded, asked };
}

const refusal = (
  over: Partial<McpServerRefusalReport> = {},
): McpServerRefusalReport => ({
  server: "linear",
  method: "tools/call",
  tool: "create_issue",
  status: 401,
  ...over,
});

const recordOf = (recorded: Array<{ record: unknown }>, at = 0) =>
  recorded[at]?.record as WorkspaceMcpServerRefusalRecord;

describe("recordWorkspaceMcpServerRefusal", () => {
  test("a 401 and a 403 are each one failed call_mcp receipt on the running turn, naming the server, tool and status", async () => {
    for (const [status, reason, message] of [
      [
        401,
        "mcp_server_unauthorized",
        "The MCP server did not accept the credential sent for it (HTTP 401)",
      ],
      [
        403,
        "mcp_server_forbidden",
        "The MCP server refused the call for the account its credential stands for (HTTP 403)",
      ],
    ] as const) {
      const { deps, recorded, asked } = storeOf();
      const outcome = await recordWorkspaceMcpServerRefusal(
        deps,
        { sessionId: SESSION, attemptId: ATTEMPT },
        refusal({ status }),
      );
      expect(outcome).toBe("recorded");
      expect(asked).toEqual([
        { sessionId: SESSION, attemptId: ATTEMPT, server: "linear" },
      ]);
      expect(recorded).toHaveLength(1);
      // Never under the per-turn cap of Werft's own refusals.
      expect(recorded[0]?.cap).toBeUndefined();
      const record = recordOf(recorded);
      expect(record.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect({ ...record, id: "" }).toEqual({
        id: "",
        code: "CREDENTIAL_UNBOUND",
        ownerId: OWNER,
        sessionId: SESSION,
        turnId: "3",
        status: "failed",
        actor: {
          principal: { kind: "user", id: "user-1" },
          actor_user_id: "user-1",
          agent_id: "agent-1",
        },
        result: {
          attempt_id: ATTEMPT,
          agent_id: "agent-1",
          release_id: "rel-1",
          server_id: "linear",
          workspace_server_id: SERVER_ID,
          connection_generation: 4,
          connection_owner: "workspace",
          connection_auth_kind: "oauth",
          method: "tools/call",
          tool: "create_issue",
          upstream_status: status,
          reason,
        },
        message,
      } as WorkspaceMcpServerRefusalRecord);
      expect(JSON.stringify(record).toLowerCase()).not.toContain("token");
    }
  });

  test("a report that carries a token keeps no word of it in the receipt", async () => {
    const token = crypto.randomUUID();
    const { deps, recorded } = storeOf();
    await mcpServerRefusalRecorder(deps, async () => ({
      sessionId: SESSION,
      attemptId: ATTEMPT,
    }))({ ...refusal(), token });
    expect(recorded).toHaveLength(1);
    const kept = JSON.stringify(recorded);
    expect(kept).not.toContain(token);
    expect(kept.toLowerCase()).not.toContain("token");
  });

  test("without workspace servers, a report is judged for its token and keeps nothing", async () => {
    const token = crypto.randomUUID();
    const authorized: unknown[] = [];
    const outcome = await mcpServerRefusalRecorder(undefined, async (ask) => {
      authorized.push(ask);
      return { sessionId: SESSION, attemptId: ATTEMPT };
    })({ ...refusal(), token });
    expect(outcome).toBe("not_workspace_server");
    expect(authorized).toEqual([{ token, purpose: "mcp" }]);
  });

  test("a server none of the session's workspace servers keeps nothing", async () => {
    const { deps, recorded } = storeOf(null);
    expect(
      await recordWorkspaceMcpServerRefusal(
        deps,
        { sessionId: SESSION, attemptId: ATTEMPT },
        refusal(),
      ),
    ).toBe("not_workspace_server");
    expect(recorded).toEqual([]);
  });

  test("a routine's turn names its routine and run", async () => {
    const routine = {
      routine_id: crypto.randomUUID(),
      routine_run_id: crypto.randomUUID(),
    };
    const { deps, recorded } = storeOf({ routine });
    await recordWorkspaceMcpServerRefusal(
      deps,
      { sessionId: SESSION, attemptId: ATTEMPT },
      refusal(),
    );
    expect(recordOf(recorded).result).toMatchObject(routine);
  });

  test("a server whose row is gone is still kept, with no generation", async () => {
    const { deps, recorded } = storeOf({ connection: null });
    await recordWorkspaceMcpServerRefusal(
      deps,
      { sessionId: SESSION, attemptId: ATTEMPT },
      refusal({ method: "tools/list", tool: null }),
    );
    expect(recordOf(recorded).result).toMatchObject({
      connection_generation: null,
      method: "tools/list",
      tool: null,
    });
  });

  test("the same refusal in one turn is one id; another turn, status, tool, method, server or attempt is another", async () => {
    const idOf = async (
      report: McpServerRefusalReport,
      over: Partial<WorkspaceMcpSessionState> = {},
      attemptId = ATTEMPT,
    ) => {
      const { deps, recorded } = storeOf(over);
      await recordWorkspaceMcpServerRefusal(
        deps,
        { sessionId: SESSION, attemptId },
        report,
      );
      return recordOf(recorded).id;
    };
    const first = await idOf(refusal());
    expect(await idOf(refusal())).toBe(first);
    const others = [
      await idOf(refusal(), { turnId: "4" }),
      await idOf(refusal(), { turnId: null }),
      await idOf(refusal({ status: 403 })),
      await idOf(refusal({ tool: "list_issues" })),
      await idOf(refusal({ method: "tools/list", tool: null })),
      await idOf(refusal({ server: "notion" })),
      await idOf(refusal(), {}, crypto.randomUUID()),
    ];
    expect(new Set([first, ...others]).size).toBe(others.length + 1);
  });
});
