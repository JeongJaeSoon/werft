import { randomUUID } from "node:crypto";
import type {
  ConversationId,
  ConversationRollout,
  ConversationTopicId,
  ConversationTurnId,
  TaskProposalId,
  UserLocale,
} from "@werft-ai/contracts";
import {
  type ConversationProposalStore,
  type ConversationTaskDraft,
  type StoredSourceSet,
  type SurfaceOutboxBody,
  taskProposalSkip,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  createPostgresTaskProposalStore,
  proposalEffectWriter,
  wokenTurnSource,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { heardListen } from "./dm-rows.ts";
import { handedPostTaken } from "./handed-posts.ts";
import { cardLocale, noticeLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/** One turn's proposal row: the same turn twice enqueues once. */
export const taskProposalDedupeKey = (turnId: ConversationTurnId) =>
  `task_proposal:${turnId}`;

/** What a proposal's card says its [Start] opens. */
export const startsOf = (
  { changes }: ConversationTaskDraft,
  newThread: boolean,
): NonNullable<SurfaceOutboxBody["starts"]> => ({
  changes,
  new_thread: newThread,
});

// A Slack ts is the second its message was posted in, and a counter.
const postedAt = (ts: string) => Math.floor(Number(ts) * 1000);

/**
 * The effect of an agent's own turn's "propose_task" decision: the proposal,
 * open, and its post with the [Start], written together with what became of
 * the decision, or that alone. Everything is the server's: the words and
 * draft the decision recorded, the topic's channel and thread, the message
 * the turn was made of, and the turn's sources (checked for deletes at send).
 * `openForMs`: how long a proposal opened now stays open, as the
 * installation says.
 */
export function createPostgresConversationProposals(
  db: Database,
  options: { openForMs: () => Promise<number> },
): ConversationProposalStore {
  return {
    propose: async (turnId) => {
      const openForMs = await options.openForMs();
      return db.transaction(async (tx) => {
        // The channel's bindings before the turn, as an emergency stop of the
        // channel takes the two.
        await tx.execute(sql`
          SELECT 1 FROM surface_bindings b
          JOIN conversation_turns t ON t.id = ${turnId}::uuid
            AND t.agent_id = b.agent_id
            AND t.slack_installation_id = b.installation_id
          JOIN conversation_topics tp ON tp.id = t.topic_id
            AND tp.slack_channel_id = b.external_surface_id
          WHERE b.surface = 'slack' AND b.revoked_at IS NULL
          ORDER BY b.id
          FOR SHARE OF b`);
        const [turn] = rowsOf<{
          workspace_id: string;
          agent_id: string;
          conversation_id: ConversationId;
          topic_id: ConversationTopicId;
          task_draft: ConversationTaskDraft | null;
          answer_text: string | null;
          sources: StoredSourceSet | null;
          installation_id: string | null;
          slack_app_id: string | null;
          channel_id: string | null;
          thread_ts: string | null;
          source_ts: string | null;
          rollout: ConversationRollout | null;
          locale: UserLocale | null;
          muted: boolean;
          handed: boolean;
        }>(
          // Locked: a pass beside this one finds the effect written, and a
          // `!mute` of the thread waits for the post or is seen here.
          await tx.execute(sql`
            SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
              t.task_draft, t.answer_text, t.sources,
              t.slack_installation_id AS installation_id,
              (SELECT sa.id FROM slack_installations i
                JOIN slack_apps sa ON sa.app_id = i.app_id
                WHERE i.id = t.slack_installation_id
                  AND sa.agent_id = t.agent_id) AS slack_app_id,
              tp.slack_channel_id AS channel_id,
              tp.slack_thread_ts AS thread_ts,
              -- The post the turn was made of, as its judgment named it; of
              -- a woken turn, the mention it goes on from.
              COALESCE((SELECT j.target_ts FROM conversation_judgments j
                WHERE j.turn_id = t.id),
                ${wokenTurnSource(sql`t.id`)}) AS source_ts,
              (SELECT a.conversation_rollout FROM agents a
                WHERE a.id = t.agent_id) AS rollout,
              ${noticeLocale(
                sql`coalesce(t.release_id, (SELECT a.active_release_id FROM agents a WHERE a.id = t.agent_id))`,
                sql`NULL`,
              )} AS locale,
              tp.muted_at IS NOT NULL AS muted,
              EXISTS (SELECT 1 FROM conversation_judgments j
                WHERE j.turn_id = t.id AND ${handedPostTaken({
                  workspaceId: sql`j.workspace_id`,
                  teamId: sql`j.slack_team_id`,
                  channelId: sql`j.slack_channel_id`,
                  ts: sql`j.target_ts`,
                })}) AS handed
            FROM conversation_turns t
            JOIN conversation_topics tp ON tp.id = t.topic_id
            WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
              AND t.state = 'decided' AND t.decision = 'propose_task'
              AND t.task_effect IS NULL AND t.given_up_at IS NULL
            FOR UPDATE OF t
            FOR SHARE OF tp`),
        );
        if (
          turn === undefined ||
          turn.task_draft === null ||
          turn.answer_text === null
        ) {
          return "none";
        }
        const settle = proposalEffectWriter(tx, turnId);
        // Lowered since the turn was taken: the decision is all that is kept.
        if (turn.rollout !== "on") return settle("rollout_not_on");
        if (
          turn.installation_id === null ||
          turn.slack_app_id === null ||
          turn.channel_id === null ||
          !turn.thread_ts ||
          turn.source_ts === null
        ) {
          return settle("no_thread");
        }
        if (turn.muted) return settle("muted");
        // An agent a person gave the post to took it up: it is someone's
        // already. Until then the proposal is written and its post waits.
        if (turn.handed) return settle("open_work");
        // Proposed only where the channel hears every message now, held as
        // an owner's change of it waits: one turned to mentions since the
        // turn was taken, or with no live binding, gets nothing posted.
        const [binding] = rowsOf<{ listen: string }>(
          await tx.execute(sql`
            SELECT ${heardListen("b")} AS listen FROM surface_bindings b
            WHERE b.agent_id = ${turn.agent_id}::uuid AND b.surface = 'slack'
              AND b.installation_id = ${turn.installation_id}::uuid
              AND b.external_surface_id = ${turn.channel_id}
              AND b.revoked_at IS NULL
            ORDER BY b.id
            LIMIT 1
            FOR SHARE OF b`),
        );
        if (binding?.listen !== "free") return settle("channel_mention_only");
        const thread = {
          channelId: turn.channel_id,
          threadTs: turn.thread_ts,
        };
        const signalAt = postedAt(turn.source_ts);
        const proposalId = randomUUID() as TaskProposalId;
        const opened = await createPostgresTaskProposalStore(tx).openAtomic({
          proposalId,
          workspaceId: turn.workspace_id,
          agentId: turn.agent_id,
          conversationId: turn.conversation_id,
          topicId: turn.topic_id,
          turnId,
          sourceTs: turn.source_ts,
          draft: turn.task_draft,
          openForMs,
          skip: (seen) => taskProposalSkip({ thread, signalAt, ...seen }),
        });
        switch (opened.outcome) {
          case "skipped":
            return settle(opened.reason);
          case "unknown_turn":
            return settle("no_thread");
          // The thread holds this turn's proposal, written apart from its
          // effect: nothing more is said of it.
          case "duplicate":
            return settle("open_proposal");
          case "opened":
            break;
        }
        const locale = cardLocale(turn.locale, turn.answer_text);
        await createPostgresSlackOutboxStore(tx).enqueue({
          workspaceId: turn.workspace_id,
          agentId: turn.agent_id,
          appId: turn.slack_app_id,
          installationId: turn.installation_id,
          kind: "task_proposal",
          channelId: turn.channel_id,
          threadTs: turn.thread_ts,
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: {
            text: turn.answer_text,
            proposal_id: proposalId,
            starts: startsOf(turn.task_draft, false),
            ...(locale === null ? {} : { locale }),
          },
          dedupeKey: taskProposalDedupeKey(turnId),
          sources: turn.sources,
          conversationTurnId: turnId,
        });
        return settle("proposed");
      });
    },
  };
}
