import type {
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { AskedTurn } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { wokenTurns } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  agentHandoffs,
  handoffMessages,
  slackInboundEvents,
  slackOutbox,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { replyKeyOf } from "./conversation-replies.ts";

export { answersNotReadSaid, tellAnswerNotRead } from "./answer-notices.ts";

/**
 * The turns a Slack user asked for in a topic, oldest first, each with the
 * post that asked for it and the reply it ended on. One woken by what came
 * back of work handed on for that post is among them. None while the topic is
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
    turn_id: ConversationTurnId;
    asked_ts: string;
    answered_ts: string | null;
    installation_id: string;
  }>(
    await db.execute(sql`
      SELECT asked.id AS turn_id, e.ts AS asked_ts,
        t.slack_installation_id AS installation_id,
        CASE WHEN t.decision = 'reply' THEN (
          SELECT o.slack_ts FROM slack_outbox o
          WHERE o.dedupe_key = ${replyKeyOf(sql`t.id`)} AND o.status = 'sent'
        ) END AS answered_ts
      FROM conversation_turns asked
      JOIN conversation_topics tp ON tp.id = asked.topic_id
      JOIN agents a ON a.id = asked.agent_id
      JOIN conversation_engagements e ON e.conversation_turn_id = asked.id
        AND e.kind = 'mention'
      JOIN conversation_turns t ON t.topic_id = asked.topic_id
        AND t.agent_id = asked.agent_id
        AND (t.id = asked.id OR EXISTS (
          SELECT 1 FROM ${wokenTurns} woke
          WHERE woke.turn_id = t.id AND woke.method = 'handoff_turn'
            AND woke.source_ts = e.ts))
      WHERE asked.topic_id = ${asker.topicId}::uuid
        AND asked.workspace_id = ${asker.workspaceId}::uuid
        AND asked.agent_id = ${asker.agentId}::uuid
        AND asked.requester_kind = 'user'
        AND asked.slack_subject ->> 'slackUserId' = ${asker.slackUserId}
        AND t.slack_installation_id IS NOT NULL
        AND tp.muted_at IS NULL AND a.conversation_rollout = 'on'
      ORDER BY t.created_at, t.id`),
  );
  return rows.map((row) => ({
    turnId: row.turn_id,
    askedTs: row.asked_ts,
    answeredTs: row.answered_ts,
    installationId: row.installation_id,
  }));
}

/**
 * The posts in a topic that say work handed on waits for the answer of the
 * person who asked for it, as somebody else had answered.
 */
export async function waitsSaid(
  db: Database,
  topicId: ConversationTopicId,
): Promise<string[]> {
  const rows = await db
    .select({ ts: slackOutbox.slackTs })
    .from(handoffMessages)
    .innerJoin(agentHandoffs, eq(agentHandoffs.id, handoffMessages.handoffId))
    .innerJoin(
      slackOutbox,
      eq(
        slackOutbox.dedupeKey,
        replyKeyOf(sql`${handoffMessages.askerAwaitedTurnId}`),
      ),
    )
    .where(
      and(
        eq(agentHandoffs.giverTopicId, topicId),
        eq(slackOutbox.status, "sent"),
      ),
    );
  return rows.flatMap(({ ts }) => (ts === null ? [] : [ts]));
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
