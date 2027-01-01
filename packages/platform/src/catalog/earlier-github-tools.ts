import {
  type AgentGitHub,
  GITHUB_MCP_SERVER,
  GITHUB_MCP_TOOL_FEATURES,
  type GitHubMcpTool,
  MCP_TOOL_PREFIX,
} from "@werft-ai/contracts";

type Features = AgentGitHub["features"];

/**
 * What each version did to the built-in `github` server's tools, oldest
 * first. It starts with the tools it had at migration 0270, which emptied
 * `sessions` and with it every earlier checkpoint. A checkpoint's digest
 * hashes the whole tool list, so one taken before a change matches only the
 * list of its time. A version that adds or removes a tool is appended here.
 */
export const GITHUB_TOOL_CHANGES: readonly {
  added?: readonly string[];
  removed?: readonly string[];
}[] = [
  {
    added: [
      "request_push",
      "open_pull_request",
      "get_push_request",
      "update_pull_request",
      "comment_pull_request",
      "close_pull_request",
      "reopen_pull_request",
      "merge_pull_request",
      "dispatch_workflow",
      "get_workflow_run",
      "rerun_workflow",
      "submit_review",
      "list_repositories",
      "attach_repository",
    ],
  },
  { added: ["get_pull_request"] },
  { added: ["get_ci_status"] },
  {
    removed: [
      "request_push",
      "get_push_request",
      "get_pull_request",
      "close_pull_request",
      "reopen_pull_request",
      "get_workflow_run",
      "get_ci_status",
    ],
  },
  { added: ["close_other_pull_request", "check_github_switches"] },
  { added: ["read_ci_log", "read_merge_status"] },
  { removed: ["check_github_switches"] },
  { added: ["answer_comment"] },
];

/** The switch a removed tool needed; one not named here needed none. */
const REMOVED_TOOL_FEATURES: Readonly<Record<string, keyof Features>> = {
  get_workflow_run: "workflows",
  get_ci_status: "workflows",
};

/**
 * The `mcp__github__<tool>` lists earlier versions gave a session with these
 * switches, newest first; `null` for one given every tool whatever the
 * switches say.
 */
export function earlierGitHubTools(features: Features | null): string[][] {
  const exposed = (tool: string) => {
    const feature =
      REMOVED_TOOL_FEATURES[tool] ??
      GITHUB_MCP_TOOL_FEATURES[tool as GitHubMcpTool] ??
      null;
    return features === null || feature === null || features[feature];
  };
  const tools = new Set<string>();
  const lists = GITHUB_TOOL_CHANGES.map(({ added = [], removed = [] }) => {
    for (const tool of added) tools.add(tool);
    for (const tool of removed) tools.delete(tool);
    return [...tools]
      .filter(exposed)
      .map((tool) => `${MCP_TOOL_PREFIX}${GITHUB_MCP_SERVER}__${tool}`);
  });
  // A change these switches do not show leaves the list as it is now.
  const now = lists.pop()?.join();
  return distinctToolLists(
    lists.reverse().filter((list) => list.join() !== now),
  );
}

export function distinctToolLists(lists: readonly string[][]): string[][] {
  return [...new Map(lists.map((list) => [list.join(), list])).values()];
}
