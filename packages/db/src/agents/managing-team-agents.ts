import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";

/** The workspace's live, unarchived agents these teams manage, by id. */
export async function agentsManagedBy(
  db: Database,
  workspaceId: string,
  teamIds: readonly string[],
): Promise<{ id: string; managingTeamId: string }[]> {
  if (teamIds.length === 0) return [];
  return db
    .select({ id: agents.id, managingTeamId: agents.managingTeamId })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        inArray(agents.managingTeamId, [...teamIds]),
        isNull(agents.deletedAt),
        ne(agents.status, "archived"),
      ),
    )
    .orderBy(asc(agents.id));
}

/** These agents' names, by name and then id. */
export async function agentNamesOf(
  db: Database,
  ids: readonly string[],
): Promise<{ id: string; name: string }[]> {
  if (ids.length === 0) return [];
  return db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(inArray(agents.id, [...ids]))
    .orderBy(asc(agents.name), asc(agents.id));
}
