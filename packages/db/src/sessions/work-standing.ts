import {
  TURN_PERMISSION_REVOKED_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { REQUEST_DENIED } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";
import { backgroundEndedItself, backgroundEndMark } from "./background-news.ts";
import { worksInBackground } from "./background-stop.ts";
import type { Expression, SessionAlias } from "./session-fragments.ts";
import { endedByPerson } from "./session-projections.ts";
import { lastTurnSequence, ownTurn } from "./turn-projections.ts";
import { contextOfRow, unanswered } from "./unanswered.ts";

// Where a session's work stands beyond its turns' statuses: stopped by a
// person, held, picking up after a cut, or waiting for something outside.
// Each fragment reads the session another domain's statement names.

/**
 * The stop of `session`'s work a person asked for that still stands: no turn
 * was made since, and none it left behind is still to run. A row of its `at`
 * and `by` (null for a key's), which the caller puts in parentheses. A stop
 * from the thread is kept in `session_stops`; one of a running turn, from
 * anywhere, as its interrupt. One that came too late for the only work it
 * found, which ended by itself, stopped nothing.
 */
export const personStop = (session: Expression) => sql`
  SELECT st.at, st.by FROM (
    (SELECT ss.created_at AS at, ss.asked_by AS by FROM session_stops ss
     WHERE ss.session_id = ${session} AND ss.kind = 'stop'
       AND ss.own_input_of IS NULL
       AND (ss.cancelled > 0 OR ss.waits > 0 OR (ss.running_turn_id IS NOT NULL
         AND NOT ${backgroundEndedItself(session, sql`ss.running_turn_id`)}))
     ORDER BY ss.created_at DESC LIMIT 1)
    UNION ALL
    (SELECT si.issued_at, (sr.actor->>'actor_user_id')::uuid
     FROM turns it
     JOIN control_intents si ON si.target_turn_id = it.id AND si.kind = 'interrupt'
     JOIN receipts sr ON sr.id = si.receipt_id
     WHERE it.session_id = ${session}
       AND it.sequence = (${lastTurnSequence(session, "mt")})
       AND it.status IN ('running', 'needs_input', 'interrupted')
       -- A requester's lost right cut it, not a person's stop.
       AND it.terminal_reason IS DISTINCT FROM ${TURN_PERMISSION_REVOKED_REASON}
       AND sr.result->>'reason' IS NULL
     ORDER BY si.issued_at DESC LIMIT 1)
  ) st
  WHERE NOT EXISTS (
    SELECT 1 FROM turns nt
    WHERE nt.session_id = ${session} AND ${ownTurn(sql.raw("nt"))}
      AND (nt.created_at > st.at
        OR (nt.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)})
          AND NOT EXISTS (
            SELECT 1 FROM control_intents ni
            WHERE ni.target_turn_id = nt.id AND ni.kind = 'interrupt'))))
  ORDER BY st.at DESC LIMIT 1`;

/**
 * That stop as a mark: stopped:<last turn>:<epoch second>, or null. A stop of
 * what runs behind the last turn is told once none does (worksInBackground).
 */
export const personStopMark = (session: Expression) => sql`(
  SELECT 'stopped:' || (${lastTurnSequence(session, "mt")})
    || ':' || floor(extract(epoch FROM ps.at))::bigint
  FROM (${personStop(session)}) ps)`;

/**
 * The denied call `session`'s last turn ended at, whether its worker was still
 * there or not, unless a person stopped the work since: a row of its turn,
 * `at` and `by` (null for a key's).
 */
export const lastDenial = (session: Expression) => sql`
  SELECT dt.sequence AS turn, dp.answered_at AS at,
    (dp.answered_by->>'actor_user_id')::uuid AS by
  FROM turns dt
  JOIN pending_requests dp ON dp.session_id = dt.session_id AND dp.turn_id = dt.id
    AND dp.settled_reason = ${REQUEST_DENIED}
  WHERE dt.session_id = ${session} AND dt.status = 'interrupted'
    AND dt.sequence = (${lastTurnSequence(session, "mt")})
    AND NOT EXISTS (
      SELECT 1 FROM (${personStop(session)}) ps WHERE ps.at > dp.settled_at)
  ORDER BY dp.answered_at DESC LIMIT 1`;

/**
 * What a person did that `session`'s work stands stopped for, as a mark:
 * denied:<last turn>:<epoch second>, or that of their stop, or null.
 */
export const personEndMark = (session: Expression) => sql`coalesce((
  SELECT 'denied:' || ld.turn || ':' || floor(extract(epoch FROM ld.at))::bigint
  FROM (${lastDenial(session)}) ld), ${personStopMark(session)})`;

/**
 * `session`'s last turn once none is unfinished: idle:<turn>, and `:cut` after
 * it for one that did not complete. Null with no turn.
 */
export const endedTurnMark = (session: Expression) => sql`(
  SELECT 'idle:' || et.sequence || CASE et.status WHEN 'completed' THEN '' ELSE ':cut' END
  FROM turns et WHERE et.session_id = ${session} AND ${ownTurn(sql.raw("et"))}
  ORDER BY et.sequence DESC LIMIT 1)`;

/**
 * How `session`'s work ended once none of it runs, what its last turn left
 * running in the background with it: idle:<turn>, `:cut` after it where not all
 * of it ended by itself, `:left_on` where only what was left on was stopped.
 */
export const workEndMark = (session: SessionAlias, id: Expression) =>
  sql`coalesce(${backgroundEndMark(session, id)}, ${endedTurnMark(id)})`;

/** Whether work of `session` runs yet, or did not end as it should have. */
export const workUnfinished = (session: SessionAlias, id: Expression) =>
  sql`(${worksInBackground(session)} OR ${workEndMark(session, id)} LIKE '%:cut')`;

/**
 * Whether the work of `session`, now closed, was done by then: its last turn
 * completed with nothing it left cut, no person's stop stood, and it waited
 * for nothing outside, whose wait the close ends (`place_gone`). A review the
 * server alone waited for is none of the work.
 */
const doneWhenClosed = (session: SessionAlias, id: Expression) => sql`(
  ${workEndMark(session, id)} NOT LIKE '%:cut'
  AND NOT EXISTS (${personStop(id)})
  AND NOT EXISTS (SELECT 1 FROM agent_waits cw WHERE cw.session_id = ${id}
    AND (cw.state <> 'ended' OR cw.end_reason = 'place_gone')
    AND NOT (cw.follows_reviews AND cw.note IS NULL)))`;

/**
 * How a closed `session` ended, as a mark: :cancelled for one cancelled, or
 * ended by a person, before its work was done; :abandoned for one the system
 * closed for want of a recovery decision; or none. What was done stays so,
 * though its pull request is closed or its thread put away later.
 */
export const closedReasonMark = (session: SessionAlias, id: Expression) =>
  sql`CASE WHEN (${session}.task_closed_reason = 'cancelled'
        OR (${session}.task_closed_reason IS NULL AND ${endedByPerson(session)}))
      AND ${doneWhenClosed(session, id)} IS NOT TRUE
      THEN ':cancelled'
    WHEN ${session}.task_closed_reason = 'abandoned' THEN ':abandoned' ELSE '' END`;

/**
 * Whether the next message starts `session` over (messageStartsOver), so no
 * decision is waited for. What refuses that message only for now is left
 * out: a worker not gone yet, a workspace being removed.
 */
const startsOver = (session: SessionAlias, id: Expression) => sql`(
  ${session}.admission_state = 'recovery_required'
  AND ${session}.execution_revoked_at IS NULL AND ${session}.admin_stop IS NULL
  AND ${unanswered(contextOfRow(session, id))})`;

/**
 * What holds `session` whatever its turns say, as a mark with its last turn:
 * source_deleted, recovery, pausing until its worker has gone, then paused, or
 * halted for one stopped with no person's stop to name. Null for none. A park
 * for a person's answer is no hold: the request says it.
 */
export const sessionHoldMark = (session: SessionAlias, id: Expression) => sql`(
  SELECT hold.mark || ':' || (${lastTurnSequence(id, "rt")})
  FROM (SELECT CASE
    WHEN ${session}.source_deleted_at IS NOT NULL THEN 'source_deleted'
    WHEN ${startsOver(session, id)} THEN
      CASE WHEN NOT EXISTS (${personStop(id)}) THEN 'halted' END
    WHEN ${session}.admission_state = 'recovery_required' THEN 'recovery'
    WHEN ${session}.admission_state IN ('stopping', 'stopped') THEN 'halted'
    WHEN ${session}.admission_state IN ('pausing', 'paused')
      AND ${session}.pause_reason IS DISTINCT FROM 'awaiting_input'
      THEN ${session}.admission_state::text
    END AS mark) hold
  WHERE hold.mark IS NOT NULL)`;

/**
 * `session`'s first unfinished turn when it goes on from a cut: queued again
 * after its worker went (reconnecting:<turn>), or the first in a context
 * opened afresh (fresh:<turn>). Null for any other.
 */
export const pickedUpMark = (session: SessionAlias, id: Expression) => sql`(
  SELECT CASE
    WHEN pt.status = 'queued'
      AND (pt.prepend_skip_reason = 'retry' OR pt.started_at IS NOT NULL)
      THEN 'reconnecting:' || pt.sequence
    WHEN pt.status <> 'queued'
      AND ${session}.context_reset_turn_sequence = pt.sequence - 1
      THEN 'fresh:' || pt.sequence
    END
  FROM turns pt
  WHERE pt.session_id = ${id}
    AND pt.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)})
  ORDER BY pt.sequence LIMIT 1)`;
