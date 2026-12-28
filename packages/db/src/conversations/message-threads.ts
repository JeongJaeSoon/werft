import { randomUUID } from "node:crypto";
import type {
  ConversationTopicId,
  ConversationTurnId,
  MessageThreadPlacer,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** Where a message of a talk stands in Slack. */
type PostPlace = { teamId: string; channelId: string; ts: string };

/**
 * The thread under a talk's message that is in Slack: the topic of the Slack
 * thread its post opens. Null when `floorTopicId` is no talk.
 */
export async function threadUnderPost(
  tx: Database,
  floorTopicId: string,
  post: PostPlace,
): Promise<ConversationTopicId | null> {
  await tx.execute(sql`
    INSERT INTO conversation_topics (
      id, workspace_id, agent_id, conversation_id, conversation_kind,
      slack_team_id, slack_channel_id, slack_thread_ts)
    SELECT ${randomUUID()}::uuid, tp.workspace_id, tp.agent_id,
      tp.conversation_id, tp.conversation_kind, ${post.teamId},
      ${post.channelId}, ${post.ts}
    FROM conversation_topics tp WHERE tp.id = ${floorTopicId}::uuid AND tp.floor
    ON CONFLICT DO NOTHING`);
  const [thread] = rowsOf<{ id: ConversationTopicId }>(
    await tx.execute(sql`
      SELECT th.id FROM conversation_topics tp
      JOIN conversation_topics th ON th.agent_id = tp.agent_id
        AND th.conversation_id = tp.conversation_id
        AND th.slack_team_id = ${post.teamId}
        AND th.slack_channel_id = ${post.channelId}
        AND th.slack_thread_ts = ${post.ts}
      WHERE tp.id = ${floorTopicId}::uuid AND tp.floor`),
  );
  return thread?.id ?? null;
}

/**
 * The thread of a talk's conversation whose work `sessionId` is: the one that
 * says so, the one whose Slack thread the session is linked to, or a new one
 * in no Slack thread yet.
 */
export async function threadOfSession(
  tx: Database,
  floorTopicId: string,
  sessionId: string,
): Promise<ConversationTopicId> {
  const found = async () =>
    rowsOf<{ id: ConversationTopicId; session_id: string | null }>(
      await tx.execute(sql`
        SELECT th.id, th.session_id FROM conversation_topics tp
        JOIN conversation_topics th ON th.conversation_id = tp.conversation_id
          AND NOT th.floor
        WHERE tp.id = ${floorTopicId}::uuid AND (
          th.session_id = ${sessionId}::uuid
          OR (th.session_id IS NULL AND th.slack_thread_ts IS NOT NULL
            AND EXISTS (SELECT 1 FROM session_links l
              JOIN slack_installations i ON i.id = l.installation_id
              WHERE l.session_id = ${sessionId}::uuid
                AND l.agent_id = th.agent_id
                AND i.team_id = th.slack_team_id
                AND l.channel_id = th.slack_channel_id
                AND l.thread_id = th.slack_thread_ts)))
        ORDER BY th.session_id NULLS LAST, th.created_at LIMIT 1`),
    )[0];
  let thread = await found();
  if (thread === undefined) {
    await tx.execute(sql`
      INSERT INTO conversation_topics (
        id, workspace_id, agent_id, conversation_id, conversation_kind,
        session_id)
      SELECT ${randomUUID()}::uuid, tp.workspace_id, tp.agent_id,
        tp.conversation_id, tp.conversation_kind, ${sessionId}::uuid
      FROM conversation_topics tp WHERE tp.id = ${floorTopicId}::uuid
      ON CONFLICT DO NOTHING`);
    thread = await found();
  }
  if (thread === undefined) {
    throw new Error(`session ${sessionId} is another conversation's thread`);
  }
  if (thread.session_id === null) {
    await threadWorks(tx, thread.id, sessionId);
  }
  return thread.id;
}

/** Notes the session as the thread's work; one it has already stays. */
export async function threadWorks(
  tx: Database,
  topicId: string,
  sessionId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE conversation_topics SET session_id = ${sessionId}::uuid
    WHERE id = ${topicId}::uuid AND NOT floor AND session_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM conversation_topics o
        WHERE o.session_id = ${sessionId}::uuid)`);
}

/**
 * Notes that the message a turn of a talk answers went to the thread. One
 * placed there before, or moved out and back, is there from now on. Nothing
 * for a turn of a thread: its messages are in the thread already.
 */
export async function placeTurnMessage(
  tx: Database,
  turnId: ConversationTurnId,
  topicId: string,
  by: MessageThreadPlacer,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO conversation_message_threads (
      message_id, floor_topic_id, topic_id, placed_by)
    SELECT q.input_id, tp.id, ${topicId}::uuid, ${by}
    FROM conversation_turns t
    JOIN conversation_turn_queue q ON q.turn_id = t.id
    JOIN conversation_topics tp ON tp.id = t.topic_id AND tp.floor
    WHERE t.id = ${turnId}::uuid AND q.input_id IS NOT NULL
    ON CONFLICT (message_id, topic_id) DO UPDATE SET
      placed_by = excluded.placed_by, placed_at = now(), moved_at = NULL
    WHERE conversation_message_threads.moved_at IS NOT NULL`);
}
