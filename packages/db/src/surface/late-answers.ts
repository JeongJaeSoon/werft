import type { TurnRecord } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { encodeEventCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  afterTurnResultOf,
  afterTurnResults,
  type Expression,
  fromSessions,
  fromTurns,
  sessionHidden,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { replyKeyOf } from "./conversation-replies.ts";
import { AFTER_TURN_CLOSED_LINK_GRACE } from "./link-posting.ts";

/**
 * On a row never sent, as the answer it posts was given over a day before.
 * Its body's `late_event_id` is that answer's event, where a session gave it.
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
 * Whether outbox row `row` posts to a DM the answer of a turn that ended more
 * than a day ago: the DM is told nothing that old, and the web has it. Counted
 * from the turn's end, so what took days to do is posted once it is done. That
 * work was too old to begin is no answer: the DM is told.
 */
export const lateInDm = (row: SQL) => sql`(CASE
  WHEN ${row}.channel_id NOT LIKE 'D%' OR ${row}.dedupe_key LIKE 'after_turn:%'
    OR ${row}.body ->> 'tells' IS NOT DISTINCT FROM 'taskLate'
    THEN false
  WHEN ${row}.kind = 'conversation_reply' THEN coalesce((
    SELECT ct.ended_at FROM conversation_turns ct
    WHERE ct.id = ${row}.conversation_turn_id), ${row}.created_at)
      <= now() - ${AFTER_TURN_CLOSED_LINK_GRACE}
  WHEN ${row}.kind = 'reply' THEN coalesce((
    SELECT t.ended_at ${fromTurns("t")}
    WHERE t.session_id = ${row}.session_id
      AND t.sequence = ${row}.sources_turn), ${row}.created_at)
      <= now() - ${AFTER_TURN_CLOSED_LINK_GRACE}
  ELSE false END)`;

/** The event of the answer `row`, late in its DM, posts; NULL for a talk's. */
export const lateInDmEvent = (row: SQL) => sql`(CASE
  WHEN ${row}.kind = 'reply' AND ${lateInDm(row)} THEN (
    SELECT max(e.id) FROM events e
    JOIN turns t ON t.id = e.turn_id AND t.attempt_id = e.attempt_id
    WHERE e.session_id = ${row}.session_id AND e.type = 'result'
      AND (e.neutral ->> 'after_turn') IS NULL
      AND t.sequence = ${row}.sources_turn) END)`;

const closedLate = (keys: SQL) => sql<boolean>`EXISTS (
  SELECT 1 FROM slack_outbox late WHERE late.dedupe_key IN (${keys})
    AND late.error_code = ${ANSWER_LATE_CODE})`;

/** The answer of the conversation turn `turnId` was kept from Slack by a day. */
export const replyLate = (turnId: SQL) => closedLate(replyKeyOf(turnId));

/** The same of what the session's turn answered. */
export const sessionAnswerLate = (turn: { session: SQL; sequence: SQL }) =>
  closedLate(sql`SELECT 'reply:' || l.id || ':' || ${turn.sequence}
    FROM session_links l WHERE l.session_id = ${turn.session}`);

/** The same of after-turn result `e`, of turn `et`. */
export const afterTurnAnswerLate = () =>
  closedLate(sql`SELECT 'after_turn:' || l.id || ':' || et.sequence || ':'
      || e.source_sequence
    FROM session_links l WHERE l.session_id = e.session_id`);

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
 * Turns with the answers of theirs that no thread of the session got, as a day
 * had passed: closed as ANSWER_LATE_CODE for one thread, and not posted, or
 * still to be, in another.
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
            AND split_part(p.dedupe_key, ':', 1) = split_part(o.dedupe_key, ':', 1)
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
