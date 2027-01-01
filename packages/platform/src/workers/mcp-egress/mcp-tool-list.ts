import { type AgentId, mcpPartUrl } from "@werft-ai/contracts";
import { usedConnectionMark } from "../../access-control/index.ts";
import {
  seenMcpTools,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "../../extensions/index.ts";
import type {
  WorkspaceMcpEgressStore,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";

/** What the egress proxy saw a workspace server list to a session. */
export type McpToolListReport = {
  server: string;
  part?: string | undefined;
  /** The grant's mark of the account the listing went out on. */
  account: string;
  tools: readonly { name: string; readOnly: boolean }[];
};

/** The connection of the three the mark is of, unless it moved since. */
function connectionOf(state: WorkspaceMcpSessionState, account: string) {
  const { connection, agentConnection, personConnection } = state;
  const all: { subject: WorkspaceMcpSubject; generation: number }[] = [];
  if (connection !== null) {
    const { generation } = connection;
    all.push({ subject: WORKSPACE_MCP_WORKSPACE, generation });
  }
  if (agentConnection !== null) {
    const agentId = state.agentId as AgentId;
    const { generation } = agentConnection;
    all.push({ subject: { kind: "agent", agentId }, generation });
  }
  if (personConnection !== null) {
    const { userId, generation } = personConnection;
    all.push({ subject: { kind: "user", userId }, generation });
  }
  return all.find((one) => usedConnectionMark(state.serverId, one) === account);
}

/**
 * Notes the tools a workspace server listed to a session, for the page of the
 * connection the listing went out on. The token is judged as the listing's
 * own was, so one whose attempt no longer owns its session notes nothing.
 */
export function mcpToolListRecorder(
  store:
    | Pick<WorkspaceMcpEgressStore, "sessionState" | "noteTools">
    | undefined,
  authorize: (request: {
    token: string;
    purpose: "mcp";
  }) => Promise<{ sessionId: string; attemptId: string }>,
) {
  return async (
    report: { token: string } & McpToolListReport,
  ): Promise<"noted" | "ignored"> => {
    const { token, server, part, account, tools } = report;
    const { sessionId, attemptId } = await authorize({ token, purpose: "mcp" });
    const state = await store?.sessionState({ sessionId, attemptId, server });
    if (!store || !state?.available || state.url === null) return "ignored";
    const used = connectionOf(state, account);
    if (used === undefined || mcpPartUrl(state.url, part) === null) {
      return "ignored";
    }
    await store.noteTools({
      connection: {
        serverId: state.serverId,
        subject: workspaceMcpSubjectRef(used.subject),
        generation: used.generation,
      },
      part: part ?? "",
      tools: seenMcpTools(server, tools),
    });
    return "noted";
  };
}
