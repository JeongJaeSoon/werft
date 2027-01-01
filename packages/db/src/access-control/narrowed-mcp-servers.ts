/** The migration from which a caller limit names no MCP server. */
export const NO_MCP_SERVERS = "20270101215922_caller_limits_name_no_mcp_server";

// The upgrade guide gives an operator the same question to ask beforehand.
const NARROWED_MCP_SERVERS_SQL = `
  SELECT coalesce(a.name, '') AS agent, l.agent_id, l.target_kind AS kind,
    coalesce(t.name, l.channel_id, l.user_id::text) AS target, l.mcp_servers AS servers
  FROM agent_caller_limits l
  LEFT JOIN agents a ON a.id = l.agent_id
  LEFT JOIN member_teams t ON t.id = l.team_id
  WHERE l.mcp_servers IS NOT NULL
  ORDER BY a.name, l.agent_id, l.target_kind, target`;

type NarrowedRow = {
  agent: string;
  agent_id: string;
  kind: string;
  target: string | null;
  servers: string[];
};

/**
 * Why a database with caller limits that narrow MCP servers cannot take
 * {@link NO_MCP_SERVERS}, or null when it has none: what such a limit kept
 * from a caller would open. Names every one and what to do instead.
 */
export async function narrowedMcpServers(client: {
  query(text: string): Promise<{ rows: unknown[] }>;
}): Promise<string | null> {
  const rows = (await client.query(NARROWED_MCP_SERVERS_SQL))
    .rows as NarrowedRow[];
  if (rows.length === 0) return null;
  const which = rows.map(({ agent, agent_id, kind, target, servers }) => {
    const whose =
      kind === "workspace" ? "the whole workspace" : `the ${kind} "${target}"`;
    const left = servers.length === 0 ? "no MCP server" : servers.join(", ");
    return `agent "${agent}" (${agent_id}) leaves ${whose} only ${left}`;
  });
  return `caller limits (PUT /v1/agents/<agent>/caller-limits) can no longer narrow the MCP servers a team or a channel reaches through an agent, and ${rows.length} still do: ${which.join("; ")}. On the version you have now, make an agent for each team that needs other servers and turn the servers off on the agent that should not use them. Then set mcp_servers to null in these limits, as the upgrade guide shows, and run the upgrade again`;
}
