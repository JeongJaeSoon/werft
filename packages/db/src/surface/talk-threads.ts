import type {
  ConversationInputId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { PersonRoutinePassDeps } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  answersTalk,
  floorTopicOf,
  threadInSlack,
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
    /** Where the message is in Slack, for one written there. */
    post?: SlackPlace | null;
  },
): Promise<ConversationTopicId> {
  // Held while it is on no post yet too: its mirror is placed after this.
  const [web] = rowsOf<{ [Part in keyof SlackPlace]: string | null }>(
    await tx.execute(sql`
      SELECT i.slack_team_id AS "teamId", i.slack_channel_id AS "channelId",
        i.slack_ts AS ts
      FROM conversation_inputs i WHERE i.id = ${ask.inputId}::uuid
      FOR UPDATE`),
  );
  const post =
    web?.teamId && web.channelId && web.ts
      ? { teamId: web.teamId, channelId: web.channelId, ts: web.ts }
      : (ask.post ?? null);
  const under =
    post === null ? null : await threadUnderPost(tx, ask.topicId, post);
  await threadWorks(tx, under ?? ask.topicId, ask.sessionId);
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
    const topicId = await threadInSlack(tx, thread, {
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
 * Links the thread's work to its Slack thread, from when the turn asked for
 * it: all the work says is told there, its first answer too. Nothing for a
 * thread that is in no Slack thread, or whose Slack thread has other work.
 */
const linkThreadWork = (
  tx: Database,
  work: {
    turnId: ConversationTurnId;
    topicId: ConversationTopicId;
    sessionId: string;
  },
): Promise<void> =>
  linkInSlack(tx, work, {
    openedBy: sql`${turnOpener(work.turnId)}`,
    asker: sql`(SELECT q.release_id, q.requester_id::uuid AS user_id,
        q.ended_at AS since
      FROM conversation_turns q WHERE q.id = ${work.turnId}::uuid
        AND q.release_id IS NOT NULL AND q.ended_at IS NOT NULL)`,
  });

/**
 * Makes the session of a person's routine's run a new thread of their DM: the
 * Slack thread under the run's line where it has one, told all the run says
 * from `since` on.
 */
export async function threadOfRoutineRun(
  db: Database,
  run: Parameters<PersonRoutinePassDeps["thread"]>[0],
): Promise<void> {
  const floorTopicId = await floorTopicOf(db, run.conversationId);
  await db.transaction(async (tx) => {
    const topicId = await threadOfSession(tx, floorTopicId, run.sessionId);
    if (run.post === null) return;
    const inSlack = await threadInSlack(
      tx,
      {
        topic_id: topicId,
        floor_topic_id: floorTopicId,
        session_id: run.sessionId,
      },
      run.post,
    );
    await linkInSlack(
      tx,
      { topicId: inSlack, sessionId: run.sessionId },
      {
        openedBy: sql`${run.post.ts}`,
        asker: sql`(SELECT s.agent_release_id AS release_id,
            ${run.userId}::uuid AS user_id,
            ${new Date(run.since).toISOString()}::timestamptz AS since
          FROM sessions s WHERE s.id = ${run.sessionId}::uuid)`,
      },
    );
  });
}

/** `asker`: one row of a `release_id`, a `user_id` and `since` when. */
async function linkInSlack(
  tx: Database,
  work: { topicId: ConversationTopicId; sessionId: string },
  by: { openedBy: SQL; asker: SQL },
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
    SELECT gen_random_uuid(), th.workspace_id, th.workspace_id::text,
      ${work.sessionId}::uuid, ${install.id}::uuid, b.id,
      th.slack_channel_id || ':' || th.slack_thread_ts, th.slack_channel_id,
      th.slack_thread_ts, ${by.openedBy}, th.agent_id, asker.release_id,
      asker.user_id, asker.since
    FROM ${by.asker} asker
    JOIN conversation_topics th ON th.id = ${work.topicId}::uuid
    JOIN surface_bindings b ON b.installation_id = ${install.id}::uuid
      AND b.agent_id = th.agent_id AND b.surface_kind = 'dm'
      AND b.status = 'ready' AND b.revoked_at IS NULL
    ON CONFLICT DO NOTHING`);
}
