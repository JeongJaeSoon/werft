import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { dropWebAddressesOfTopics, emptyTalkTold } from "../sessions/index.ts";
import { hidesTopic, proposalOfHidden } from "./hidden-conversations.ts";
import { dropTopicSummariesOfTopics } from "./topic-summaries.ts";

/**
 * The ids of the look-around proposals made of a post in the hidden thread.
 * Asked before the thread's messages go, as those tell which posts were in it.
 */
export const proposalsOfHidden = (hiddenId: string): SQL => sql`(
  SELECT p.id FROM task_proposals p
  WHERE ${proposalOfHidden(sql`hc.id = ${hiddenId}::uuid`)})`;

/**
 * The ids of the messages of a talk that are deleted with the threads `topics`
 * names: those that went there, and the one a Slack thread is under. Not one
 * that is also in a thread which stays; it goes with the last of them.
 */
export const messagesGoneTo = (topics: SQL): SQL => sql`
  SELECT went.id FROM (
    SELECT mt.message_id AS id FROM conversation_message_threads mt
    WHERE mt.topic_id IN (${topics})
    UNION SELECT i.id FROM conversation_topics th
    JOIN conversation_inputs i ON i.workspace_id = th.workspace_id
      AND i.agent_id = th.agent_id
      AND i.slack_team_id = th.slack_team_id
      AND i.slack_channel_id = th.slack_channel_id
      AND i.slack_ts = th.slack_thread_ts
    WHERE th.id IN (${topics})
    UNION SELECT q.input_id FROM conversation_topics th
    JOIN conversation_engagements e ON e.workspace_id = th.workspace_id
      AND e.team_id = th.slack_team_id AND e.channel_id = th.slack_channel_id
      AND e.ts = th.slack_thread_ts AND e.agent_id = th.agent_id
      AND e.kind = 'mention'
    JOIN conversation_turn_queue q ON q.turn_id = e.conversation_turn_id
    WHERE th.id IN (${topics})) went
  WHERE NOT EXISTS (
    SELECT 1 FROM conversation_message_threads o
    JOIN conversation_topics tp ON tp.id = o.topic_id
    WHERE o.message_id = went.id AND o.moved_at IS NULL
      AND o.topic_id NOT IN (${topics})
      AND NOT EXISTS (SELECT 1 FROM hidden_conversations hc
        WHERE ${hidesTopic} AND hc.state IN ('deleting', 'deleted'))
    -- Looked up for each message: as a join it may read every thread for each.
    OFFSET 0)`;

/** The ids of the turns that answer the messages `messages` names. */
export const turnsAnswering = (messages: SQL): SQL =>
  sql`SELECT q.turn_id FROM conversation_turn_queue q
    WHERE q.input_id IN (${messages})`;

const handedOn = sql`EXISTS (
  SELECT 1 FROM agent_handoffs h WHERE h.giver_turn_id = q.turn_id)`;

/**
 * Those of `turnsAnswering` that go with their message, of a thread that is
 * deleted: not one that handed work on. That work goes on, and what comes back
 * of it is brought to the talk by what the turn had read.
 */
export const turnsGoneWith = (messages: SQL): SQL =>
  sql`${turnsAnswering(messages)} AND NOT ${handedOn}`;

/** The others of `turnsAnswering`, which `emptyTurns` is for. */
export const turnsEmptiedWith = (messages: SQL): SQL =>
  sql`${turnsAnswering(messages)} AND ${handedOn}`;

/**
 * Whether input `i` is what `deleteInputs` leaves of a message, or as good as
 * that: one written on the web, its place in Slack known, and no text.
 */
export const WORDS_GONE = sql`(i.client_message_id IS NOT NULL
  AND i.slack_ts IS NOT NULL AND i.conversation_turn_id IS NULL
  AND i.body IS NOT DISTINCT FROM '')`;

/** The ids among `inputs` that still have words, in an order of their own. */
export const inputsWithWords = (inputs: SQL): SQL =>
  sql`SELECT i.id::text AS id FROM conversation_inputs i
    WHERE i.id IN (${inputs}) AND NOT ${WORDS_GONE}
    ORDER BY i.topic_id, i.seq`;

/**
 * Empties what sessions that stay were told of the talk before they began,
 * where it holds one of the messages `inputs` names or one that `turns` answer.
 */
export const forgetToldOf = (
  tx: Database,
  of: { topics: SQL; inputs: SQL; turns: SQL },
): Promise<void> =>
  emptyTalkTold(tx, {
    sessions: sql`SELECT th.session_id FROM conversation_topics tp
      JOIN conversation_topics th ON th.conversation_id = tp.conversation_id
      WHERE tp.id IN (${of.topics}) AND th.session_id IS NOT NULL`,
    inputs: of.inputs,
    posts: sql`SELECT e.team_id, e.channel_id, e.ts
      FROM conversation_engagements e
      WHERE e.conversation_turn_id IN (${of.turns})`,
  });

/**
 * Deletes messages taken in, once nothing points at them, each with the turn
 * row that holds its text. Of one written on the web, its place in Slack is
 * left: work that was told of it names it by its id alone, and is judged by
 * whether Slack deleted the post there.
 */
export async function deleteInputs(tx: Database, inputs: SQL): Promise<void> {
  // Locked first, in a statement of its own: the next one then sees the turn
  // row `moveWebInputTexts` was giving to an input meanwhile.
  await tx.execute(sql`
    SELECT i.id FROM conversation_inputs i WHERE i.id IN (${inputs})
    ORDER BY i.id FOR UPDATE`);
  await tx.execute(sql`
    WITH going AS MATERIALIZED (
      SELECT i.id, i.conversation_turn_id AS text_id,
        i.client_message_id IS NOT NULL AND i.slack_ts IS NOT NULL AS placed
      FROM conversation_inputs i WHERE i.id IN (${inputs})
      ORDER BY i.id FOR UPDATE),
    gone AS (
      DELETE FROM conversation_inputs i USING going
      WHERE i.id = going.id AND NOT going.placed),
    emptied AS (
      UPDATE conversation_inputs i SET body = '', body_sha256 = NULL,
        conversation_turn_id = NULL, not_started_reason = NULL,
        time_zone = NULL, web_session_id = NULL
      FROM going WHERE i.id = going.id AND going.placed
        AND (NOT ${WORDS_GONE} OR num_nonnulls(i.not_started_reason,
          i.time_zone, i.web_session_id) > 0))
    DELETE FROM conversation_turns
    WHERE id IN (SELECT text_id FROM going)`);
}

/**
 * Empties turns that stay after their message is deleted: what each decided,
 * read, proposed and looks at again goes; its places stay. The rows other
 * folders keep of a turn are theirs to delete.
 */
export async function emptyTurns(tx: Database, turns: SQL): Promise<void> {
  await tx.execute(sql`
    DELETE FROM conversation_turn_repository_reads WHERE turn_id IN (${turns})`);
  await tx.execute(sql`
    DELETE FROM web_task_drafts WHERE turn_id IN (${turns})`);
  await tx.execute(sql`
    DELETE FROM task_proposals WHERE turn_id IN (${turns})`);
  await tx.execute(sql`
    DELETE FROM conversation_follow_ups WHERE armed_turn_id IN (${turns})`);
  // As it was handed to its run, sealed.
  await tx.execute(sql`
    UPDATE conversation_turn_queue SET turn_nonce = NULL,
      turn_ciphertext = NULL, input_kept_until = NULL
    WHERE state IN ('ended', 'forgotten') AND turn_id IN (${turns})`);
  // A proposed routine's draft is there as long as its turn says it made one.
  await tx.execute(sql`
    UPDATE conversation_turns SET answer_text = NULL, decision_reason = NULL,
      task_draft = NULL,
      routine_draft = CASE WHEN routine_draft IS NOT NULL THEN '{}'::jsonb END
    WHERE id IN (${turns})`);
}

/** Deletes turns, once their messages are gone, with all that is theirs. */
export async function deleteTurns(tx: Database, turns: SQL): Promise<void> {
  await tx.execute(sql`
    DELETE FROM conversation_engagements
    WHERE conversation_turn_id IN (${turns})`);
  await tx.execute(sql`
    DELETE FROM conversation_turns WHERE id IN (${turns})`);
}

/**
 * Deletes what the topics `topics` names hold, for a deletion of their
 * conversation with `sessionIds`: each turn with all it read, proposed and
 * waited for, each message taken in, which posts were, and the web addresses
 * met. The topics stay: they hold no words, and are how the cost of their
 * model calls is known to be of a hidden conversation. Whatever points at an
 * input goes before.
 */
export async function deleteTopicContents(
  tx: Database,
  topics: SQL,
  sessionIds: readonly string[],
): Promise<void> {
  await dropTopicSummariesOfTopics(tx, topics);
  await dropWebAddressesOfTopics(tx, topics);
  await tx.execute(sql`
    DELETE FROM conversation_message_threads
    WHERE floor_topic_id IN (${topics})`);
  await tx.execute(sql`
    DELETE FROM conversation_engagements
    WHERE session_id = ANY(${`{${sessionIds.join(",")}}`}::uuid[])`);
  await deleteInputs(
    tx,
    sql`SELECT i.id FROM conversation_inputs i WHERE i.topic_id IN (${topics})`,
  );
  await deleteTurns(
    tx,
    sql`SELECT ct.id FROM conversation_turns ct WHERE ct.topic_id IN (${topics})`,
  );
}
