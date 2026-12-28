import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/**
 * Removes each stretch of a talk's summary that a Slack post was among the
 * sources of. The delete and edit marks call it in their transaction, which
 * holds the post's mark lock: a write naming the post waits for it, then sees
 * the mark. What is left of the stretch's messages is summed up again. An edit
 * (`editedAt`) leaves a stretch written after it, which was made of the new
 * text.
 */
export async function dropTopicSummariesOfSource(
  tx: Database,
  mark: { workspaceId: string; teamId: string; channelId: string; ts: string },
  editedAt?: Date,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM conversation_topic_summaries ts
    USING conversation_topics tp
    WHERE tp.id = ts.topic_id AND tp.workspace_id = ${mark.workspaceId}::uuid
      AND ts.id IN (
        SELECT src.summary_id FROM conversation_topic_summary_sources src
        WHERE src.slack_ts <> '' AND src.slack_ts = ${mark.ts}
          AND src.slack_team_id = ${mark.teamId}
          AND src.slack_channel_id = ${mark.channelId})
      ${
        editedAt === undefined
          ? sql``
          : sql`AND ts.written_at < ${editedAt.toISOString()}::timestamptz`
      }`);
}

/**
 * Removes the summary of each of `topics`, and each stretch of a talk made of
 * a message that went to one of them.
 */
export async function dropTopicSummariesOfTopics(
  tx: Database,
  topics: SQL,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM conversation_topic_summaries ts
    WHERE ts.topic_id IN (${topics}) OR ts.id IN (
      SELECT src.summary_id FROM conversation_message_threads mt
      JOIN conversation_topic_summary_sources src
        ON src.message_id = mt.message_id
      WHERE mt.topic_id IN (${topics}))`);
}

/**
 * Ends the talk that is one of `topics`: the next message written outside a
 * thread begins another, and this one is read as a thread from here on.
 */
export async function endFloorsOf(tx: Database, topics: SQL): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_topics SET floor = false, slack_team_id = NULL,
      slack_channel_id = NULL, slack_placed_at = NULL
    WHERE floor AND id IN (${topics})`);
}
