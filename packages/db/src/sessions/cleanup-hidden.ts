import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { CLEANED_UP, sessionCleanupHid } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

export { sessionCleanupHid };

/** Whether an owner hid the session with a conversation. */
export const sessionHiddenByAdmin = (sessionId: SQLWrapper): SQL =>
  sql`EXISTS (SELECT 1 FROM hidden_sessions hs
    WHERE hs.session_id = ${sessionId})`;

/** The id of a hiding the session is hidden with; null when it is not. */
export async function sessionHidingOf(
  db: Database,
  sessionId: string,
): Promise<string | null> {
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT hidden_id::text AS id FROM hidden_sessions
      WHERE session_id = ${sessionId}::uuid ORDER BY hidden_id LIMIT 1`),
  );
  return row?.id ?? null;
}

/**
 * Whether the session whose id column is `sessionId` is out of every reader's
 * sight, by the cleanup of unused sessions or by an owner: for the reads that
 * show sessions, never for usage or audit figures, which still count it.
 */
export const sessionCleanedUp = (sessionId: SQLWrapper): SQL =>
  sql`(${sessionCleanupHid(sessionId)} OR ${sessionHiddenByAdmin(sessionId)})`;

/** When the cleanup hid the owner's session; null for one it did not. */
export async function sessionCleanedUpAt(
  db: Database,
  ownerId: string,
  sessionId: string,
): Promise<Date | null> {
  const [row] = rowsOf<{ deleted_at: Date | string }>(
    await db.execute(sql`
      SELECT cu.deleted_at FROM session_cleanups cu
      JOIN sessions s ON s.id = cu.session_id
      WHERE cu.session_id = ${sessionId}::uuid AND s.owner_id = ${ownerId}
        AND cu.state IN ${CLEANED_UP}`),
  );
  return row === undefined ? null : new Date(row.deleted_at);
}
