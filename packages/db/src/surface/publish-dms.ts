import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  PUBLISH_DM_WINDOW_MS,
  type PublishDmStore,
  publishDmKey,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
import { agentSlackInstall } from "./publish-notices.ts";
import { hearsEmoji } from "./slack-emoji-asks.ts";

/**
 * The publish DMs that are owed, read from the database alone: a live,
 * published agent with its own Slack app installed, whose first publisher
 * (the actor of its first `activated` event, not the one who saved last) has
 * an active Slack account in that install's team, first published less than
 * a week ago, with no `publish_dm` row under its key. The team's channel
 * plays no part.
 */
export function createPostgresPublishDmStore(db: Database): PublishDmStore {
  return {
    async due(limit, after, now) {
      const since = new Date(now.getTime() - PUBLISH_DM_WINDOW_MS);
      const rows = rowsOf<{
        workspace_id: string;
        agent_id: string;
        agent_name: string;
        agent_summary: string | null;
        emoji: boolean;
        team_name: string;
        app_id: string;
        installation_id: string;
        slack_user_id: string;
        locale: UserLocale | null;
      }>(
        await db.execute(sql`
          SELECT a.workspace_id, a.id AS agent_id, a.name AS agent_name,
                 a.description AS agent_summary, t.name AS team_name,
                 sa.id AS app_id, i.id AS installation_id,
                 la.external_user_id AS slack_user_id,
                 ${hearsEmoji(sql`sa`)} AS emoji,
                 ${noticeLocale(sql`a.active_release_id`, sql`pu.locale`)} AS locale
          FROM agents a
          JOIN member_teams t ON t.id = a.managing_team_id
          JOIN agent_releases r ON r.id = a.active_release_id
          JOIN LATERAL (
            SELECT e.actor_user_id, e.created_at
            FROM agent_activation_events e
            WHERE e.agent_id = a.id AND e.kind = 'activated'
            ORDER BY e.created_at, e.id
            LIMIT 1
          ) fe ON true
          JOIN users pu ON pu.id = fe.actor_user_id
          ${agentSlackInstall}
          JOIN linked_accounts la ON la.workspace_id = a.workspace_id
            AND la.user_id = fe.actor_user_id AND la.provider = 'slack'
            AND la.status = 'active' AND la.external_tenant = i.team_id
          WHERE a.status = 'active' AND a.deleted_at IS NULL
            AND a.kind = 'agent'
            AND fe.created_at > ${since.toISOString()}::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM slack_outbox o
              WHERE o.dedupe_key = ${publishDmKey("")} || lower(a.id::text))
            AND (${after}::uuid IS NULL OR a.id > ${after}::uuid)
          ORDER BY a.id
          LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        agentName: row.agent_name,
        agentSummary: row.agent_summary,
        emoji: row.emoji,
        teamName: row.team_name,
        appId: row.app_id,
        installationId: row.installation_id,
        slackUserId: row.slack_user_id,
        locale: row.locale ?? DEFAULT_USER_LOCALE,
      }));
    },
  };
}
