import type { ConversationTurnId, SessionId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Keeps the task session a conversation turn opened, in the transaction that
 * records the turn's `opened` effect.
 */
export async function recordOpenedSession(
  tx: Database,
  turnId: ConversationTurnId,
  sessionId: SessionId,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO conversation_turn_sessions (turn_id, session_id)
    VALUES (${turnId}::uuid, ${sessionId}::uuid)`);
}

/** The session the turn opened; null for none. */
export async function sessionOpenedBy(
  db: Database,
  turnId: ConversationTurnId,
): Promise<string | null> {
  const [opened] = rowsOf<{ session_id: string }>(
    await db.execute(sql`
      SELECT session_id FROM conversation_turn_sessions
      WHERE turn_id = ${turnId}::uuid ORDER BY created_at, session_id LIMIT 1`),
  );
  return opened?.session_id ?? null;
}

/**
 * The newest session a web message of the topic opened, which is the topic's
 * work where v0.8.0 opened it: that version notes it on the turn alone.
 */
export const openedOnWebIn = (topicId: SQL): SQL => sql`(
  SELECT ts.session_id FROM conversation_turns ot
  JOIN conversation_turn_sessions ts ON ts.turn_id = ot.id
  WHERE ot.topic_id = ${topicId} AND ot.slack_installation_id IS NULL
  ORDER BY ts.created_at DESC, ts.session_id LIMIT 1)`;

/**
 * Whether turn `t` of a talk opened a session for message `input` that is in
 * no thread of the talk.
 */
export const openedInNoThread = (t: SQL, input: SQL): SQL => sql`(
  ${t}.task_effect = 'opened'
  AND EXISTS (SELECT 1 FROM conversation_turn_sessions ts
    WHERE ts.turn_id = ${t}.id)
  AND EXISTS (SELECT 1 FROM conversation_topics tp
    WHERE tp.id = ${t}.topic_id AND tp.floor)
  AND NOT EXISTS (SELECT 1 FROM conversation_message_threads mt
    WHERE mt.message_id = ${input}))`;

/**
 * The conversation turns that opened any of the sessions `sessionIds` (a
 * query of session ids) selects, each once however many it opened, as rows
 * of `turn_id`.
 */
export function turnsOpening(sessionIds: SQL): SQL {
  return sql`SELECT DISTINCT turn_id FROM conversation_turn_sessions
    WHERE session_id IN (${sessionIds})`;
}
