import { type SQL, sql } from "drizzle-orm";

/**
 * Whether an engagement of the agent (alias `e`), one `which` keeps, is in the
 * Slack thread and before `ts`: the thread's first message, a message an input
 * holds, or one a conversation turn answers, which keeps no input. The one
 * answer to "did the agent take part in this thread before this post".
 */
export const threadEngagedBefore = (
  thread: Record<
    "workspaceId" | "agentId" | "teamId" | "channelId" | "threadTs" | "ts",
    SQL
  >,
  which: SQL,
) => sql`EXISTS (
  SELECT 1 FROM conversation_engagements e
  WHERE e.agent_id = ${thread.agentId}
    AND e.workspace_id = ${thread.workspaceId}
    AND e.team_id = ${thread.teamId} AND e.channel_id = ${thread.channelId}
    AND ${which} AND e.ts::numeric < ${thread.ts}::numeric
    AND (e.ts = ${thread.threadTs} OR EXISTS (
      SELECT 1 FROM conversation_inputs ei
      JOIN conversation_topics et ON et.id = ei.topic_id
      WHERE ei.agent_id = e.agent_id AND ei.slack_team_id = e.team_id
        AND ei.slack_channel_id = e.channel_id AND ei.slack_ts = e.ts
        AND et.slack_thread_ts = ${thread.threadTs}) OR EXISTS (
      SELECT 1 FROM conversation_turns en
      JOIN conversation_topics et ON et.id = en.topic_id
      WHERE en.id = e.conversation_turn_id
        AND et.slack_thread_ts = ${thread.threadTs})))`;
