import { webSearchDomainsSchema } from "@werft-ai/contracts";
import type { WebSearchState } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, workspaces } from "../schema.ts";

/**
 * Whether the session may use WebSearch, and its workspace's domain list, as
 * one jsonb: on while the workspace has it on and the release's agent is not
 * turned off. A session of no workspace keeps the engine's default, on.
 */
export const webSearchOfSession = sql<unknown>`(
  SELECT jsonb_build_object(
    'on', ${sessions.workspaceId} IS NULL OR (
      coalesce(w.settings -> 'web_search' = 'true'::jsonb, false)
      AND NOT coalesce(a.web_search_off, false)),
    'domains', w.settings -> 'web_search_domains')
  FROM (SELECT 1) AS one
  LEFT JOIN ${workspaces} w ON w.id = ${sessions.workspaceId}
  LEFT JOIN ${agentReleases} r ON r.id = ${sessions.agentReleaseId}
  LEFT JOIN ${agents} a ON a.id = r.agent_id)`;

/** A list that does not read is no list: only a strict write stores one. */
export function webSearchStateOf(value: unknown): WebSearchState {
  const row = (value ?? {}) as { on?: unknown; domains?: unknown };
  const domains = webSearchDomainsSchema.safeParse(row.domains);
  return {
    on: row.on === true,
    domains: domains.success ? domains.data : null,
  };
}

export async function readWebSearchOfSession(
  tx: Database,
  sessionId: string,
): Promise<WebSearchState> {
  const [row] = await tx
    .select({ webSearch: webSearchOfSession })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return webSearchStateOf(row?.webSearch);
}
