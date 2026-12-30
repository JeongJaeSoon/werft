import {
  BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
  TURN_BUDGET_EXCEEDED_REASON,
  type WaitHeldCause,
} from "@werft-ai/contracts";
import { WAIT_SAME_FAILURE_TIMES } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { turnEventsKept } from "../sessions/index.ts";
import { wokenSessionTurns } from "./woken-session-turns.ts";

/** Why a woken turn did none of its work. */
export type WokenTurnCause = Exclude<WaitHeldCause, "mixed"> | "failed";

/**
 * Of a turn `t`: the first refusal it met that says of what (`limits` for a
 * budget no longer charged), or that it failed; null for one that worked.
 * `unrefused` is said of one a budget ended with no refusal of it on record.
 */
const causeOfTurn = (unrefused: SQL) => sql<WokenTurnCause | null>`coalesce((
  SELECT CASE
    WHEN e.payload->>'budget_owner' = 'agent' THEN 'budget'
    WHEN e.payload->>'session_limit' = 'spend' THEN 'session_limit'
    WHEN e.payload->>'session_limit' = 'unknown_price_tokens' THEN 'unknown_price'
    ELSE 'limits'
  END
  FROM events e
  WHERE e.session_id = t.session_id AND e.turn_id = t.id
    AND e.type = 'error'
    AND e.payload->>'code' = ${BUDGET_ACCOUNT_REFUSED_EVENT_CODE}
    AND (e.payload ? 'budget_owner' OR e.payload ? 'session_limit')
  ORDER BY e.id LIMIT 1),
  CASE
    WHEN t.terminal_reason = ${TURN_BUDGET_EXCEEDED_REASON} THEN ${unrefused}
    WHEN t.status = 'failed' THEN 'failed'
  END)`;

export const wokenTurnCause = causeOfTurn(sql`'session_limit'`);

/**
 * What `is` says of `t`, the turn the wait on the row `wait` woke last in its
 * session; null when it woke none.
 */
export const lastWokenTurnOf = (wait: SQL, is: SQL) => sql`(
  SELECT ${is} FROM ${wokenSessionTurns()} t
  WHERE t.session_id = ${wait}.session_id
    AND t.requester_auth ->> 'wait_id' = ${wait}.id::text
  ORDER BY t.sequence DESC LIMIT 1)`;

/** Whether a woken turn `t` ended with its work done. */
export const didItsWork = sql`(
  t.status = 'completed' AND ${wokenTurnCause} IS NULL)`;

/**
 * Why the woken turns of a `same_failure` hold did nothing, when the model
 * was refused to any of them: of the session's last ones up to `heldAt` and
 * since a person last wrote, as many as stop a wait. The same checks failing
 * stop it one turn sooner, with no turn for the last failure, so a turn that
 * worked before those is passed over. Null when one of those worked, and
 * when none was refused. One whose events are gone says no single limit.
 */
export const heldCauseOf = (
  sessionId: SQL,
  heldAt: SQL,
): SQL<WaitHeldCause | null> => sql<WaitHeldCause | null>`(
  SELECT CASE
    WHEN count(*) < ${WAIT_SAME_FAILURE_TIMES - 1}
      OR bool_or(woken.cause IS NULL AND woken.back < ${WAIT_SAME_FAILURE_TIMES})
      OR bool_and(woken.cause = 'failed')
      THEN NULL
    WHEN bool_or(woken.cause = 'failed') THEN 'mixed'
    WHEN count(DISTINCT woken.cause) = 1 THEN min(woken.cause)
    ELSE 'limits'
  END
  FROM (
    SELECT ${causeOfTurn(sql`CASE WHEN ${turnEventsKept("t")} THEN 'session_limit' ELSE 'limits' END`)} AS cause,
      row_number() OVER (ORDER BY t.sequence DESC) AS back
    FROM turns t
    WHERE t.session_id = ${sessionId}
      AND t.requester_auth ->> 'method' = 'wait'
      AND t.created_at <= ${heldAt}
      AND NOT EXISTS (SELECT 1 FROM turns p
        WHERE p.session_id = t.session_id AND p.sequence > t.sequence
          AND p.sent_by_person AND p.created_at <= ${heldAt})
    ORDER BY t.sequence DESC LIMIT ${WAIT_SAME_FAILURE_TIMES}) woken)`;

/** The cause of the outer `w` while it is held for `same_failure`. */
export const heldCauseOfWait = sql<WaitHeldCause | null>`(CASE
  WHEN w.state = 'held' AND w.held_reason = 'same_failure'
  THEN ${heldCauseOf(sql`w.session_id`, sql`w.held_at`)} END)`;
