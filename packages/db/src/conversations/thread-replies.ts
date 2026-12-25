import type { ConversationTopicId } from "@werft-ai/contracts";
import { OVERHEARD_FRESH_MS } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { awaitingReplyJudgment } from "./conversation-judgments.ts";

/**
 * What the posts a person wrote in the topic's thread since `since` came to:
 * `turn`, a turn or an input of its session; `open`, one may still become a
 * turn, as it waits for its judgment or for the turn a judgment gave it; null
 * for neither. An overheard post makes no turn once it is no longer fresh, so
 * `open` ends by itself. A woken turn, and a bot's, came of no person's post.
 */
export async function repliesBecame(
  db: Database,
  topicId: ConversationTopicId,
  since: Date,
): Promise<"turn" | "open" | null> {
  const from = sql`${since.toISOString()}::timestamptz`;
  const fresh = sql`now() - make_interval(secs => ${OVERHEARD_FRESH_MS / 1000})`;
  const [row] = rowsOf<{ turn: boolean; open: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM conversation_turns t
          WHERE t.topic_id = tp.id AND t.created_at > ${from}
            AND t.requester_kind <> 'slack_bot'
            AND NOT EXISTS (SELECT 1 FROM inbound_events woke
              WHERE woke.conversation_turn_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM conversation_follow_ups woke
              WHERE woke.woken_turn_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM handoff_wakes woke
              WHERE woke.turn_id = t.id))
        OR EXISTS (SELECT 1 FROM conversation_inputs i
          WHERE i.topic_id = tp.id AND i.received_at > ${from}
            AND i.requester_kind <> 'slack_bot'
            AND i.turn_id IS NOT NULL) AS turn,
        EXISTS (SELECT 1 FROM conversation_inputs i
          LEFT JOIN judgment_batches b ON b.id = i.judgment_batch_id
          WHERE i.topic_id = tp.id AND i.received_at > ${from}
            AND i.turn_id IS NULL AND i.buffer_expires_at IS NOT NULL
            AND (${awaitingReplyJudgment()}
              OR (coalesce(b.state, 'judging') = 'judging'
                AND i.received_at > ${fresh})))
        OR EXISTS (SELECT 1 FROM conversation_judgments j
          WHERE j.agent_id = tp.agent_id
            AND j.slack_team_id = tp.slack_team_id
            AND j.slack_channel_id = tp.slack_channel_id
            AND j.created_at > greatest(${from}, ${fresh})
            AND j.decision = 'speak' AND j.turn_id IS NULL
            AND j.answer IS NULL AND j.start_result IS NULL) AS open
      FROM conversation_topics tp WHERE tp.id = ${topicId}::uuid`),
  );
  if (row === undefined) return null;
  return row.turn ? "turn" : row.open ? "open" : null;
}
