import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import { type PublishNoticeStore, publishNoticeKey } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackApps } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";

/**
 * The joins from agent `a` to its own installed Slack app `sa`, its bot
 * identity `ai` and the install `i` it posts through (in a Slack team).
 */
export const agentSlackInstall = sql`
  JOIN slack_apps sa ON sa.workspace_id = a.workspace_id
    AND sa.agent_id = a.id AND sa.kind = 'agent' AND sa.state = 'created'
    AND sa.bot_token_ref IS NOT NULL
  JOIN agent_identities ai ON ai.workspace_id = a.workspace_id
    AND ai.agent_id = a.id AND ai.provider = 'slack_bot'
    AND ai.status = 'active'
  JOIN slack_installations i ON i.id = ai.installation_id
    AND i.app_id = sa.app_id AND i.status <> 'revoked'
    AND i.team_id IS NOT NULL`;

/**
 * The agents whose publish notice is owed, read from the database alone: a
 * live, published agent whose managing team names a channel, with its own
 * Slack app installed, and no `publish_notice` row (sent, waiting, or failed
 * for good) under its key.
 */
export function createPostgresPublishNoticeStore(
  db: Database,
): PublishNoticeStore {
  return {
    async due(limit, after) {
      const rows = rowsOf<{
        workspace_id: string;
        agent_id: string;
        agent_name: string;
        agent_summary: string | null;
        publisher_name: string | null;
        team_id: string;
        team_name: string;
        channel_id: string;
        app_id: string;
        installation_id: string;
        slack_team_id: string;
        locale: UserLocale | null;
      }>(
        await db.execute(sql`
          SELECT a.workspace_id, a.id AS agent_id, a.name AS agent_name,
                 a.description AS agent_summary, pu.display_name AS publisher_name,
                 t.id AS team_id, t.name AS team_name,
                 t.managing_slack_channel_id AS channel_id,
                 sa.id AS app_id, i.id AS installation_id, i.team_id AS slack_team_id,
                 ${noticeLocale(sql`a.active_release_id`, sql`pu.locale`)} AS locale
          FROM agents a
          JOIN member_teams t ON t.id = a.managing_team_id
          JOIN agent_releases r ON r.id = a.active_release_id
          LEFT JOIN users pu ON pu.id = r.created_by
          ${agentSlackInstall}
          WHERE a.status = 'active' AND a.deleted_at IS NULL
            AND t.archived_at IS NULL
            AND t.managing_slack_channel_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM slack_outbox o
              WHERE o.dedupe_key = ${publishNoticeKey("")} || lower(a.id::text))
            AND (${after}::uuid IS NULL OR a.id > ${after}::uuid)
          ORDER BY a.id
          LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        agentName: row.agent_name,
        agentSummary: row.agent_summary,
        publisherName: row.publisher_name,
        teamId: row.team_id,
        teamName: row.team_name,
        channelId: row.channel_id,
        appId: row.app_id,
        installationId: row.installation_id,
        slackTeamId: row.slack_team_id,
        locale: row.locale ?? DEFAULT_USER_LOCALE,
      }));
    },

    async hold(appId, channelId, hold) {
      await db
        .update(slackApps)
        .set(
          hold === null
            ? { noticeHold: null, noticeHoldChannelId: null }
            : { noticeHold: hold, noticeHoldChannelId: channelId },
        )
        .where(eq(slackApps.id, appId));
    },
  };
}
