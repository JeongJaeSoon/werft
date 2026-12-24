import type {
  WorkspaceMcpEgressStore,
  WorkspaceMcpServerRefusalRecord,
} from "../ports/workspace-mcp-egress.ts";
import {
  usedConnectionResult,
  usedMcpConnection,
  type WorkspaceMcpConnectionDeps,
} from "./mcp-connection.ts";
import { uuidV5 } from "./mcp-egress.ts";

/** What the egress proxy saw: a workspace server's own 401 or 403. */
export type McpServerRefusalReport = {
  server: string;
  method: string | null;
  tool: string | null;
  status: 401 | 403;
};

const REFUSALS = {
  401: {
    reason: "mcp_server_unauthorized",
    message:
      "The MCP server did not accept the credential sent for it (HTTP 401)",
  },
  403: {
    reason: "mcp_server_forbidden",
    message:
      "The MCP server refused the call for the account its credential stands for (HTTP 403)",
  },
} as const;

/**
 * Keeps a workspace server's own 401 or 403 as a failed `call_mcp` receipt
 * on the turn the session runs when told: the worker hears the answer and
 * has to call its model again before that turn can end. The same refusal of
 * the same method and tool in one turn is one receipt. A server that is none
 * of the session's workspace servers keeps nothing.
 */
export async function recordWorkspaceMcpServerRefusal(
  store: Pick<WorkspaceMcpEgressStore, "sessionState" | "recordRefusal">,
  fenced: { sessionId: string; attemptId: string },
  report: McpServerRefusalReport,
  deps: WorkspaceMcpConnectionDeps = {},
): Promise<"recorded" | "not_workspace_server"> {
  const state = await store.sessionState({
    sessionId: fenced.sessionId,
    attemptId: fenced.attemptId,
    server: report.server,
  });
  if (state === null) return "not_workspace_server";
  const { reason, message } = REFUSALS[report.status];
  const used = await usedMcpConnection(state, deps);
  const record: WorkspaceMcpServerRefusalRecord = {
    id: uuidV5(
      JSON.stringify([
        "mcp_server_refusal",
        fenced.attemptId,
        state.turnId,
        report.server,
        report.method,
        report.tool,
        report.status,
      ]),
    ),
    code: "CREDENTIAL_UNBOUND",
    ownerId: state.ownerId,
    sessionId: fenced.sessionId,
    turnId: state.turnId,
    status: "failed",
    actor: state.actor,
    result: {
      attempt_id: fenced.attemptId,
      agent_id: state.agentId,
      release_id: state.releaseId,
      server_id: report.server,
      workspace_server_id: state.serverId,
      ...(used === null
        ? { connection_generation: state.connection?.generation ?? null }
        : usedConnectionResult(used)),
      method: report.method,
      tool: report.tool,
      upstream_status: report.status,
      reason,
      ...state.routine,
    },
    message,
  };
  await store.recordRefusal(record);
  return "recorded";
}

/**
 * The egress proxy's word that a workspace MCP server itself answered an
 * exchange 401 or 403. The token is judged as the exchange's was (`authorize`
 * throws for one whose attempt no longer owns its session), so such a report
 * keeps nothing. Without workspace servers every report is not one of theirs.
 */
export function mcpServerRefusalRecorder(
  store:
    | Pick<WorkspaceMcpEgressStore, "sessionState" | "recordRefusal">
    | undefined,
  authorize: (request: {
    token: string;
    purpose: "mcp";
  }) => Promise<{ sessionId: string; attemptId: string }>,
  deps: WorkspaceMcpConnectionDeps = {},
) {
  return async (
    request: { token: string } & McpServerRefusalReport,
  ): Promise<"recorded" | "not_workspace_server"> => {
    const { sessionId, attemptId } = await authorize({
      token: request.token,
      purpose: "mcp",
    });
    if (store === undefined) return "not_workspace_server";
    return recordWorkspaceMcpServerRefusal(
      store,
      { sessionId, attemptId },
      request,
      deps,
    );
  };
}
