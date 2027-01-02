import { mcpServerOf } from "@werft-ai/contracts";
import {
  type McpConnections,
  usedConnectionMark,
} from "../../access-control/index.ts";
import type { AskedMcpAccount } from "../../sessions/ports/pending-requests.ts";
import type {
  WorkspaceMcpEgressStore,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";

/**
 * The account a connected tool's call would go out with as a person is asked
 * about it, for them to read; undefined for any other tool, and where there
 * is none. The call itself is judged again as it is made, and an allow lets
 * it out on this connection alone.
 */
export async function askedMcpAccount(
  deps: {
    store: Pick<WorkspaceMcpEgressStore, "sessionState">;
    connections: Pick<McpConnections<WorkspaceMcpSessionState>, "chosen">;
  },
  attempt: { sessionId: string; attemptId: string },
  tool: string,
): Promise<AskedMcpAccount | undefined> {
  const server = mcpServerOf(tool);
  if (server === null) return undefined;
  const state = await deps.store.sessionState({ ...attempt, server });
  if (state === null || !state.available) return undefined;
  const used = await deps.connections.chosen(state);
  return used === null
    ? undefined
    : {
        serverId: state.serverId,
        subject: used.subject,
        mark: usedConnectionMark(state.serverId, used),
      };
}
