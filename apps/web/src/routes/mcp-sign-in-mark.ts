/**
 * Whose MCP sign-in the browser left for, when not the workspace's: an
 * agent's, or the signed-in person's own. Every sign-in comes back to the one
 * callback page, the address the server's client is registered for; this tab's
 * mark tells it where to post. A missing or unreadable mark finishes it as the
 * workspace's, and the server refuses a state that was someone else's.
 */
export type McpSignInSubject =
  | { readonly kind: "agent"; readonly id: string }
  | { readonly kind: "person" };

const keyOf = (serverId: string) =>
  `werft.mcp-sign-in.${serverId.toLowerCase()}`;

/** Marks the sign-in that is about to leave; null, the workspace's, clears it. */
export function markMcpSignIn(
  serverId: string,
  subject: McpSignInSubject | null,
): void {
  try {
    if (subject === null) sessionStorage.removeItem(keyOf(serverId));
    else sessionStorage.setItem(keyOf(serverId), JSON.stringify(subject));
  } catch {
    // Storage refused: the callback finishes it as the workspace's.
  }
}

/** The mark `markMcpSignIn` left for this server, or null; it stays. */
export function mcpSignInOf(serverId: string): McpSignInSubject | null {
  try {
    const raw = sessionStorage.getItem(keyOf(serverId));
    const mark = JSON.parse(raw ?? "null") as {
      kind?: unknown;
      id?: unknown;
    } | null;
    if (mark?.kind === "person") return { kind: "person" };
    if (
      mark?.kind === "agent" &&
      typeof mark.id === "string" &&
      /^[0-9a-f-]{36}$/i.test(mark.id)
    ) {
      return { kind: "agent", id: mark.id };
    }
  } catch {
    // A mark this code did not write reads as none.
  }
  return null;
}
