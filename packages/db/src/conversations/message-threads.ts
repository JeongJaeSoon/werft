import { randomUUID } from "node:crypto";
import type {
  ConversationInputId,
  ConversationTopicId,
  ConversationTurnId,
  MessageThreadPlacer,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { answeredTurn, fromTurns } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { directSourceDeletedAt } from "./deleted-sources.ts";
import { openedOnWebIn } from "./turn-sessions.ts";

/**
 * Whether turn `turn` of `session` answers a message of the talk that is still
 * in the session's thread, itself, by going on with the turn that did, or at a
 * time that turn set. What was asked in the thread is answered there alone.
 */
export const answersTalk = (of: { session: SQL; turn: SQL }) => sql`EXISTS (
  SELECT 1 ${fromTurns("ot")}
  JOIN conversation_topics tw ON tw.session_id = ot.session_id
  JOIN conversation_message_threads tm ON tm.topic_id = tw.id
    AND tm.moved_at IS NULL
    AND tm.session_turn = ${answeredTurn(sql`ot`)}
  WHERE ot.session_id = ${of.session} AND ot.sequence = ${of.turn})`;

/**
 * The person's words of the talk that turn `turn` of `session` answers in a
 * thread that was there before them. Null for the message that opened the
 * thread, which stands above it, and for one deleted in Slack.
 */
export const talkWordsAnswered = (of: {
  session: SQL;
  turn: SQL;
  workspaceId: SQL;
}) => sql`(
  SELECT t.message ${fromTurns("t")}
  WHERE t.session_id = ${of.session} AND t.sequence > 1
    AND t.sequence = (SELECT ${answeredTurn(sql`ot`)}
      ${fromTurns("ot")}
      WHERE ot.session_id = ${of.session} AND ot.sequence = ${of.turn})
    AND ${answersTalk(of)}
    AND ${directSourceDeletedAt(sql`t.sources`, of.workspaceId)} IS NULL)`;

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
 * says so, the one whose Slack thread the session is linked to, the one whose
 * web message opened it, or a new one in no Slack thread yet.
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
                AND l.thread_id = th.slack_thread_ts))
          OR (th.session_id IS NULL
            AND ${openedOnWebIn(sql`th.id`)} = ${sessionId}::uuid))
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

/**
 * Gives the thread its Slack thread. Where a reply there made that thread's
 * topic first, the work and its messages go to it, and the thread's id with
 * them.
 */
export async function threadInSlack(
  tx: Database,
  thread: {
    topic_id: ConversationTopicId;
    floor_topic_id: ConversationTopicId;
    session_id: string;
  },
  post: PostPlace,
): Promise<ConversationTopicId> {
  try {
    await tx.transaction((sp) =>
      sp.execute(sql`
        UPDATE conversation_topics SET slack_team_id = ${post.teamId},
          slack_channel_id = ${post.channelId}, slack_thread_ts = ${post.ts}
        WHERE id = ${thread.topic_id}::uuid`),
    );
    return thread.topic_id;
  } catch (error) {
    if (!findPgError(error, "23505")) throw error;
  }
  const taken = await threadUnderPost(tx, thread.floor_topic_id, post);
  if (taken === null) return thread.topic_id;
  await tx.execute(sql`
    UPDATE conversation_topics SET session_id = NULL
    WHERE id = ${thread.topic_id}::uuid`);
  await threadWorks(tx, taken, thread.session_id);
  await tx.execute(sql`
    UPDATE conversation_message_threads mt SET topic_id = ${taken}::uuid
    WHERE topic_id = ${thread.topic_id}::uuid
      AND NOT EXISTS (SELECT 1 FROM conversation_message_threads o
        WHERE o.message_id = mt.message_id AND o.topic_id = ${taken}::uuid)`);
  return taken;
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
 * `sessionTurn` is the turn of the thread's work the message became.
 */
export async function placeTurnMessage(
  tx: Database,
  turnId: ConversationTurnId,
  topicId: string,
  by: MessageThreadPlacer,
  sessionTurn: SQL,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO conversation_message_threads (
      message_id, floor_topic_id, topic_id, placed_by, session_turn)
    SELECT q.input_id, tp.id, ${topicId}::uuid, ${by}, ${sessionTurn}
    FROM conversation_turns t
    JOIN conversation_turn_queue q ON q.turn_id = t.id
    JOIN conversation_topics tp ON tp.id = t.topic_id AND tp.floor
    WHERE t.id = ${turnId}::uuid AND q.input_id IS NOT NULL
    ON CONFLICT (message_id, topic_id) DO UPDATE SET
      placed_by = excluded.placed_by, placed_at = now(), moved_at = NULL,
      session_turn = excluded.session_turn, undo_turn = NULL
    WHERE conversation_message_threads.moved_at IS NOT NULL`);
}

/** Notes that a message is in the thread no more, and what undoes it there. */
export async function moveOutOfThread(
  tx: Database,
  moved: {
    messageId: ConversationInputId;
    topicId: ConversationTopicId;
    undoTurn: string | null;
  },
): Promise<void> {
  const undoTurn = moved.undoTurn === null ? null : Number(moved.undoTurn);
  await tx.execute(sql`
    UPDATE conversation_message_threads
    SET moved_at = now(), undo_turn = ${undoTurn}::int
    WHERE message_id = ${moved.messageId}::uuid
      AND topic_id = ${moved.topicId}::uuid AND moved_at IS NULL`);
}

/** Another one each time the message is placed in a thread or moved out. */
export async function talkMessageVersion(
  db: Database,
  messageId: ConversationInputId,
): Promise<string> {
  const [row] = rowsOf<{ version: string }>(
    await db.execute(sql`
      SELECT coalesce(max(extract(epoch FROM greatest(placed_at, moved_at))
        * 1000000), 0)::bigint::text AS version
      FROM conversation_message_threads
      WHERE message_id = ${messageId}::uuid`),
  );
  return row?.version ?? "0";
}
