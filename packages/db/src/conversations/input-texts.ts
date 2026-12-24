import type {
  ConversationInputId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Reads inputs' text again from where it points: a web input's from its turn
 * row (or its own, for one taken before 0345 without a turn row), a buffered message's from
 * its row. The one place a reader of an input's text goes through; one it
 * cannot read is not in the map.
 */
export async function inputTexts(
  tx: Database,
  inputIds: readonly ConversationInputId[],
): Promise<Map<ConversationInputId, string>> {
  if (inputIds.length === 0) return new Map();
  const rows = rowsOf<{ id: ConversationInputId; body: string | null }>(
    await tx.execute(sql`
      SELECT i.id, COALESCE(ct.input_text, i.body) AS body
      FROM conversation_inputs i
      LEFT JOIN conversation_turns ct ON ct.id = i.conversation_turn_id
      WHERE i.id = ANY(${`{${inputIds.join(",")}}`}::uuid[])`),
  );
  return new Map(
    rows.flatMap((row) => (row.body === null ? [] : [[row.id, row.body]])),
  );
}

/** Whether Slack took the outbox row `o`: its text is in its thread. */
export const TAKEN_BY_SLACK = sql`o.status = 'sent'`;

/**
 * Whether Slack deleted the post of the outbox row `o`. An agent reads its own
 * words no longer than the people of the thread do; the console's record keeps
 * them.
 */
export const POST_DELETED = sql`EXISTS (
  SELECT 1 FROM deleted_sources od
  JOIN slack_installations oi ON oi.id = o.installation_id
  WHERE od.workspace_id = o.workspace_id AND od.team_id = oi.team_id
    AND od.channel_id = o.channel_id AND od.ts = o.slack_ts)`;

/**
 * The outbox rows `o` that put up what the conversation turn `ct` said, of the
 * many it may have: a line on how it goes is none. The keys are the surface's
 * (conversationReplyDedupeKey and its like).
 */
export const POSTS_OF_TURN = sql`o.dedupe_key IN ('conversation_reply:' || ct.id::text,
  'task_proposal:' || ct.id::text, 'routine_proposal:' || ct.id::text,
  'channel_introduction:' || ct.id::text)`;

/** POST_DELETED for the answer, or proposal's card, of the turn `ct`. */
export const ANSWER_DELETED = sql`EXISTS (
  SELECT 1 FROM slack_outbox o WHERE ${POSTS_OF_TURN} AND ${POST_DELETED})`;

/**
 * Reads conversation turns' answers again from where they point: today the
 * turn row itself. The one place a reader of an answer's text goes through;
 * a turn with none, or gone, is not in the map. `posted`: whether the answer
 * went up in the turn's thread, as its reply or its proposal's card.
 */
export async function turnAnswerTexts(
  tx: Database,
  turnIds: readonly ConversationTurnId[],
): Promise<Map<ConversationTurnId, { text: string; posted: boolean }>> {
  if (turnIds.length === 0) return new Map();
  const rows = rowsOf<{
    id: ConversationTurnId;
    answer: string | null;
    posted: boolean;
  }>(
    // A reply's row may hold a line of the server's instead, so the text is
    // compared.
    await tx.execute(sql`
      SELECT ct.id, ct.answer_text AS answer, EXISTS (
        SELECT 1 FROM slack_outbox o
        WHERE ${POSTS_OF_TURN}
          AND ${TAKEN_BY_SLACK}
          AND o.body ->> 'text' = ct.answer_text) AS posted
      FROM conversation_turns ct
      WHERE ct.id = ANY(${`{${turnIds.join(",")}}`}::uuid[])`),
  );
  return new Map(
    rows.flatMap(({ id, answer, posted }) =>
      answer === null ? [] : [[id, { text: answer, posted }]],
    ),
  );
}
