import type { UsedMcpConnection } from "../../access-control/index.ts";
import type {
  WorkspaceMcpCallableTools,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";

/** What the connection a call uses may call. */
export const callableOn = (
  state: WorkspaceMcpSessionState,
  { owner }: Pick<UsedMcpConnection, "owner">,
): WorkspaceMcpCallableTools =>
  (owner === "user"
    ? state.personConnection
    : owner === "agent"
      ? state.agentConnection
      : null) ?? state;
