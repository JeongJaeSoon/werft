import type {
  ConversationInputId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import {
  answersTalk,
  threadOfSession,
  threadUnderPost,
  threadWorks,
  turnOpener,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { insertDmBindingRow } from "./dm-rows.ts";
import { agentAppInstallJoin } from "./slack-input-mirrors.ts";

type SlackPlace = { teamId: string; channelId: string; ts: string };

/**
 * Whether the post of outbox row `o` is told in the DM as well as in the
 * thread it goes to: what came of a message of the talk, and what the agent
 * needs of the person for it.
 */
export const toldInTalkToo = () => sql`((o.kind IN ('reply', 'failure_notice')
    OR (o.kind = 'input_notice' AND o.dedupe_key LIKE 'prompt:%'))
  AND ${answersTalk({ session: sql`o.session_id`, turn: sql`o.sources_turn` })}
  AND EXISTS (SELECT 1 FROM conversation_topics th
    WHERE th.session_id = o.session_id AND th.slack_channel_id = o.channel_id
      AND th.slack_thread_ts = o.thread_ts))`;

/**
 * The thread the work of a web message is in, the message's row held: with the
 * Slack thread under its post where it has one, so that Slack shows the work
 * too. A post still on its way brings it later (`threadsOfPost`).
 */
export async function threadOfWebWork(
  tx: Database,
  ask: {
    turnId: ConversationTurnId;
    topicId: ConversationTopicId;
    inputId: ConversationInputId;
    sessionId: string;
  },
): Promise<ConversationTopicId> {
  const [asked] = rowsOf<{
    floor: boolean;
    team_id: string | null;
    channel_id: string | null;
    ts: string | null;
  }>(
    await tx.execute(sql`
      SELECT tp.floor, i.slack_team_id AS team_id,
        i.slack_channel_id AS channel_id, i.slack_ts AS ts
      FROM conversation_inputs i, conversation_topics tp
      WHERE i.id = ${ask.inputId}::uuid AND tp.id = ${ask.topicId}::uuid
      FOR UPDATE OF i`),
  );
  const under =
    asked?.floor && asked.team_id && asked.channel_id && asked.ts
      ? await threadUnderPost(tx, ask.topicId, {
          teamId: asked.team_id,
          channelId: asked.channel_id,
          ts: asked.ts,
        })
      : null;
  const own = under ?? (asked?.floor ? null : ask.topicId);
  if (own !== null) await threadWorks(tx, own, ask.sessionId);
  const topicId = await threadOfSession(tx, ask.topicId, ask.sessionId);
  await linkThreadWork(tx, { ...ask, topicId });
  return topicId;
}

/**
 * Once a web message is in Slack: the thread whose work it opened meanwhile is
 * the Slack thread under its post, and the work is linked there.
 */
export async function threadsOfPost(
  tx: Database,
  inputId: ConversationInputId,
): Promise<void> {
  const threads = rowsOf<{
    turn_id: ConversationTurnId;
    topic_id: ConversationTopicId;
    floor_topic_id: ConversationTopicId;
    session_id: string;
    team_id: string;
    channel_id: string;
    ts: string;
  }>(
    await tx.execute(sql`
      SELECT ts.turn_id, th.id AS topic_id, mt.floor_topic_id, th.session_id,
        i.slack_team_id AS team_id, i.slack_channel_id AS channel_id,
        i.slack_ts AS ts
      FROM conversation_message_threads mt
      JOIN conversation_inputs i ON i.id = mt.message_id
        AND i.slack_ts IS NOT NULL
      JOIN conversation_topics th ON th.id = mt.topic_id
        AND th.slack_thread_ts IS NULL
      JOIN conversation_turn_sessions ts ON ts.session_id = th.session_id
      JOIN conversation_turn_queue q ON q.turn_id = ts.turn_id
        AND q.input_id = mt.message_id
      WHERE mt.message_id = ${inputId}::uuid`),
  );
  for (const thread of threads) {
    const topicId = await placeThread(tx, thread, {
      teamId: thread.team_id,
      channelId: thread.channel_id,
      ts: thread.ts,
    });
    await linkThreadWork(tx, {
      turnId: thread.turn_id,
      topicId,
      sessionId: thread.session_id,
    });
  }
}

/**
 * Gives the thread its Slack thread. Where a reply there made that thread's
 * topic first, the work and its messages go to it, and the thread's id with
 * them.
 */
async function placeThread(
  tx: Database,
  thread: {
    topic_id: ConversationTopicId;
    floor_topic_id: ConversationTopicId;
    session_id: string;
  },
  post: SlackPlace,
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

/**
 * Links the thread's work to its Slack thread, from when the turn asked for
 * it: all the work says is told there, its first answer too. Nothing for a
 * thread that is in no Slack thread, or whose Slack thread has other work.
 */
async function linkThreadWork(
  tx: Database,
  work: {
    turnId: ConversationTurnId;
    topicId: ConversationTopicId;
    sessionId: string;
  },
): Promise<void> {
  const [install] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT inst.id FROM conversation_topics th
      ${agentAppInstallJoin({
        workspaceId: sql`th.workspace_id`,
        agentId: sql`th.agent_id`,
        teamId: sql`th.slack_team_id`,
      })}
      WHERE th.id = ${work.topicId}::uuid AND th.slack_thread_ts IS NOT NULL
        AND th.session_id = ${work.sessionId}::uuid`),
  );
  if (install === undefined) return;
  await insertDmBindingRow(tx, install.id);
  await tx.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, session_id,
      installation_id, surface_binding_id, surface_ref, channel_id, thread_id,
      opened_by_ts, agent_id, release_id, created_by, created_at)
    SELECT gen_random_uuid(), t.workspace_id, t.workspace_id::text,
      ${work.sessionId}::uuid, ${install.id}::uuid, b.id,
      th.slack_channel_id || ':' || th.slack_thread_ts, th.slack_channel_id,
      th.slack_thread_ts, ${turnOpener(work.turnId)}, t.agent_id, t.release_id,
      t.requester_id::uuid, t.ended_at
    FROM conversation_turns t
    JOIN conversation_topics th ON th.id = ${work.topicId}::uuid
    JOIN surface_bindings b ON b.installation_id = ${install.id}::uuid
      AND b.agent_id = t.agent_id AND b.surface_kind = 'dm'
      AND b.status = 'ready' AND b.revoked_at IS NULL
    WHERE t.id = ${work.turnId}::uuid AND t.release_id IS NOT NULL
      AND t.ended_at IS NOT NULL
    ON CONFLICT DO NOTHING`);
}
