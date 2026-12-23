import { MENTION_TURN_LATE_LINE_MS } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";

// Imports nothing else from surface: the usage reader reads it, and
// surface/index.ts reaches the sessions domain, which reaches usage.

/** A mention's "trying again" line: one per input, however many tries. */
export const MENTION_RETRY_NOTICE_KEY_PREFIX = "mention_retry_notice:";
/**
 * A mention's "answered after what came first" line: one per input. Under
 * the retry line's prefix, so every slack role, an older one too, reads it
 * as a line about the try, not one of it; as are the lines below.
 */
export const MENTION_WAIT_NOTICE_KEY_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}wait:`;
/** A mention's "running late" line, then its "picked up" line: one each per input. */
export const MENTION_LATE_NOTICE_KEY_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}late:`;
export const MENTION_RESUMED_NOTICE_KEY_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}resumed:`;

/** Whether the input's "trying again" line was written, sent or not. */
export const retryLineWritten = (inputId: SQL) =>
  sql`EXISTS (SELECT 1 FROM slack_outbox o
    WHERE o.dedupe_key = ${MENTION_RETRY_NOTICE_KEY_PREFIX} || ${inputId}::text)`;

/** Whether the input's mention came in long enough ago to run late. */
export const cameInLate = (inputId: SQL, at: SQL = sql`now()`) =>
  sql`${receivedAt(inputId)}
    <= ${at} - ${MENTION_TURN_LATE_LINE_MS}::int * interval '1 millisecond'`;

// A mention or DM: a reply in a thread it is in, an overheard post and an
// operator's turn hold no mention.
export const mentionOf = (
  turn: SQL,
) => sql`EXISTS (SELECT 1 FROM conversation_engagements e
  WHERE e.conversation_turn_id = ${turn} AND e.kind = 'mention')`;
// When the mention came in, its first try: a try again does not start a wait over.
export const receivedAt = (inputId: SQL) => sql`(SELECT min(f.created_at)
  FROM conversation_turn_queue f WHERE f.input_id = ${inputId})`;

/**
 * Mention tries still in their queue `MENTION_TURN_LATE_LINE_MS` before `at`
 * (the database's clock unless given) after their mention came in: how many,
 * and when the oldest's mention came in (null with none).
 */
export function mentionsWaitingLate(at: SQL = sql`now()`) {
  const late = sql`FROM conversation_turn_queue q
    JOIN conversation_turns t ON t.id = q.turn_id
    WHERE q.state = 'queued' AND t.origin = 'm2'
      AND t.slack_installation_id IS NOT NULL AND ${mentionOf(sql`t.id`)}
      AND ${cameInLate(sql`q.input_id`, at)}`;
  return {
    mentionsWaiting: sql<number>`(SELECT count(*) ${late})`.mapWith(Number),
    mentionsWaitingSince:
      sql<Date | null>`(SELECT min(${receivedAt(sql`q.input_id`)}) ${late})`.mapWith(
        // Not called for a null.
        (value): Date | null => new Date(value),
      ),
  };
}
