import type { ConversationTopicId } from "@werft-ai/contracts";
import type { AskedTurn } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackInboundEvents } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { replyKeyOf } from "./conversation-replies.ts";

/**
 * The turns a Slack user asked for in a topic, oldest first, each with the
 * post that asked for it and the reply it ended on. None while the topic is
 * muted, or while its agent's rollout is not on: no answer is taken there.
 */
export async function turnsAskedBy(
  db: Database,
  asker: {
    workspaceId: string;
    agentId: string;
    topicId: ConversationTopicId;
    slackUserId: string;
  },
): Promise<AskedTurn[]> {
  const rows = rowsOf<{
    asked_ts: string;
    answered_ts: string | null;
    installation_id: string;
  }>(
    await db.execute(sql`
      SELECT e.ts AS asked_ts, t.slack_installation_id AS installation_id,
        CASE WHEN t.decision = 'reply' THEN (
          SELECT o.slack_ts FROM slack_outbox o
          WHERE o.dedupe_key = ${replyKeyOf(sql`t.id`)} AND o.status = 'sent'
        ) END AS answered_ts
      FROM conversation_turns t
      JOIN conversation_topics tp ON tp.id = t.topic_id
      JOIN agents a ON a.id = t.agent_id
      JOIN conversation_engagements e ON e.conversation_turn_id = t.id
        AND e.kind = 'mention'
      WHERE t.topic_id = ${asker.topicId}::uuid
        AND t.workspace_id = ${asker.workspaceId}::uuid
        AND t.agent_id = ${asker.agentId}::uuid
        AND t.requester_kind = 'user'
        AND t.slack_subject ->> 'slackUserId' = ${asker.slackUserId}
        AND t.slack_installation_id IS NOT NULL
        AND tp.muted_at IS NULL AND a.conversation_rollout = 'on'
      ORDER BY t.created_at, t.id`),
  );
  return rows.map((row) => ({
    askedTs: row.asked_ts,
    answeredTs: row.answered_ts,
    installationId: row.installation_id,
  }));
}

/** When the post an inbox event is of was written; null for no such event. */
export async function inboundEventTime(
  db: Database,
  appId: string,
  eventId: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ at: slackInboundEvents.eventTime })
    .from(slackInboundEvents)
    .where(
      and(
        eq(slackInboundEvents.appId, appId),
        eq(slackInboundEvents.eventId, eventId),
      ),
    )
    .limit(1);
  return row?.at ?? null;
}
