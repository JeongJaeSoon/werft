import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// Deleted and waiting out its restore days, being purged, or purged: what
// no session read shows. A restored session is shown again.
const CLEANED_UP = sql.raw(`('deleted', 'purging', 'purged')`);

/**
 * Whether the cleanup of unused sessions hid the session whose id column is
 * `sessionId`: for the reads that show sessions, never for usage or audit
 * figures, which still count it.
 */
export const sessionCleanedUp = (sessionId: SQLWrapper): SQL =>
  sql`EXISTS (SELECT 1 FROM session_cleanups cu
    WHERE cu.session_id = ${sessionId} AND cu.state IN ${CLEANED_UP})`;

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
