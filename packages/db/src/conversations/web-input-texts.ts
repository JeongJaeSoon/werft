import type { ConversationInputId } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { WORDS_GONE } from "./topic-contents.ts";

const MOVE_BATCH = 500;

/**
 * Gives a turn row, which holds its text, to each web input that has its text
 * on its own row alone, but for one whose words were deleted. Run at each API
 * start, a batch per statement in id order, so no input stays locked for long
 * and a second API waits rather than writing a second turn. Returns the inputs
 * moved.
 */
export async function moveWebInputTexts(db: Database): Promise<number> {
  let moved = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows = rowsOf<{ id: ConversationInputId }>(
      await db.execute(sql`
        WITH due AS (
          SELECT i.id, gen_random_uuid() AS turn_id, i.workspace_id, i.agent_id,
            t.conversation_id, i.topic_id, i.requester_kind, i.requester_id,
            i.body, i.received_at
          FROM conversation_inputs i
          JOIN conversation_topics t ON t.id = i.topic_id
          WHERE i.client_message_id IS NOT NULL
            AND i.conversation_turn_id IS NULL AND NOT ${WORDS_GONE}
            AND i.id > ${after}::uuid
          ORDER BY i.id
          LIMIT ${MOVE_BATCH}
          FOR UPDATE OF i
        ), turn AS (
          INSERT INTO conversation_turns (
            id, workspace_id, agent_id, conversation_id, topic_id, origin,
            state, requester_kind, requester_id, input_text, created_at)
          SELECT turn_id, workspace_id, agent_id, conversation_id, topic_id,
            'web_input', 'received', requester_kind, requester_id, body,
            received_at
          FROM due
        )
        UPDATE conversation_inputs i
        SET conversation_turn_id = due.turn_id,
          body_sha256 = sha256(convert_to(due.body, 'UTF8'))
        FROM due WHERE i.id = due.id
        RETURNING i.id`),
    );
    if (rows.length === 0) return moved;
    moved += rows.length;
    after = rows.reduce((last, { id }) => (id > last ? id : last), after);
  }
}
