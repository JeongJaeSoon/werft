import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

// Deleted and waiting out its restore days, being purged, or purged: what
// no session read shows. A restored session is shown again.
export const CLEANED_UP = sql.raw(`('deleted', 'purging', 'purged')`);

/** Whether the cleanup of unused sessions itself hid the session, by `at` when given. */
export const sessionCleanupHid = (sessionId: SQLWrapper, at?: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM session_cleanups cu
    WHERE cu.session_id = ${sessionId} AND cu.state IN ${CLEANED_UP}${
      at === undefined ? sql`` : sql` AND cu.deleted_at <= ${at}`
    })`;
