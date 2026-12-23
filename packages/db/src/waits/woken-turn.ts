import { sql } from "drizzle-orm";
import { budgetRefusedOnTurn } from "../sessions/index.ts";

const wokenByWait = sql`"turns".requester_auth ->> 'method' = 'wait'`;

/** The Werft user whose wait woke the outer statement's turn; null for any other turn. */
export const wokenTurnAsker = sql<string | null>`(
  SELECT w.asked_by_id::uuid FROM agent_waits w
  WHERE ${wokenByWait} AND w.session_id = "turns".session_id
    AND w.id::text = "turns".requester_auth ->> 'wait_id'
    AND w.asked_by_kind = 'user')`;

/**
 * Whether the outer statement's turn, once completed, is the last of what a
 * wait woke: it armed none after it, and the budget cut no call of it short,
 * which has the wait judged again.
 */
export const turnEndsWait = sql<boolean>`coalesce(${wokenByWait}
  AND NOT ${budgetRefusedOnTurn(sql`"turns".session_id`, sql`"turns".id`)}
  AND NOT EXISTS (SELECT 1 FROM agent_waits w
    WHERE w.session_id = "turns".session_id
      AND w.armed_turn_sequence = "turns".sequence
      AND w.end_reason IS DISTINCT FROM 'cancelled_by_agent'), false)`;
