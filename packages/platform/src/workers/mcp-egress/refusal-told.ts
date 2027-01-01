import type { McpRefusal } from "@werft-ai/contracts";
import type { McpConnectionOwner } from "../../access-control/ports/mcp-connection-facts.ts";
import type { McpCallRefusalRecord } from "../ports/mcp-egress.ts";
import type {
  WorkspaceMcpRefusalRecord,
  WorkspaceMcpServerRefusalRecord,
} from "../ports/workspace-mcp-egress.ts";

export type McpRefusedResult = (
  | WorkspaceMcpRefusalRecord
  | McpCallRefusalRecord
  | WorkspaceMcpServerRefusalRecord
)["result"];

const ACCOUNT = {
  user: "own",
  agent: "agent",
  workspace: "workspace",
} as const satisfies Record<McpConnectionOwner, string>;

/**
 * What the person who asked for the turn is told of a refused call; null for
 * one that says nothing to them. Only a tool the model called: connecting to
 * a server and listing its tools is no work a person wanted done. Not one
 * refused for where the session is or who took part, which the turn's answer
 * says, nor a call of a tool that is not there, the model's own mistake.
 */
export function mcpRefusalTold(
  result: McpRefusedResult,
  /** Whether the server takes a connection of a person's own. */
  takesOwn: boolean,
): McpRefusal | null {
  if (!("tool" in result) || result.tool === null) return null;
  const { server_id: server, reason } = result;
  const signedIn =
    "connection_owner" in result &&
    result.connection_owner !== undefined &&
    result.connection_auth_kind !== "none"
      ? ACCOUNT[result.connection_owner]
      : null;
  switch (reason) {
    case "oauth_needs_reauth":
    case "mcp_server_unauthorized":
      return signedIn === null
        ? { server, reason: "unavailable" }
        : { server, reason: "reconnect", account: signedIn };
    case "mcp_server_forbidden":
      return signedIn === null
        ? { server, reason: "unavailable" }
        : { server, reason: "forbidden", account: signedIn };
    case "credential_unavailable":
      if (signedIn !== null) {
        return { server, reason: "reconnect", account: signedIn };
      }
      // A server signed in to with nothing has no account to ask for.
      if ("connection_owner" in result && result.connection_owner) {
        return { server, reason: "unavailable" };
      }
      if ("agent_account_todo" in result && result.agent_account_todo) {
        return { server, reason: result.agent_account_todo };
      }
      return { server, reason: takesOwn ? "not_connected" : "no_account" };
    case "tool_not_allowed":
      return "blocked_by" in result && result.blocked_by !== undefined
        ? { server, reason: "blocked" }
        : null;
    case "workspace_server_unavailable":
    case "address_not_allowed":
    case "egress_proxy_outdated":
      return { server, reason: "unavailable" };
    default:
      return null;
  }
}

/** Whether an account of the person's own might have done the call. */
export const mcpRefusedForAccount = (result: McpRefusedResult): boolean =>
  "tool" in result &&
  result.tool !== null &&
  ("upstream_status" in result ||
    (result.reason === "credential_unavailable" &&
      !("connection_owner" in result && result.connection_owner)));
