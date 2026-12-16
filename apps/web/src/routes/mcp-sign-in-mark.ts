/**
 * Every MCP sign-in comes back to one callback address; the tab notes whose
 * connection it started for. A missing or unreadable note finishes it as the
 * workspace's, and the server refuses a state that was someone else's.
 */
export type McpSignInKind = "workspace" | "user";

const KEY = "werft.mcp-sign-in";

export function markMcpSignIn(kind: McpSignInKind, serverId: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ kind, serverId }));
  } catch {
    // Storage refused (private mode, quota): the callback falls back as above.
  }
}

/** Whose sign-in for this server the tab started; read without removing it. */
export function mcpSignInOf(serverId: string): McpSignInKind {
  try {
    const mark: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (
      typeof mark === "object" &&
      mark !== null &&
      "kind" in mark &&
      "serverId" in mark &&
      mark.serverId === serverId &&
      mark.kind === "user"
    )
      return "user";
  } catch {
    // A note this code did not write reads as none.
  }
  return "workspace";
}

export function forgetMcpSignIn(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to forget where storage is refused.
  }
}
