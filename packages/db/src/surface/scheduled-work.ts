import {
  DEFAULT_USER_LOCALE,
  slackScheduledSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type FollowUpAskedBy,
  type ScheduledWork,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { channelKindOf } from "../access-control/index.ts";
import { leftForLaterTurns } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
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
    ): Promise<ScheduledWork[]> {
      const rows = rowsOf<{
        id: string;
        name: string;
        schedule: unknown;
        time_zone: string;
        next_run_at: Date | string | null;
        paused: boolean;
        channel_id: string;
        channel_kind: string | null;
        made_by: string | null;
      }>(
        await db.execute(sql`
          SELECT r.id, r.name, r.schedule, r.time_zone, r.next_run_at,
            r.state = 'paused' AS paused, r.channel_id,
            b.surface_kind AS channel_kind, u.display_name AS made_by
          FROM routines r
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
        schedule: row.schedule,
        timeZone: row.time_zone,
        nextRunAt:
          row.paused || row.next_run_at === null
            ? null
            : new Date(row.next_run_at),
        paused: row.paused,
        channelId: row.channel_id,
        public: row.channel_kind === "public_channel",
        madeBy: row.made_by,
      }));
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
        due_at: Date | string;
        asked_by_kind: FollowUpAskedBy["kind"];
        asked_by_id: string;
        channel_id: string | null;
        channel_kind: string | null;
        made_by: string | null;
      }>(
        await db.execute(sql`
          SELECT f.id, ${leftForLaterTurns(sql`f.note`)} AS note, f.due_at,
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
            ? { resume_routine_id: work.id }
            : stopped === undefined
              ? { stop_follow_up_id: work.id }
              : {}),
        }),
        dedupeKey: line.dedupeKey,
      });
    },
  };
}
