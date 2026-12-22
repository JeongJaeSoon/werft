import type { SessionReader } from "@werft-ai/platform";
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

/**
 * The stored instruction and end reason of the session's turns named, by turn
 * id. Every other read leaves them out once Slack deleted the instruction;
 * only an audit read asks here.
 */
async function auditDeletedTexts(
  db: Database,
  ownerId: string,
  sessionId: string,
  turnIds: readonly string[],
) {
  if (turnIds.length === 0) return new Map();
  const rows = await db
    .select({
      sequence: turns.sequence,
      message: turns.message,
      terminalReason: turns.terminalReason,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(sessions.ownerId, ownerId),
        eq(sessions.id, sessionId),
        inArray(turns.sequence, turnIds.map(Number)),
      ),
    );
  return new Map(
    rows.map(({ sequence, message, terminalReason }) => [
      String(sequence),
      { message, terminal_reason: terminalReason },
    ]),
  );
}

/** The session reader's reads that only an audit read makes. */
export const auditReads = (
  db: Database,
): Pick<SessionReader, "auditHiddenTitles" | "auditDeletedTexts"> => ({
  auditHiddenTitles: (ownerId, sessionIds) =>
    auditHiddenTitles(db, ownerId, sessionIds),
  auditDeletedTexts: (ownerId, sessionId, turnIds) =>
    auditDeletedTexts(db, ownerId, sessionId, turnIds),
});
