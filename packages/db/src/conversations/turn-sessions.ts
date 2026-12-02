import type { ConversationTurnId, SessionId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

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

/**
 * The conversation turns that opened any of the sessions `sessionIds` (a
 * query of session ids) selects, each once however many it opened, as rows
 * of `turn_id`.
 */
export function turnsOpening(sessionIds: SQL): SQL {
  return sql`SELECT DISTINCT turn_id FROM conversation_turn_sessions
    WHERE session_id IN (${sessionIds})`;
}
