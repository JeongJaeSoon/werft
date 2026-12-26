import { RESPONSE_LANGUAGE_VALUES, type UserLocale } from "@werft-ai/contracts";
import { sessionAgentText } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, agentVersions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * What a session follows now as its agent: the agent's name and the
 * instructions (`card.agents_md`) of its active release, so a saved change
 * or a new name reaches an open session, and a preview session's own
 * release's, the draft it was started to try. Null for a session without an
 * agent.
 */
export async function sessionAgentsMd(
  db: Database,
  session: { agentReleaseId: string | null; preview: boolean },
): Promise<string | null> {
  if (session.agentReleaseId === null) return null;
  const release = session.preview ? sql`own.id` : sql`a.active_release_id`;
  const [row] = rowsOf<{ name: string; agents_md: string | null }>(
    await db.execute(sql`
      SELECT a.name, v.card ->> 'agents_md' AS agents_md
      FROM ${agentReleases} own
      JOIN ${agents} a ON a.id = own.agent_id
      LEFT JOIN ${agentReleases} r ON r.id = ${release}
      LEFT JOIN ${agentVersions} v ON v.id = r.version_id
      WHERE own.id = ${session.agentReleaseId}`),
  );
  return row === undefined
    ? null
    : sessionAgentText({ name: row.name, agentsMd: row.agents_md });
}

/** What an agent's conversation is told of it, by its active release. */
export type ActiveAgentCard = {
  name: string;
  /** "" when the release holds none. */
  agentsMd: string;
  /** The language the release fixed; null when it follows the person. */
  language: UserLocale | null;
};

/**
 * The agent by its active release, never a draft's; null when it has none
 * active in the workspace.
 */
export async function activeAgentCard(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<ActiveAgentCard | null> {
  const [row] = rowsOf<{
    name: string;
    agents_md: string | null;
    language: string | null;
  }>(
    await db.execute(sql`
      SELECT a.name, v.card ->> 'agents_md' AS agents_md,
        r.runtime_config_snapshot ->> 'language' AS language
      FROM ${agents} a
      JOIN ${agentReleases} r ON r.id = a.active_release_id
      JOIN ${agentVersions} v ON v.id = r.version_id
      WHERE a.id = ${agentId} AND a.workspace_id = ${workspaceId}`),
  );
  return row === undefined
    ? null
    : {
        name: row.name,
        agentsMd: row.agents_md ?? "",
        language:
          RESPONSE_LANGUAGE_VALUES.find((value) => value === row.language) ??
          null,
      };
}
