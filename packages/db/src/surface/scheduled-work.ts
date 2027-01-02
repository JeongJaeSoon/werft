import {
  DEFAULT_USER_LOCALE,
  type RoutineRunReason,
  slackScheduledSaid,
  type TurnStatus,
  type UserLocale,
} from "@werft-ai/contracts";
import type { ErrorCode } from "@werft-ai/contracts/errors";
import {
  asWerftNotice,
  type FollowUpAskedBy,
  routineRunOutcome,
  type ScheduledWork,
  type ToldRoutine,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { channelKindOf, teamTalkOpen } from "../access-control/index.ts";
import { leftForLaterTurns } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  answeredUnsaved,
  type BudgetEnd,
  budgetEndTold,
  turnError,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
import { membersOnlyLine } from "./routine-run-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/** One "stopped" line per look back, wherever it was stopped from. */
export const lookBackStoppedKey = (followUpId: string) =>
  `follow-up-stopped:${followUpId}`;

/** The Slack thread a person asked in, or pressed in. */
export type ScheduledWorkThread = {
  workspaceId: string;
  agentId: string;
  teamId: string;
  channelId: string;
  /** Empty in a DM's own talk. */
  threadTs: string;
};

/**
 * What an agent does at set times, with where each is and who asked for it,
 * and the lines Werft leaves when a person stops one or asks to in words. Who
 * may be told or stop what is judged before these are called.
 */
export function createPostgresScheduledWork(db: Database) {
  return {
    /** Its routines that have not ended, on and paused, the oldest first. */
    async routines(
      workspaceId: string,
      agentId: string,
    ): Promise<ToldRoutine[]> {
      const rows = rowsOf<{
        id: string;
        name: string;
        closed: boolean;
        schedule: unknown;
        time_zone: string;
        next_run_at: Date | string | null;
        paused: boolean;
        channel_id: string | null;
        channel_kind: string | null;
        in_talk: boolean;
        made_by: string | null;
        running: boolean;
        last_at: Date | string | null;
        last_state: "ended" | "failed" | "skipped" | null;
        last_reason: RoutineRunReason | null;
        turn_status: TurnStatus | null;
        turn_reason: string | null;
        turn_code: ErrorCode | null;
        turn_budget_end: BudgetEnd | null;
        turn_answered: boolean | null;
      }>(
        await db.execute(sql`
          SELECT r.id, r.name, r.schedule, r.time_zone,
            coalesce(r.next_run_at, r.talk_next_run_at) AS next_run_at,
            r.told_updates IS NOT NULL AS closed, r.state = 'paused' AS paused, r.channel_id,
            r.talk_team_id IS NOT NULL AS in_talk,
            b.surface_kind AS channel_kind, u.display_name AS made_by,
            EXISTS (SELECT 1 FROM routine_runs o
              WHERE o.routine_id = r.id AND o.state = 'open') AS running,
            last.scheduled_at AS last_at, last.state AS last_state,
            CASE WHEN last.state = 'failed' AND last.reason IS NULL
              AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = last.session_id
                AND s.source_deleted_at <= last.ended_at)
              THEN 'source_deleted' ELSE last.reason END AS last_reason,
            turn.status AS turn_status, turn.terminal_reason AS turn_reason,
            turn.error_code AS turn_code, turn.budget_end AS turn_budget_end,
            turn.answered AS turn_answered
          FROM routines r
          LEFT JOIN LATERAL (
            SELECT x.* FROM routine_runs x
            WHERE x.routine_id = r.id AND x.state <> 'open'
            ORDER BY x.scheduled_at DESC LIMIT 1) last ON true
          LEFT JOIN LATERAL (
            SELECT t.status, t.terminal_reason, t.error_code,
              ${budgetEndTold("t")} AS budget_end,
              ${answeredUnsaved(sql.raw("t"))} AS answered
            FROM turns t
            WHERE last.state IN ('failed', 'ended') AND t.session_id = last.session_id
              AND t.sequence >= last.turn_sequence
              AND t.requester_kind = 'routine'
              AND t.requester_id = r.id::text
            ORDER BY t.sequence DESC LIMIT 1) turn ON true
          LEFT JOIN users u ON u.id = r.created_by_user_id
          LEFT JOIN surface_bindings b ON b.installation_id = r.installation_id
            AND b.external_surface_id = r.channel_id
            AND b.surface = 'slack' AND b.revoked_at IS NULL
          WHERE r.workspace_id = ${workspaceId}::uuid
            AND r.agent_id = ${agentId}::uuid AND r.state IN ('on', 'paused')
          ORDER BY r.created_at, r.id`),
      );
      return rows.map((row) => ({
        kind: "routine",
        id: row.id,
        name: row.name,
        closedToGuests: row.closed,
        schedule: row.schedule,
        timeZone: row.time_zone,
        nextRunAt:
          row.paused || row.next_run_at === null
            ? null
            : new Date(row.next_run_at),
        paused: row.paused,
        running: row.running,
        last:
          row.last_at === null || row.last_state === null
            ? null
            : {
                at: new Date(row.last_at),
                outcome: routineRunOutcome(
                  row.last_state,
                  row.turn_status ?? undefined,
                ),
                reason: row.last_reason,
                error:
                  row.turn_status &&
                  (row.last_state === "failed" || row.turn_answered === true)
                    ? turnError({
                        status: row.turn_status,
                        terminalReason: row.turn_reason,
                        errorCode: row.turn_code,
                        budgetEnd: row.turn_budget_end,
                        answeredUnsaved: row.turn_answered === true,
                      })
                    : null,
              },
        channelId: row.channel_id,
        public: row.channel_kind === "public_channel",
        inTeamTalk: row.in_talk,
        madeBy: row.made_by,
      }));
    },

    /** The team whose talk with the agent is open now; null for none. */
    async talkTeamOf(agent: {
      workspaceId: string;
      agentId: string;
    }): Promise<string | null> {
      const [row] = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT managing_team_id AS id FROM agents
          WHERE workspace_id = ${agent.workspaceId}::uuid
            AND id = ${agent.agentId}::uuid AND deleted_at IS NULL
            AND kind <> 'assistant' AND managing_team_id IS NOT NULL`),
      );
      return row?.id ?? null;
    },

    /** Whether the session is a thread of the agent's talk with its team now. */
    async inTeamTalk(sessionId: string): Promise<boolean> {
      return (
        rowsOf(
          await db.execute(sql`
            SELECT 1 FROM conversation_topics tp
            JOIN conversations c ON c.id = tp.conversation_id
            WHERE tp.session_id = ${sessionId}::uuid AND c.kind = 'team'
              AND ${teamTalkOpen(sql`c`)}`),
        ).length > 0
      );
    },

    /** The channel thread the session answers in; null for none in a channel. */
    async threadOf(sessionId: string) {
      const [thread] = rowsOf<{
        bindingId: string;
        channelId: string;
        threadTs: string;
      }>(
        await db.execute(sql`
          SELECT b.id AS "bindingId", l.channel_id AS "channelId",
            l.thread_id AS "threadTs"
          FROM session_links l
          JOIN surface_bindings b ON b.id = l.surface_binding_id
            AND b.revoked_at IS NULL AND b.status = 'ready'
            AND b.surface_kind IN ('public_channel', 'private_channel')
          WHERE l.session_id = ${sessionId}::uuid AND l.role = 'primary'
            AND l.closed_at IS NULL AND l.revoked_at IS NULL
          LIMIT 1`),
      );
      return thread ?? null;
    },

    /**
     * Its open look backs, the soonest first; `id` names one alone. The note is
     * as another turn may have it, for a thread is told it too.
     */
    async lookBacks(
      workspaceId: string,
      agentId: string,
      id?: string,
    ): Promise<Extract<ScheduledWork, { kind: "follow_up" }>[]> {
      const rows = rowsOf<{
        id: string;
        note: string | null;
        armed_turn_id: string;
        due_at: Date | string;
        asked_by_kind: FollowUpAskedBy["kind"];
        asked_by_id: string;
        channel_id: string | null;
        channel_kind: string | null;
        made_by: string | null;
      }>(
        await db.execute(sql`
          SELECT f.id, ${leftForLaterTurns(sql`f.note`)} AS note, f.due_at,
            f.armed_turn_id,
            f.asked_by_kind, f.asked_by_id,
            tp.slack_channel_id AS channel_id,
            ${channelKindOf(sql`c`)} AS channel_kind, u.display_name AS made_by
          FROM conversation_follow_ups f
          JOIN conversation_turns ct ON ct.id = f.armed_turn_id
          JOIN conversation_topics tp ON tp.id = f.topic_id
          JOIN conversations c ON c.id = f.conversation_id
          LEFT JOIN users u
            ON f.asked_by_kind = 'user' AND u.id::text = f.asked_by_id
          WHERE f.workspace_id = ${workspaceId}::uuid
            AND f.agent_id = ${agentId}::uuid AND f.ended_at IS NULL
            ${id === undefined ? sql`` : sql`AND f.id = ${id}::uuid`}
          ORDER BY f.due_at, f.id`),
      );
      return rows.map((row) => ({
        kind: "follow_up",
        id: row.id,
        note: row.note,
        armedTurnId: row.armed_turn_id,
        dueAt: new Date(row.due_at),
        askedBy: { kind: row.asked_by_kind, id: row.asked_by_id },
        channelId: row.channel_id,
        public: row.channel_kind === "public_channel",
        madeBy:
          row.asked_by_kind === "slack_user"
            ? `<@${row.asked_by_id}>`
            : row.made_by,
      }));
    },

    /**
     * Werft's line about one, in the thread: `stopped`, that this Slack user
     * stopped it now, with a routine's [Turn back on]; else what its button
     * asks for. In the language the agent's notices take, else the one of the
     * person `userId`; once for its key. Nothing once the agent's app is gone.
     */
    async say(
      thread: ScheduledWorkThread,
      work: ScheduledWork,
      line: {
        stopped?: { by: string; at: Date };
        userId: string | null;
        dedupeKey: string;
      },
    ): Promise<void> {
      const [as] = rowsOf<{
        slack_app_id: string;
        installation_id: string;
        locale: UserLocale | null;
      }>(
        await db.execute(sql`
          SELECT sa.id AS slack_app_id, i.id AS installation_id,
            ${noticeLocale(
              sql`a.active_release_id`,
              sql`(SELECT u.locale FROM users u
                WHERE u.id = ${line.userId}::uuid)`,
            )} AS locale
          FROM slack_apps sa
          JOIN agents a ON a.id = sa.agent_id
          JOIN slack_installations i ON i.app_id = sa.app_id
            AND i.team_id = ${thread.teamId} AND i.status = 'verified'
          WHERE sa.agent_id = ${thread.agentId}::uuid
            AND sa.workspace_id = ${thread.workspaceId}::uuid
            AND sa.state <> 'deleted'`),
      );
      if (as === undefined) return;
      const locale = as.locale ?? DEFAULT_USER_LOCALE;
      const { stopped } = line;
      await createPostgresSlackOutboxStore(db).enqueue({
        workspaceId: thread.workspaceId,
        agentId: thread.agentId,
        appId: as.slack_app_id,
        installationId: as.installation_id,
        kind: "routine_notice",
        channelId: thread.channelId,
        threadTs: thread.threadTs,
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
        body: asWerftNotice({
          ...slackScheduledSaid(locale, {
            ...work,
            ...(stopped === undefined ? {} : { stopped }),
          }),
          locale,
          ...(thread.threadTs === "" &&
            thread.channelId.startsWith("D") && { in_talk: true as const }),
          // The answer to the person who stopped it; one that asks is a turn's.
          ...(stopped === undefined
            ? {}
            : { mention_user_ids: [stopped.by], under_stop: "goes" }),
          ...(work.kind === "routine"
            ? {
                resume_routine_id: work.id,
                ...membersOnlyLine({
                  closedToGuests: work.closedToGuests,
                  channelId: thread.channelId,
                }),
              }
            : stopped === undefined
              ? { stop_follow_up_id: work.id }
              : {}),
        }),
        dedupeKey: line.dedupeKey,
      });
    },
  };
}
