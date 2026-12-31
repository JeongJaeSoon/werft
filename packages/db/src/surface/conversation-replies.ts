import type {
  ConversationTurnId,
  SlackEmojiAsk,
  UserLocale,
} from "@werft-ai/contracts";
import type {
  ConversationProposalStore,
  ConversationReplyEffect,
  ConversationReplyStore,
  ConversationRoutineProposalStore,
  StoredSourceSet,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { textLanguage } from "@werft-ai/system";
import { type SQL, sql } from "drizzle-orm";
import { dmTopicLinkedSince } from "../access-control/index.ts";
import {
  answerChannelsRead,
  replyAwaitsMirror,
  wokenTurns,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import type { SessionWait } from "../waits/index.ts";
import { answeredPersonLocale, turnNoticeLocale } from "./notice-locale.ts";
import {
  agentAppInstallJoin,
  slackDmTurnedOff,
} from "./slack-input-mirrors.ts";
import { slackUserOf } from "./wait-notices.ts";

/** One turn's answer row: the same turn twice enqueues once. */
export const conversationReplyDedupeKey = (turnId: ConversationTurnId) =>
  `conversation_reply:${turnId}`;

/** The same key of a turn id in SQL. */
export const replyKeyOf = (turnId: SQL) =>
  sql`('conversation_reply:' || ${turnId})`;

/**
 * The effect of a conversation turn's "reply" decision: its answer as an outbox
 * row of no session. Everything the row holds is the server's: the answer the
 * decision recorded, the topic's channel and thread, the turn's sources
 * (checked for deletes at send), and the requester the turn was written with.
 * Its closing AI line reads the language the thread's notices do (`noticeLocale`),
 * of whoever the answer is for (`answeredPersonLocale`), or the answer's own
 * where neither the agent nor a person has one.
 * One that asks what the work cannot go on without calls whoever asked for the
 * work, in a channel's thread: them alone, and no one where nobody asked.
 * An agent's own turn's "propose_task" decision is said here too, by
 * `proposals`, its effect, and a person's "propose_routine" by `routines`.
 */
export function createPostgresConversationReplies(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
  proposals: ConversationProposalStore,
  routines: ConversationRoutineProposalStore,
): ConversationReplyStore {
  return {
    async post(turnId): Promise<ConversationReplyEffect> {
      const [turn] = rowsOf<{
        workspace_id: string;
        agent_id: string;
        state: string;
        decision: string | null;
        answer_text: string | null;
        sources: StoredSourceSet | null;
        installation_id: string | null;
        channel_id: string | null;
        thread_ts: string | null;
        slack_app_id: string | null;
        requester_name: string | null;
        requested_with: SlackEmojiAsk | null;
        locale: UserLocale | null;
        awaits_mirror: boolean;
        muted: boolean;
        stopped: boolean;
        asked_back_of: SessionWait["askedBy"] | null;
      }>(
        await db.execute(sql`
          SELECT t.workspace_id, t.agent_id, t.state, t.decision,
            t.answer_text, t.sources,
            COALESCE(t.slack_installation_id, web.installation_id)
              AS installation_id,
            tp.slack_channel_id AS channel_id,
            CASE WHEN tp.floor THEN '' ELSE tp.slack_thread_ts END
              AS thread_ts,
            COALESCE((SELECT sa.id FROM slack_installations i
              JOIN slack_apps sa ON sa.app_id = i.app_id
              WHERE i.id = t.slack_installation_id
                AND (NOT tp.floor OR i.team_id = tp.slack_team_id)
                AND sa.agent_id = t.agent_id), web.slack_app_id) AS slack_app_id,
            u.display_name AS requester_name,
            (SELECT x.ask FROM conversation_engagements e
              JOIN slack_emoji_asks x ON x.agent_id = e.agent_id
                AND x.team_id = e.team_id AND x.channel_id = e.channel_id
                AND x.ts = e.ts
              WHERE e.conversation_turn_id = t.id AND e.kind = 'mention'
              LIMIT 1) AS requested_with,
            ${turnNoticeLocale(sql`t`, answeredPersonLocale(sql`t`))} AS locale,
            ${replyAwaitsMirror(sql`t`)} AS awaits_mirror,
            tp.muted_at IS NOT NULL AS muted,
            -- An emergency stop gave up what the turn decided to say.
            t.given_up_at IS NOT NULL AS stopped,
            -- A DM's person is told of every answer: none is called there.
            CASE WHEN t.needs_answer AND tp.conversation_kind = 'channel' THEN
              CASE WHEN t.requester_kind <> 'user' THEN (
                  SELECT jsonb_build_object(
                    'kind', woke.asked_by_kind, 'id', woke.asked_by_id)
                  FROM ${wokenTurns} woke WHERE woke.turn_id = t.id LIMIT 1)
                WHEN t.slack_subject ->> 'slackUserId' IS NULL THEN
                  jsonb_build_object('kind', 'user', 'id', t.requester_id)
                ELSE jsonb_build_object('kind', 'slack_user',
                  'id', t.slack_subject ->> 'slackUserId')
              END
            END AS asked_back_of
          FROM conversation_turns t
          JOIN conversation_topics tp ON tp.id = t.topic_id
          -- A web turn holds no install: its answer goes where the topic's
          -- mirror went, by the install a mirror of its thread would take.
          LEFT JOIN LATERAL (
            SELECT a.id AS slack_app_id, inst.id AS installation_id
            FROM conversation_topics wt
            ${agentAppInstallJoin({
              workspaceId: sql`t.workspace_id`,
              agentId: sql`t.agent_id`,
              teamId: sql`wt.slack_team_id`,
            })}
            WHERE wt.id = t.topic_id
              AND t.slack_installation_id IS NULL
              AND t.requester_kind = 'user'
              AND (wt.slack_thread_ts IS NOT NULL
                -- The talk has the DM and no thread: the answer goes under
                -- its question alone, not where only the web shows that.
                OR (wt.floor AND wt.slack_channel_id IS NOT NULL
                  AND EXISTS (SELECT 1 FROM conversation_turn_queue q
                    JOIN conversation_inputs wi ON wi.id = q.input_id
                    WHERE q.turn_id = t.id AND wi.slack_ts IS NOT NULL)))
              -- A DM's web turn is its person's own: the requester.
              AND (wt.conversation_kind <> 'dm' OR (
                NOT ${slackDmTurnedOff(sql`t.agent_id`)}
                AND ${dmTopicLinkedSince({
                  topic: sql`wt`,
                  workspaceId: sql`t.workspace_id`,
                  personUserId: sql`t.requester_id::uuid`,
                })}))
          ) web ON true
          LEFT JOIN users u
            ON t.requester_kind = 'user' AND u.id::text = t.requester_id
          WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'`),
      );
      if (turn?.stopped) return "none";
      // A proposal is said with its [Start], under the thread's rule.
      if (turn?.state === "decided" && turn.decision === "propose_task") {
        const effect = await proposals.propose(turnId);
        return effect === "proposed" ? "enqueued" : "none";
      }
      if (turn?.state === "decided" && turn.decision === "propose_routine") {
        const effect = await routines.propose(turnId);
        return effect === "proposed" ? "enqueued" : "none";
      }
      // Only a recorded reply posts; a turn a delete voided holds none.
      if (
        turn === undefined ||
        turn.state !== "decided" ||
        turn.decision !== "reply" ||
        turn.answer_text === null ||
        // `!mute`: the answer stays where the web shows it, none in Slack.
        turn.muted
      ) {
        return "none";
      }
      // First: a talk's DM is known before the question stands in it.
      if (turn.awaits_mirror) return "mirror_pending";
      if (
        turn.installation_id === null ||
        turn.slack_app_id === null ||
        turn.channel_id === null ||
        turn.thread_ts === null
      ) {
        return "no_thread";
      }
      const channelsRead = (await answerChannelsRead(db, [turnId])).get(turnId);
      const locale = turn.locale ?? textLanguage(turn.answer_text);
      const name = turn.requester_name?.replace(/\s+/g, " ").trim();
      const called =
        turn.asked_back_of === null
          ? null
          : await slackUserOf(
              db,
              { workspaceId: turn.workspace_id, askedBy: turn.asked_back_of },
              turn.installation_id,
            );
      const enqueued = await outbox.enqueue({
        workspaceId: turn.workspace_id,
        agentId: turn.agent_id,
        appId: turn.slack_app_id,
        installationId: turn.installation_id,
        kind: "conversation_reply",
        channelId: turn.channel_id,
        threadTs: turn.thread_ts,
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: {
          // Called once: an answer that names them already does it.
          text:
            called === null || turn.answer_text.includes(`<@${called}>`)
              ? turn.answer_text
              : `<@${called}> ${turn.answer_text}`,
          ...(called === null ? {} : { mention_user_ids: [called] }),
          ...(turn.thread_ts === "" && { in_talk: true as const }),
          ...(locale === null ? {} : { locale }),
          ...(name ? { requested_by: name } : {}),
          ...(turn.requested_with === null
            ? {}
            : { requested_with: turn.requested_with }),
          ...(channelsRead === undefined
            ? {}
            : { channels_read: channelsRead }),
        },
        dedupeKey: conversationReplyDedupeKey(turnId),
        sources: turn.sources,
        conversationTurnId: turnId,
      });
      return enqueued === "enqueued" ? "enqueued" : "duplicate";
    },
  };
}
