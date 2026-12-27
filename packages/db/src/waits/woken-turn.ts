import type { WaitId } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { CANCELLED_TRY } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sqlList } from "../schema-shared.ts";
import {
  budgetRefusedOnTurn,
  UNSETTLED_TURN_STATUSES,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { lastWoken } from "./stop-holds.ts";

const wokenByWait = sql`"turns".requester_auth ->> 'method' = 'wait'`;

/** The Werft user whose wait woke the outer statement's turn; null for any other turn. */
export const wokenTurnAsker = sql<string | null>`(
  SELECT w.asked_by_id::uuid FROM agent_waits w
  WHERE w.id = ("turns".requester_auth ->> 'wait_id')::uuid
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

/**
 * Whether a turn the ended wait woke was at work as it ended, which goes on
 * to its end. A thread's turn is at work until what it decided is done, so
 * its answer may still come.
 */
export async function workWentOn(db: Database, id: WaitId): Promise<boolean> {
  const [row] = rowsOf<{ went_on: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM turns t
        WHERE t.session_id = w.session_id
          AND t.requester_auth ->> 'method' = 'wait'
          AND t.requester_auth ->> 'wait_id' = w.id::text
          AND (t.status IN (${sql.raw(sqlList(UNSETTLED_TURN_STATUSES))})
            OR t.ended_at > w.ended_at)
      ) OR EXISTS (
        SELECT 1 FROM conversation_turns t
        WHERE t.id = ${lastWoken}
          AND t.end_reason IS DISTINCT FROM ${CANCELLED_TRY}
          AND (t.state IN ('received', 'running') OR t.ended_at > w.ended_at
            OR (t.state = 'decided'
              AND coalesce(t.slack_status_reset_at > w.ended_at, true)))
      ) AS went_on
      FROM agent_waits w
      WHERE w.id = ${id}::uuid AND w.state = 'ended'`),
  );
  return row?.went_on === true;
}
