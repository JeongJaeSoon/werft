/** The migration that makes a bot token's name one live identity's alone. */
export const ONE_PLACE = "20261231195601_one_place_for_each_fact";

// The upgrade guide gives an operator the same question to ask beforehand.
const SHARED_CREDENTIAL_REFS_SQL = `
  SELECT w.name AS workspace, a.name AS agent, a.id AS agent_id, i.id AS identity_id,
    dense_rank() OVER (ORDER BY i.workspace_id, i.credential_ref)::int AS shared
  FROM agent_identities i
  JOIN agents a ON a.id = i.agent_id
  JOIN workspaces w ON w.id = i.workspace_id
  WHERE i.status = 'active' AND EXISTS (
    SELECT 1 FROM agent_identities other
    WHERE other.workspace_id = i.workspace_id AND other.credential_ref = i.credential_ref
      AND other.status = 'active' AND other.id <> i.id)
  ORDER BY shared, i.created_at, i.id`;

type SharedRow = {
  workspace: string;
  agent: string;
  agent_id: string;
  identity_id: string;
  shared: number;
};

/**
 * Why a database in which two agents' live Slack links name one bot token
 * cannot take {@link ONE_PLACE}, or null when none do. No release of ours
 * links two, so one was written by hand. Says which agents and what to do,
 * never the token's name or value.
 */
export async function sharedCredentialRefs(client: {
  query(text: string): Promise<{ rows: unknown[] }>;
}): Promise<string | null> {
  const rows = (await client.query(SHARED_CREDENTIAL_REFS_SQL))
    .rows as SharedRow[];
  if (rows.length === 0) return null;
  const which = [...new Set(rows.map(({ shared }) => shared))].map((shared) => {
    const group = rows.filter((row) => row.shared === shared);
    return `in workspace "${group[0]?.workspace}": ${group
      .map(
        (row) =>
          `"${row.agent}" (agent ${row.agent_id}, identity ${row.identity_id})`,
      )
      .join(" and ")}`;
  });
  return `the Slack links of two agents name the same bot token, and from this version a token is one agent's alone: ${which.join("; ")}. On the version you have now, disconnect all but one of them: on the agent's page in the console, Slack, Disconnect, or DELETE /v1/agents/<agent>/identities/<identity>. The agent you leave connected goes on answering in Slack; one you disconnect loses its channels there. Then run the upgrade again; after it, connect the other with a Slack app of its own`;
}
