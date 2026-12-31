import { MCP_TOOL_PREFIX, mcpServerWildcard } from "@werft-ai/contracts";

/**
 * Whether a deny source blocks `tool`, a full `mcp__<server>__<tool>` name,
 * on `server`: by its whole name, or by `mcp__<server>__*`. The server is
 * the one the call goes to, never split out of the name, so the wildcard of
 * `docs_` does not reach the tool `_read` of `docs`.
 */
export function mcpToolDenied(
  denied: readonly string[],
  server: string,
  tool: string,
): boolean {
  return denied.includes(tool) || denied.includes(mcpServerWildcard(server));
}

/**
 * The one deny-first rule for a remote MCP server's tools. The claim's tool
 * set (what the worker lists) and the set the egress's `tools/call` verdict
 * (`decideMcpCall`) is taken against both come from here, so they cannot
 * drift.
 *
 * A tool is visible when some allow source names it, it belongs to `server`,
 * and no deny source blocks it (`mcpToolDenied`). Every deny source (release
 * `deny` pins, release snapshot `mcp_deny`) wins over
 * every allow. An allow is matched by whole name only.
 */
export function visibleMcpTools(
  server: string,
  allow: readonly string[],
  ...denies: readonly (readonly string[])[]
): string[] {
  const prefix = `${MCP_TOOL_PREFIX}${server}__`;
  const denied = denies.flat();
  return [
    ...new Set(
      allow.filter(
        (tool) =>
          tool.startsWith(prefix) &&
          tool.length > prefix.length &&
          !mcpToolDenied(denied, server, tool),
      ),
    ),
  ].sort();
}

/** What a workspace server lets through of a tool no owner chose for. */
export type WorkspaceMcpToolDefault = "allow_all" | "read_only";
export type WorkspaceMcpToolChoice = "allow" | "block";
/**
 * Who keeps a workspace server's tool from an agent's sessions.
 * `not_turned_on`: the server listed or changed it since its tools were first
 * read, and no one turned it on. `look_around`: the turn is a look-around
 * run's, which only reads. `github_comment`: a comment on GitHub asked for the
 * turn, which writes there with the built-in server alone.
 */
export type WorkspaceMcpToolBlocker =
  | "agent"
  | "not_turned_on"
  | "admin"
  | "server_default"
  | "look_around"
  | "github_comment";

/** A workspace server's tool rules as stored, read by bare tool name. */
export type WorkspaceMcpToolRules = {
  /** A value this release does not know reads as `read_only`. */
  toolDefault: string;
  /**
   * The tools the server marked `readOnlyHint: true` when its list was last
   * read; empty when that list was read by a release that kept no marks.
   */
  readOnly: readonly string[];
  /** An owner's word by tool; a value this release does not know blocks. */
  choices: Readonly<Record<string, string>>;
  /** The tools that are off until a person turns them on. */
  off: readonly string[];
};

/**
 * Who blocks `tool` (a bare name) for an agent, or null when its sessions
 * may call it. An agent's block wins over everything, then a tool not turned
 * on yet is off, then an owner's word wins over the server's default, and the
 * default lets a tool through when it is `allow_all` or the server marked the
 * tool read-only.
 */
export function workspaceMcpToolBlocker(
  rules: WorkspaceMcpToolRules,
  tool: string,
  agentBlocked: readonly string[],
): WorkspaceMcpToolBlocker | null {
  if (agentBlocked.includes(tool)) return "agent";
  if (rules.off.includes(tool)) return "not_turned_on";
  const choice = Object.hasOwn(rules.choices, tool)
    ? rules.choices[tool]
    : undefined;
  if (choice !== undefined) return choice === "allow" ? null : "admin";
  return rules.toolDefault === "allow_all" || rules.readOnly.includes(tool)
    ? null
    : "server_default";
}

export type McpToolKind = "read" | "write";

/**
 * Whether `tool` (a bare name) reads or writes. Only a tool the server marked
 * `readOnlyHint: true` is `read`; an unmarked tool, a tool the list does not
 * name, and a list stored before marks were kept all read as `write`.
 */
export function mcpToolKind(
  rules: Pick<WorkspaceMcpToolRules, "readOnly">,
  tool: string,
): McpToolKind {
  return rules.readOnly.includes(tool) ? "read" : "write";
}

/**
 * The full `mcp__<server>__<tool>` names among `tools` that the rules
 * block, each with who blocks it: a deny source for `visibleMcpTools`.
 */
export function blockedWorkspaceMcpTools(
  server: string,
  tools: readonly string[],
  rules: WorkspaceMcpToolRules,
  agentBlocked: readonly string[],
): Map<string, WorkspaceMcpToolBlocker> {
  const prefix = `${MCP_TOOL_PREFIX}${server}__`;
  const blocked = new Map<string, WorkspaceMcpToolBlocker>();
  for (const tool of tools) {
    const bare = tool.startsWith(prefix) ? tool.slice(prefix.length) : null;
    if (bare === null || bare.length === 0) continue;
    const by = workspaceMcpToolBlocker(rules, bare, agentBlocked);
    if (by !== null) blocked.set(tool, by);
  }
  return blocked;
}
