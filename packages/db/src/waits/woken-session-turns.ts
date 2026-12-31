import {
  TURN_TAKEN_ALONG_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { notTakenYet } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";

/**
 * The turns waits woke in their sessions, to select from as `t`. One a rest
 * kept from running went as the turn that took its input along did, and is in
 * line until one has.
 */
export const wokenSessionTurns = () => sql`(
  SELECT woken.session_id, woken.sequence, woken.created_at,
    woken.requester_auth, ran.id, ran.terminal_reason,
    coalesce(ran.status, 'queued') AS status,
    ran.sequence IS DISTINCT FROM woken.sequence AS taken_along
  FROM turns woken LEFT JOIN turns ran ON ran.session_id = woken.session_id
    AND ran.sequence = CASE
      WHEN woken.terminal_reason IS DISTINCT FROM ${TURN_TAKEN_ALONG_REASON}
        THEN woken.sequence
      WHEN NOT ${notTakenYet(sql.raw("woken"))} THEN woken.taken_along_by END
  WHERE woken.requester_auth ->> 'method' = 'wait')`;

/**
 * Whether the turn the outer `w`'s wait woke last, in its session, has not
 * ended yet. One before it that was set aside is told to no one any more.
 */
export const wokenTurnUnfinished = () => sql`coalesce((
  SELECT t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)})
  FROM ${wokenSessionTurns()} t WHERE t.session_id = w.session_id
    AND t.requester_auth ->> 'wait_id' = w.id::text
  ORDER BY t.sequence DESC LIMIT 1), false)`;

/**
 * Whether the session has no turn left to end. What is under way does what it
 * can first, and a woken turn in line behind it would start after a stop.
 */
export const sessionIdle = (sessionId: SQL) => sql<boolean>`NOT EXISTS (
  SELECT 1 FROM turns t WHERE t.session_id = ${sessionId}
    AND t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))`;
