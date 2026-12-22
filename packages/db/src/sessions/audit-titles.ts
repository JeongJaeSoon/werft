import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import { sessions, turns } from "./schema.ts";

/** A title cut or made from a deleted first message reads as none. */
export function withheldTitle(
  row: Pick<typeof sessions.$inferSelect, "title" | "titleSource">,
  firstDeletedAt: Date | null,
): { title: string | null; title_deleted_at: string | null } {
  return firstDeletedAt !== null &&
    (row.titleSource === "derived" || row.titleSource === "generated")
    ? { title: null, title_deleted_at: firstDeletedAt.toISOString() }
    : { title: row.title, title_deleted_at: null };
}

/** Whether the workspace's audit reads leave out what people wrote in Slack. */
export async function auditSlackTextHidden(
  db: Database,
  workspaceId: string,
): Promise<boolean> {
  const [row] = await db
    .select({
      hidden: sql<boolean>`coalesce(${workspaces.settings} -> 'audit_slack_text_hidden' = 'true'::jsonb, false)`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return row?.hidden === true;
}

/**
 * The sessions of `sessionIds` whose title an audit read leaves out, or null
 * when the workspace leaves nothing out. Those are the titles cut or made
 * from a first message written in Slack; a title a person gave stays.
 */
export async function auditHiddenTitles(
  db: Database,
  ownerId: string,
  sessionIds: readonly string[],
): Promise<Set<string> | null> {
  if (!(await auditSlackTextHidden(db, ownerId))) return null;
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(
      turns,
      and(eq(turns.sessionId, sessions.id), eq(turns.sequence, 1)),
    )
    .where(
      and(
        eq(sessions.ownerId, ownerId),
        inArray(sessions.id, [...sessionIds]),
        eq(turns.channel, "slack"),
        sql`${sessions.titleSource} IS DISTINCT FROM 'user'`,
      ),
    );
  return new Set(rows.map((row) => row.id));
}
