import type { SessionViewer } from "@werft-ai/platform";
import { and, inArray, type SQL, sql } from "drizzle-orm";
import { insideAgent } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, events, sessions } from "../schema.ts";

/**
 * Whether the title of the statement's `sessions` row is the name of the
 * routine that opened it, and `viewer` may not know of that routine: only a
 * person signed in who is inside its agent may (`agent.read`). A person's
 * rename, which wrote the title in a status event, is theirs and is shown.
 */
export function routineTitleWithheld(
  db: Database,
  viewer: SessionViewer,
): SQL<boolean> {
  const inside =
    viewer.userId === null || viewer.apiKeyId !== null
      ? sql`false`
      : sql`EXISTS (SELECT 1 FROM ${agentReleases}
          WHERE ${agentReleases.id} = ${sessions.agentReleaseId}
            AND ${insideAgent(db, sql`${sessions.workspaceId}`, viewer.userId, sql`${agentReleases.agentId}`)})`;
  return sql<boolean>`(${sessions.requesterKind} IS NOT DISTINCT FROM 'routine'
    AND NOT EXISTS (SELECT 1 FROM ${events}
      WHERE ${events.sessionId} = ${sessions.id} AND ${events.type} = 'status'
        AND ${events.payload} ? 'title')
    AND NOT ${inside})`;
}

/** Those of the sessions `ids` whose title `viewer` is not told. */
export async function routineTitlesWithheld(
  db: Database,
  viewer: SessionViewer,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(inArray(sessions.id, [...ids]), routineTitleWithheld(db, viewer)),
    );
  return new Set(rows.map(({ id }) => id));
}
