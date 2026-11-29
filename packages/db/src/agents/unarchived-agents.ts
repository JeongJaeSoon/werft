import { and, eq, inArray, ne } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";

/** Of these agents of the workspace, the ones not archived. */
export async function unarchivedAgents(
  db: Database,
  workspaceId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        inArray(agents.id, [...ids]),
        ne(agents.status, "archived"),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
