import type { TurnRecord } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { encodeEventCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  afterTurnResultOf,
  afterTurnResults,
  type Expression,
  fromSessions,
  sessionHidden,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { AFTER_TURN_CLOSED_LINK_GRACE } from "./link-posting.ts";

/**
 * On a row never sent, as the answer it posts was given after its turn over a
 * day before. Its body's `late_event_id` is that answer's event.
 */
export const ANSWER_LATE_CODE = "answer_late";

/**
 * The answer outbox row `row`, of `session`, posts, when an engine gave it after
 * its turn more than AFTER_TURN_CLOSED_LINK_GRACE ago: its event's id, else
 * NULL. Counted from the answer, not from what was asked, nor from when the row
 * was written.
 */
export const lateAnswer = (row: SQL, session: Expression) => sql`(
  CASE WHEN ${row}.dedupe_key LIKE 'after_turn:%' THEN (
    SELECT max(e.id) ${afterTurnResults("e", "et")}
    WHERE ${afterTurnResultOf("e", session, "0")}
      AND et.sequence = ${row}.sources_turn
      AND e.source_sequence::text = split_part(${row}.dedupe_key, ':', 4)
      AND e.created_at <= now() - ${AFTER_TURN_CLOSED_LINK_GRACE}) END)`;

/**
 * Row `row` is what an engine said after a turn ended, of an agent turned off
 * since or a session deleted since. It is closed, so neither turning the agent
 * on nor restoring the session posts it late.
 */
export const lateOfGone = (row: SQL) => sql`(
  ${row}.dedupe_key LIKE 'after_turn:%' AND (NOT EXISTS (
    SELECT 1 FROM agents la
    WHERE la.id = ${row}.agent_id AND la.status = 'active'
  ) OR EXISTS (
    SELECT 1 ${fromSessions("s")}
    WHERE s.id = ${row}.session_id AND ${sessionHidden("s")})))`;

/** Whether a send of a late answer had been tried, by its row's claims. */
export const lateTried = (attempts: number): { late: "tried" | "untried" } => ({
  late: attempts > 0 ? "tried" : "untried",
});

/**
 * Turns with the answers given after them that no thread of the session got,
 * as a day had passed: closed as ANSWER_LATE_CODE for one thread, and
 * not posted, or still to be, in another.
 */
export async function withLateAnswers<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  records: T[],
): Promise<T[]> {
  const rows = rowsOf<{ turn: number; event_id: string }>(
    await db.execute(sql`
      SELECT DISTINCT o.sources_turn AS turn,
        (o.body ->> 'late_event_id')::bigint AS event_id
      FROM slack_outbox o
      WHERE o.session_id = ${sessionId}::uuid
        AND o.error_code = ${ANSWER_LATE_CODE}
        AND o.body ->> 'late_event_id' IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox p
          WHERE p.session_id = o.session_id
            AND p.dedupe_key LIKE 'after_turn:%'
            AND p.sources_turn = o.sources_turn
            AND split_part(p.dedupe_key, ':', 4) = split_part(o.dedupe_key, ':', 4)
            AND p.status IN ('pending', 'sending', 'sent', 'uncertain'))
      ORDER BY 1, 2`),
  );
  if (rows.length === 0) return records;
  return records.map((turn) => {
    const slack_late_answers = rows
      .filter((row) => row.turn === Number(turn.turn_id))
      .map((row) => encodeEventCursor(Number(row.event_id)));
    return slack_late_answers.length === 0 || turn.source_deleted_at !== null
      ? turn
      : { ...turn, slack_late_answers };
  });
}
