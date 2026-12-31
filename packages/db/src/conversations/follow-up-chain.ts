import type { ConversationTurnDecision } from "@werft-ai/contracts";
import {
  BOT_TALK_SAME_SHAPE_TIMES,
  type FollowUpChain,
  type FollowUpChainReads,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * When a person last posted in the topic's thread, as a SQL value: any post
 * the inbox took in that is not a bot's. In a DM with no Slack thread, when
 * its person last wrote. Null when none is known.
 */
export const personPostedAt = (agentId: SQL, topicId: SQL) => sql`greatest((
  SELECT max(e.received_at)
  FROM conversation_topics tp
  JOIN slack_apps sa ON sa.agent_id = ${agentId}
  JOIN slack_inbound_events e ON e.team_id = tp.slack_team_id
    AND e.from_bot IS NOT TRUE
    AND e.conversation_key = sa.id::text || ':' || tp.slack_channel_id
      || ':' || tp.slack_thread_ts
  WHERE tp.id = ${topicId}), (
  SELECT greatest(
    (SELECT max(i.received_at) FROM conversation_inputs i
      WHERE i.topic_id = tp.id AND i.client_message_id IS NOT NULL),
    (SELECT max(to_timestamp(e.ts::float8)) FROM conversation_turns et
      JOIN conversation_engagements e ON e.conversation_turn_id = et.id
        AND e.kind = 'mention'
      WHERE et.topic_id = tp.id))
  FROM conversation_topics tp
  WHERE tp.id = ${topicId} AND tp.conversation_kind = 'dm'
    AND tp.slack_thread_ts IS NULL))`;

/**
 * A thread's chain of woken turns: when a person last posted there or set a
 * follow-up again after a restart, and the last turns follow-ups woke after
 * that, oldest first. No more turns are read than the rule counts. A try the
 * line ended untaken never ran and is none of them.
 */
export async function followUpChain(
  db: Database,
  { agentId, topicId }: Parameters<FollowUpChainReads["chainOf"]>[0],
): Promise<FollowUpChain> {
  const [row] = rowsOf<{
    last_person_at: number | null;
    turns: {
      decision: ConversationTurnDecision | null;
      answer_text: string | null;
    }[];
  }>(
    await db.execute(sql`
      WITH person AS (
        SELECT greatest(${personPostedAt(sql`${agentId}::uuid`, sql`${topicId}::uuid`)}, (
          SELECT max(again.created_at) FROM conversation_follow_ups again
          WHERE again.agent_id = ${agentId}::uuid
            AND again.topic_id = ${topicId}::uuid
            AND again.rearmed_from IS NOT NULL)) AS at
      )
      SELECT (extract(epoch FROM person.at) * 1000)::float8 AS last_person_at,
        (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'decision', t.decision, 'answer_text', t.answer_text)
            ORDER BY t.created_at, t.id), '[]'::jsonb)
          FROM (
            SELECT t.id, t.decision, t.answer_text, t.created_at
            FROM conversation_turns t
            WHERE t.topic_id = ${topicId}::uuid AND t.ended_at IS NOT NULL
              AND (person.at IS NULL OR t.created_at > person.at)
              AND EXISTS (SELECT 1 FROM conversation_follow_ups woke
                WHERE woke.woken_turn_id = t.id)
            ORDER BY t.created_at DESC, t.id DESC
            LIMIT ${BOT_TALK_SAME_SHAPE_TIMES}) t) AS turns
      FROM person`),
  );
  return {
    lastPersonAt: row?.last_person_at ?? null,
    thread: (row?.turns ?? []).map((turn) => ({
      by: "woken_turn",
      decision: turn.decision,
      answerText: turn.answer_text,
    })),
  };
}
