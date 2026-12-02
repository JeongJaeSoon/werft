import { type SQL, sql } from "drizzle-orm";

/**
 * SQL: a request the clock parked on the session (on the turn, when one is
 * named) is still unanswered, and the session is still paused on it by the
 * platform, not by a person.
 */
export const parkedGroupWaits = (
  sessionId: SQL,
  turnRowId?: SQL,
): SQL => sql`EXISTS (
  SELECT 1 FROM pending_requests pr
  JOIN sessions s ON s.id = pr.session_id
  WHERE pr.session_id = ${sessionId}
    ${turnRowId === undefined ? sql`` : sql`AND pr.turn_id = ${turnRowId}`}
    AND pr.park_at IS NOT NULL
    AND pr.parked_at IS NOT NULL
    AND pr.resolved_at IS NULL
    AND s.admission_state = 'paused'
    AND s.pause_reason = 'awaiting_input'
)`;
