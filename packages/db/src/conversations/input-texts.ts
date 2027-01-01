import {
  CHANNEL_READ_WITHHELD_VALUES,
  type ConversationInputId,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { readOfUpdate } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Reads inputs' text again from where it points: a web input's from its turn
 * row, a buffered message's from its own (as a web input's from before it had
 * a turn row, until `moveWebInputTexts` gives it one). The one place a reader
 * of an input's text goes through; one it cannot read is not in the map.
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

/** The id, as text, of the turn `o` is one of `POSTS_OF_TURN` for, else null. */
export const TURN_OF_POST = sql`substring(o.dedupe_key FROM
  '^(?:conversation_reply|task_proposal|routine_proposal|channel_introduction):([0-9a-f-]{36})$')`;

/** POST_DELETED for the answer, or proposal's card, of the turn `ct`. */
export const ANSWER_DELETED = sql`EXISTS (
  SELECT 1 FROM slack_outbox o WHERE ${POSTS_OF_TURN} AND ${POST_DELETED})`;

/**
 * Whether a channel read whose `refused` column this is gave its turn posts: a
 * read refused did not; one withheld since, for whatever reason, did.
 */
export const wasRead = (refused: SQL): SQL =>
  sql`(${refused} IS NULL OR ${refused} IN (${sqlLiterals(CHANNEL_READ_WITHHELD_VALUES)}))`;

/**
 * Whether the turn `ct` was told of work done in a channel other than its own,
 * or of a package update closed to guests.
 */
export const toldWorkElsewhere = () => sql`EXISTS (
  SELECT 1 FROM agent_work_reads wr
  JOIN conversations wc ON wc.id = ct.conversation_id
  WHERE wr.turn_id = ct.id
    AND ((wr.channel_ids <@ ARRAY[wc.channel_id]) IS NOT TRUE
      OR ${readOfUpdate(sql`wr`)}))`;

/** Whether the turn `ct` read a channel other than its own, or such work. */
const readElsewhere = () => sql`(EXISTS (
  SELECT 1 FROM conversation_turn_channel_reads cr
  JOIN conversations cc ON cc.id = ct.conversation_id
  WHERE cr.turn_id = ct.id
    AND ${wasRead(sql`cr.refused`)}
    AND cr.channel_id IS DISTINCT FROM cc.channel_id)
  OR ${toldWorkElsewhere()})`;

/**
 * What the turn `ct` left that no one was shown (why it decided so, the task
 * it drafted), as another turn may have it: nothing of one that read another
 * channel or such work. The turn given it would have no such read of its own to
 * be judged by, so it is not judged again here: it is never handed on.
 */
export const leftForLaterTurns = (left: SQL): SQL =>
  sql`CASE WHEN NOT ${readElsewhere()} THEN ${left} END`;

// A reply's row may hold a line of the server's instead, so the text is
// compared, past the call it may open with (`conversation-replies.ts`).
const ANSWER_POSTED = sql`EXISTS (
  SELECT 1 FROM slack_outbox o
  WHERE ${POSTS_OF_TURN}
    AND ${TAKEN_BY_SLACK}
    AND o.body ->> 'text' IN (ct.answer_text,
      concat('<@', o.body #>> '{mention_user_ids,0}', '> ', ct.answer_text)))`;

/** A talk's people read its answers in the console, whatever Slack took. */
const ANSWER_SHOWN = sql`(${ANSWER_POSTED} OR EXISTS (
  SELECT 1 FROM conversations talk
  WHERE talk.id = ct.conversation_id AND talk.kind IN ('dm', 'team')))`;

type TurnAnswers = Map<ConversationTurnId, { text: string; posted: boolean }>;

/**
 * Reads conversation turns' answers again from where they point: today the
 * turn row itself. The one place a reader of an answer's text goes through;
 * a turn with none, or gone, is not in the map. `posted`: whether the answer
 * went up in the turn's thread, as its reply or its proposal's card.
 */
export const turnAnswerTexts = (
  tx: Database,
  turnIds: readonly ConversationTurnId[],
): Promise<TurnAnswers> => answersWhere(tx, turnIds, sql`true`);

/**
 * The same for another turn to read: of one that read another channel, only
 * an answer that was shown.
 */
export const answersForLaterTurns = (
  tx: Database,
  turnIds: readonly ConversationTurnId[],
): Promise<TurnAnswers> =>
  answersWhere(tx, turnIds, sql`(NOT ${readElsewhere()} OR ${ANSWER_SHOWN})`);

async function answersWhere(
  tx: Database,
  turnIds: readonly ConversationTurnId[],
  where: SQL,
): Promise<TurnAnswers> {
  if (turnIds.length === 0) return new Map();
  const rows = rowsOf<{
    id: ConversationTurnId;
    answer: string | null;
    posted: boolean;
  }>(
    await tx.execute(sql`
      SELECT ct.id, ct.answer_text AS answer, ${ANSWER_POSTED} AS posted
      FROM conversation_turns ct
      WHERE ct.id = ANY(${`{${turnIds.join(",")}}`}::uuid[]) AND ${where}`),
  );
  return new Map(
    rows.flatMap(({ id, answer, posted }) =>
      answer === null ? [] : [[id, { text: answer, posted }]],
    ),
  );
}
