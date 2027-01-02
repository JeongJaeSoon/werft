import {
  MCP_TOOL_PREFIX,
  mcpServerWildcard,
  stricterPermission,
  type ToolPermission,
} from "@werft-ai/contracts";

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
 * and no deny blocks it (`mcpToolDenied`). Every deny wins over every allow.
 * An allow is matched by whole name only.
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

/**
 * Who keeps a workspace server's tool from an agent's sessions.
 * `not_turned_on`: the server listed or changed it since its tools were first
 * read, and no one chose a value for it. `server_default`: nobody chose one,
 * and the server did not mark it read-only. `look_around`: the turn is a
 * look-around run's, which only reads. `github_comment`: a comment on GitHub
 * asked for the turn, which writes there with the built-in server alone.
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
  /**
   * What a tool starts with that no owner chose for: every one allowed for
   * `allow_all`, and for anything else only one marked read-only.
   */
  toolDefault: string;
  /**
   * The tools the server marked `readOnlyHint: true` when its list was last
   * read; empty when that list was read by a release that kept no marks.
   */
  readOnly: readonly string[];
  /** An owner's word by tool; a value this release does not know blocks. */
  choices: Readonly<Record<string, string>>;
  /** The tools that are off until a person chooses for them. */
  off: readonly string[];
};

/** What an agent's managers made stricter, by bare tool name. */
export type AgentMcpToolRules = {
  blocked: readonly string[];
  /** One in both is asked about: `blocked` holds it for an earlier release. */
  asks: readonly string[];
  /** Every tool but these is blocked, whatever the server comes to list. */
  only?: readonly string[];
};

export const NO_AGENT_TOOL_RULES: AgentMcpToolRules = { blocked: [], asks: [] };

export const agentToolPermission = (
  rules: AgentMcpToolRules,
  tool: string,
): ToolPermission =>
  rules.only?.includes(tool) === false
    ? "block"
    : rules.asks.includes(tool)
      ? "ask"
      : rules.blocked.includes(tool)
        ? "block"
        : "allow";

function workspaceToolPermission(
  rules: WorkspaceMcpToolRules,
  tool: string,
): {
  value: ToolPermission;
  blocker: WorkspaceMcpToolBlocker | null;
} {
  if (rules.off.includes(tool)) {
    return { value: "block", blocker: "not_turned_on" };
  }
  const choice = Object.hasOwn(rules.choices, tool)
    ? rules.choices[tool]
    : undefined;
  if (choice !== undefined) {
    return choice === "allow" || choice === "ask"
      ? { value: choice, blocker: null }
      : { value: "block", blocker: "admin" };
  }
  return rules.toolDefault === "allow_all" || rules.readOnly.includes(tool)
    ? { value: "allow", blocker: null }
    : { value: "block", blocker: "server_default" };
}

/**
 * The value `tool` (a bare name) has for an agent, and who blocks it: the
 * stricter of the workspace's and the agent's. An assistant's is at least
 * `ask` where the tool writes, as it acts on its person's own account.
 */
export function workspaceMcpToolPermission(
  rules: WorkspaceMcpToolRules,
  tool: string,
  agent: AgentMcpToolRules & { assistant?: boolean } = NO_AGENT_TOOL_RULES,
): { value: ToolPermission; blocker: WorkspaceMcpToolBlocker | null } {
  const workspace = workspaceToolPermission(rules, tool);
  const own = agentToolPermission(agent, tool);
  if (own === "block") return { value: "block", blocker: "agent" };
  return {
    value: stricterPermission(
      workspace.value,
      own,
      agent.assistant === true && mcpToolKind(rules, tool) === "write"
        ? "ask"
        : "allow",
    ),
    blocker: workspace.blocker,
  };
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
 * Of the full `mcp__<server>__<tool>` names among `tools`, those the rules
 * block, each with who blocks it (a deny source for `visibleMcpTools`), and
 * those a person is asked about before every call.
 */
export function judgedWorkspaceMcpTools(
  server: string,
  tools: readonly string[],
  rules: WorkspaceMcpToolRules,
  agent: AgentMcpToolRules & { assistant?: boolean },
): { blocked: Map<string, WorkspaceMcpToolBlocker>; asks: string[] } {
  const prefix = `${MCP_TOOL_PREFIX}${server}__`;
  const blocked = new Map<string, WorkspaceMcpToolBlocker>();
  const asks: string[] = [];
  for (const tool of tools) {
    const bare = tool.startsWith(prefix) ? tool.slice(prefix.length) : null;
    if (bare === null || bare.length === 0) continue;
    const { value, blocker } = workspaceMcpToolPermission(rules, bare, agent);
    if (blocker !== null) blocked.set(tool, blocker);
    else if (value === "ask") asks.push(tool);
  }
  return { blocked, asks };
}
