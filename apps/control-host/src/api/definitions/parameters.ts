const USAGE_PERIOD_START =
  "Start of the period, inclusive: a date (`2026-10-01`, that day's 00:00 UTC) or a timestamp with an offset, moved to UTC.";

const USAGE_PERIOD_END =
  "End of the period, exclusive, in the same forms as `since`. Without it the period ends when the figures are read.";

export const PATH_PARAMETER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "agents/{id}": "The agent's id.",
  "mcp-servers/{id}": "The MCP server's id.",
  "members/{user_id}": "The member's user id.",
  "pull-requests/{number}": "The pull request's number on its repository.",
  "sessions/{id}": "The session's id.",
  "turns/{turn_id}": "The turn's id.",
  "workspaces/{id}": "The workspace's id.",
};

export const QUERY_PARAMETER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  cursor: "The `next_cursor` of the page before; omit it for the first page.",
  limit: "How many items a page holds at most.",
  since: USAGE_PERIOD_START,
  until: USAGE_PERIOD_END,
  agent_id: "Counts only the sessions of this agent, on any of its settings.",
  page: "The page of GitHub's listing, from 1.",
};
