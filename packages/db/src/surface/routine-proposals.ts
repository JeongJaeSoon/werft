import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  RoutineSchedule,
  RoutineTimeZone,
  UserLocale,
} from "@werft-ai/contracts";
import {
  askedChannelsOn,
  type ConversationRoutineDraft,
  type ConversationRoutineProposalStore,
  routineProposalCard,
  routineResultsIn,
  type StoredSourceSet,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  foundBySearchOf,
  proposalEffectWriter,
  turnAskedTs,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { openRoutineProposal } from "../routines/index.ts";
import { turnToldOfUpdate } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { cardLocale, turnNoticeLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { TASK_PROPOSAL_NOT_POSTED } from "./task-proposal-messages.ts";

/** One turn's draft card: the same turn twice enqueues once. */
export const routineProposalDedupeKey = (turnId: ConversationTurnId) =>
  `routine_proposal:${turnId}`;

/**
 * The effect of a person's turn's "propose_routine" decision: the proposal,
 * open, and its draft card with the [Start], written together with what
 * became of the decision, or that alone. Everything is the server's: the
 * words and draft the decision recorded, read again here, the topic's channel
 * and thread, the message the person asked in, and the turn's sources
 * (checked for deletes at send). The routine's runs go on in that thread, or
 * each under a new notice in the channel (`routineResultsIn`). `openForMs`: how
 * long a proposal opened now stays open, as the installation says of a task
 * proposal.
 */
export function createPostgresConversationRoutineProposals(
  db: Database,
  options: { openForMs: () => Promise<number>; now?: () => number },
): ConversationRoutineProposalStore {
  const now = options.now ?? Date.now;
  return {
    propose: async (turnId) => {
      const openForMs = await options.openForMs();
      return db.transaction(async (tx) => {
        const [turn] = rowsOf<{
          workspace_id: string;
          agent_id: string;
          conversation_id: ConversationId;
          topic_id: ConversationTopicId;
          routine_draft: ConversationRoutineDraft | null;
          answer_text: string | null;
          sources: StoredSourceSet | null;
          installation_id: string | null;
          slack_app_id: string | null;
          channel_id: string | null;
          thread_ts: string | null;
          asked_ts: string | null;
          floor: boolean;
          requester_name: string | null;
          fixed_locale: UserLocale | null;
          person_locale: UserLocale | null;
          muted: boolean;
          of_update: boolean;
          private_channel: boolean;
        }>(
          // Locked: a pass beside this one finds the effect written, and a
          // `!mute` of the thread waits for the post or is seen here.
          await tx.execute(sql`
            SELECT t.workspace_id, t.agent_id, t.conversation_id, t.topic_id,
              t.routine_draft, t.answer_text, t.sources,
              t.slack_installation_id AS installation_id,
              (SELECT sa.id FROM slack_installations i
                JOIN slack_apps sa ON sa.app_id = i.app_id
                WHERE i.id = t.slack_installation_id
                  AND sa.agent_id = t.agent_id) AS slack_app_id,
              tp.slack_channel_id AS channel_id,
              tp.slack_thread_ts AS thread_ts,
              ${turnAskedTs(sql`t`)} AS asked_ts, tp.floor,
              u.display_name AS requester_name,
              ${turnNoticeLocale(sql`t`, sql`NULL`)} AS fixed_locale,
              u.locale AS person_locale,
              tp.muted_at IS NOT NULL AS muted,
              ${turnToldOfUpdate(sql`t.id`)} AS of_update,
              EXISTS (SELECT 1 FROM surface_bindings b
                WHERE b.installation_id = t.slack_installation_id
                  AND b.external_surface_id = tp.slack_channel_id
                  AND b.surface_kind = 'private_channel') AS private_channel
            FROM conversation_turns t
            JOIN conversation_topics tp ON tp.id = t.topic_id
            LEFT JOIN users u
              ON t.requester_kind = 'user' AND u.id::text = t.requester_id
            WHERE t.id = ${turnId}::uuid AND t.origin = 'm2'
              AND t.state = 'decided' AND t.decision = 'propose_routine'
              AND t.task_effect IS NULL AND t.given_up_at IS NULL
            FOR UPDATE OF t
            FOR SHARE OF tp`),
        );
        if (
          turn === undefined ||
          turn.routine_draft === null ||
          turn.answer_text === null
        ) {
          return "none";
        }
        const settle = proposalEffectWriter(tx, turnId);
        if (
          turn.installation_id === null ||
          turn.slack_app_id === null ||
          turn.channel_id === null ||
          (!turn.thread_ts && !turn.floor) ||
          turn.asked_ts === null
        ) {
          return settle("no_thread");
        }
        if (turn.muted) return settle("muted");
        const nowMs = now();
        const routines = rowsOf<{
          state: string;
          schedule: RoutineSchedule;
          time_zone: RoutineTimeZone;
        }>(
          await tx.execute(sql`
            SELECT state, schedule, time_zone FROM routines
            WHERE workspace_id = ${turn.workspace_id}::uuid
              AND agent_id = ${turn.agent_id}::uuid AND state = 'on'`),
        );
        const card = routineProposalCard({
          draft: turn.routine_draft,
          routines: routines.map((routine) => ({
            state: routine.state,
            schedule: routine.schedule,
            timeZone: routine.time_zone,
          })),
          nowMs,
        });
        if (card === null) return settle("no_run_left");
        // The topic's thread is the mention's own when it was asked at the
        // top of the channel, as every message of a DM's talk is.
        const askedIn = turn.thread_ts || turn.asked_ts;
        const { sources } = turn.routine_draft;
        const runThreadTs =
          routineResultsIn(turn.routine_draft, turn.asked_ts === askedIn) ===
          "channel"
            ? null
            : askedIn;
        // The zone by the name it is known by here.
        const draft: ConversationRoutineDraft = {
          ...turn.routine_draft,
          timeZone: card.timeZone,
        };
        const locale = cardLocale(
          turn.fixed_locale,
          turn.answer_text,
          turn.person_locale,
        );
        const name = turn.requester_name?.replace(/\s+/g, " ").trim();
        const found = await foundBySearchOf(tx, turnId);
        const proposalId = await openRoutineProposal(tx, {
          workspaceId: turn.workspace_id,
          agentId: turn.agent_id,
          conversationId: turn.conversation_id,
          topicId: turn.topic_id,
          turnId,
          installationId: turn.installation_id,
          channelId: turn.channel_id,
          threadTs: runThreadTs,
          draft,
          foundBySearch: found,
          nowMs,
          openForMs,
        });
        await createPostgresSlackOutboxStore(tx).enqueue({
          workspaceId: turn.workspace_id,
          agentId: turn.agent_id,
          appId: turn.slack_app_id,
          installationId: turn.installation_id,
          kind: "routine_proposal",
          channelId: turn.channel_id,
          threadTs: turn.thread_ts ?? "",
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: {
            text: turn.answer_text,
            routine_proposal: {
              id: proposalId,
              name: draft.name,
              instructions: draft.instructions,
              schedule: card.schedule,
              time_zone: card.timeZone,
              next_run_at: new Date(card.nextRunAt).toISOString(),
              thread_ts: runThreadTs,
              on_count: card.counts.on,
              runs_within_day: card.counts.runsWithinDay,
              run_token_max: draft.runTokenMax,
              // A direct message is its person's alone.
              ...(turn.of_update &&
                !turn.channel_id.startsWith("D") && {
                  members_only: true as const,
                }),
              sources: sources?.map((source) =>
                source.kind === "past_tasks"
                  ? source
                  : {
                      kind: source.kind,
                      name: source.name,
                      ...("unread" in source && { unread: source.unread }),
                    },
              ),
              ...(draft.askedChannels && {
                asked_channels: askedChannelsOn(draft.askedChannels, {
                  channelId: turn.channel_id,
                  isPrivate: turn.private_channel,
                }),
              }),
              ...(found !== null && { found_by_search: found }),
            },
            ...(locale === null ? {} : { locale }),
            ...(name ? { requested_by: name } : {}),
            ...(turn.floor && { in_talk: true as const }),
          },
          dedupeKey: routineProposalDedupeKey(turnId),
          sources: turn.sources,
          conversationTurnId: turnId,
        });
        return settle("proposed");
      });
    },
  };
}

/**
 * A routine draft's card as the `slack` role redraws it: an expired one is
 * due to say it closed, a started one who turned it on, either with no
 * [Start]. The role is woken once the mark commits; Slack itself is the
 * role's to call. A card not sent yet is not marked: one still waiting goes
 * nowhere once its proposal moved on.
 */
export function createPostgresRoutineProposalMessages(db: Database) {
  // Null is a look-around proposal's, which has no draft card.
  const markDue = (proposal: { turnId: string | null; agentId: string }) =>
    db.transaction(async (tx) => {
      const marked = rowsOf<{ id: string }>(
        await tx.execute(sql`
          UPDATE slack_outbox SET settle_state = 'due'
          WHERE dedupe_key = ${routineProposalDedupeKey(proposal.turnId as ConversationTurnId)}
            AND kind = 'routine_proposal'
            AND agent_id = ${proposal.agentId}::uuid
            AND status = 'sent' AND slack_ts IS NOT NULL
            AND settle_state IS DISTINCT FROM 'abandoned'
          RETURNING id`),
      );
      if (marked.length === 0) throw new Error(TASK_PROPOSAL_NOT_POSTED);
      await wakeSlack(tx, "outbox");
    });
  return { closeExpired: markDue, closeStarted: markDue };
}
