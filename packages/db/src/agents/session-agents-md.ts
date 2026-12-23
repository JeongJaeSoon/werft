import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, agentVersions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The agent instructions (`card.agents_md`) a session follows now: those of
 * its agent's active release, so a saved change reaches an open session, and
 * a preview session's own release's, the draft it was started to try. Null
 * when the release holds none, and for a session without an agent.
 */
export async function sessionAgentsMd(
  db: Database,
  session: { agentReleaseId: string | null; preview: boolean },
): Promise<string | null> {
  if (session.agentReleaseId === null) return null;
  const release = session.preview
    ? sql`${session.agentReleaseId}`
    : sql`(SELECT a.active_release_id FROM ${agents} a
        JOIN ${agentReleases} own ON own.agent_id = a.id
        WHERE own.id = ${session.agentReleaseId})`;
  const [row] = rowsOf<{ agents_md: string | null }>(
    await db.execute(sql`
      SELECT v.card ->> 'agents_md' AS agents_md
      FROM ${agentReleases} r JOIN ${agentVersions} v ON v.id = r.version_id
      WHERE r.id = ${release}`),
  );
  return row?.agents_md ?? null;
}

/**
 * The agent instructions of the agent's active release, never a draft's; ""
 * when it holds none, or the agent has none active in the workspace.
 */
export async function activeAgentsMd(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<string> {
  const [row] = rowsOf<{ agents_md: string | null }>(
    await db.execute(sql`
      SELECT v.card ->> 'agents_md' AS agents_md
      FROM ${agents} a
      JOIN ${agentReleases} r ON r.id = a.active_release_id
      JOIN ${agentVersions} v ON v.id = r.version_id
      WHERE a.id = ${agentId} AND a.workspace_id = ${workspaceId}`),
  );
  return row?.agents_md ?? "";
}
