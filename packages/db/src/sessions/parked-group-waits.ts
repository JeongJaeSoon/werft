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

/**
 * SQL: how the turns a park cut short stand in the session `s`. `open`, one
 * still goes on: with its answer, or once whoever paused the session resumes
 * it. `lapsed`, nobody answered in time, and nothing but a person's act
 * carries them on. Null, no turn is left parked.
 */
export const parkStanding = (session: "s") => {
  const s = sql.raw(session);
  return sql<"open" | "lapsed" | null>`(
    SELECT CASE
      WHEN count(*) = 0 THEN NULL
      WHEN ${s}.admission_state = 'paused'
        AND ${s}.pause_reason = 'awaiting_input'
        AND bool_and(pr.answered_at IS NULL
          AND (pr.settled_outcome IS NOT DISTINCT FROM 'expired'
            OR pr.expires_at <= statement_timestamp()))
        THEN 'lapsed'
      ELSE 'open' END
    FROM pending_requests pr
    WHERE pr.session_id = ${s}.id AND pr.parked_at IS NOT NULL
      AND pr.settled_outcome IS DISTINCT FROM 'cancelled'
      AND NOT EXISTS (SELECT 1 FROM turn_continuations c
        WHERE c.parked_turn_id = pr.turn_id))`;
};
