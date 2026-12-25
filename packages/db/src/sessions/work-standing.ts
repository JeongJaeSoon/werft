import {
  TURN_PERMISSION_REVOKED_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";
import type { Expression, SessionAlias } from "./session-fragments.ts";
import { lastTurnSequence } from "./turn-projections.ts";

// Where a session's work stands beyond its turns' statuses: stopped by a
// person, held, picking up after a cut, or waiting for something outside.
// Each fragment reads the session another domain's statement names.

/**
 * The stop of `session`'s work a person asked for that still stands: no turn
 * was made since, and none it left behind is still to run. A row of its `at`
 * and `by` (null for a key's), which the caller puts in parentheses. A stop
 * from the thread is kept in `session_stops`; one of a running turn, from
 * anywhere, as its interrupt.
 */
export const personStop = (session: Expression) => sql`
  SELECT st.at, st.by FROM (
    (SELECT ss.created_at AS at, ss.asked_by AS by FROM session_stops ss
     WHERE ss.session_id = ${session} AND ss.kind = 'stop'
       AND ss.own_input_of IS NULL
       AND (ss.running_turn_id IS NOT NULL OR ss.cancelled > 0 OR ss.waits > 0)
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
    WHERE nt.session_id = ${session}
      AND (nt.created_at > st.at
        OR (nt.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)})
          AND NOT EXISTS (
            SELECT 1 FROM control_intents ni
            WHERE ni.target_turn_id = nt.id AND ni.kind = 'interrupt'))))
  ORDER BY st.at DESC LIMIT 1`;

/** That stop as a mark: stopped:<last turn>:<epoch second>, or null. */
export const personStopMark = (session: Expression) => sql`(
  SELECT 'stopped:' || (${lastTurnSequence(session, "mt")})
    || ':' || floor(extract(epoch FROM ps.at))::bigint
  FROM (${personStop(session)}) ps)`;

/**
 * `session`'s last turn once none is unfinished: idle:<turn>, and `:cut` after
 * it for one that did not complete. Null with no turn.
 */
export const endedTurnMark = (session: Expression) => sql`(
  SELECT 'idle:' || et.sequence || CASE et.status WHEN 'completed' THEN '' ELSE ':cut' END
  FROM turns et WHERE et.session_id = ${session}
  ORDER BY et.sequence DESC LIMIT 1)`;

/**
 * Whether `session` waits on a person since a turn before its first answer:
 * nothing of this context was saved, and its last turn gave none. The next
 * message starts it over (stoppedBeforeAnswer), so no decision is waited for.
 */
const unanswered = (session: SessionAlias, id: Expression) => sql`(
  ${session}.admission_state = 'recovery_required'
  AND (${session}.checkpoint_revision IS NULL
    OR ${session}.checkpoint_revision <= ${session}.context_reset_checkpoint_revision)
  AND (SELECT dt.status FROM turns dt
    WHERE dt.session_id = ${id} AND dt.delivery_started_at IS NOT NULL
      AND dt.status IN ('completed', 'failed', 'interrupted', 'outcome_unknown')
      AND dt.sequence > coalesce(${session}.context_reset_turn_sequence, 0)
    ORDER BY dt.sequence DESC LIMIT 1) IS DISTINCT FROM 'completed')`;

/**
 * What holds `session` whatever its turns say, as a mark with its last turn:
 * source_deleted, recovery, paused, or halted for one stopped with no person's
 * stop to name. Null for none. A park for a person's answer is no hold: the
 * request says it.
 */
export const sessionHoldMark = (session: SessionAlias, id: Expression) => sql`(
  SELECT hold.mark || ':' || (${lastTurnSequence(id, "rt")})
  FROM (SELECT CASE
    WHEN ${session}.source_deleted_at IS NOT NULL THEN 'source_deleted'
    WHEN ${unanswered(session, id)} THEN
      CASE WHEN NOT EXISTS (${personStop(id)}) THEN 'halted' END
    WHEN ${session}.admission_state = 'recovery_required' THEN 'recovery'
    WHEN ${session}.admission_state IN ('stopping', 'stopped') THEN 'halted'
    WHEN ${session}.admission_state IN ('pausing', 'paused')
      AND ${session}.pause_reason IS DISTINCT FROM 'awaiting_input' THEN 'paused'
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
