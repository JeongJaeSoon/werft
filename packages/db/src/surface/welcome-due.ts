import { publishNoticeKey, type WelcomeDueStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * A home channel that is also its team's channel for the agent hears the
 * publish notice in place of the welcome: while the notice is still to come
 * or went there and did not fail. A notice that went to another channel, or
 * failed, leaves the welcome owed.
 *
 * The channel's introduction takes the welcome's place too: while it waits or
 * goes out, and once it is posted or greeted. One closed with nothing posted
 * (silent, expired, withdrawn, recorded, guests present) leaves the welcome
 * owed.
 *
 * The welcome's key is `deployment-welcome:<agent>:<home binding>`
 * (`deploymentWelcomeKey`); a home that heard under an older binding or key is
 * found when the welcome is enqueued, so it stays in this list until then.
 */
export function createPostgresWelcomeDueStore(db: Database): WelcomeDueStore {
  return {
    async due(limit, after) {
      const rows = rowsOf<{
        workspace_id: string;
        agent_id: string;
        installation_id: string;
        slack_team_id: string;
      }>(
        await db.execute(sql`
          SELECT b.workspace_id, b.agent_id, b.installation_id,
                 i.team_id AS slack_team_id
          FROM surface_bindings b
          JOIN agents a ON a.id = b.agent_id AND a.workspace_id = b.workspace_id
          JOIN slack_installations i ON i.id = b.installation_id
            AND i.status <> 'revoked' AND i.team_id IS NOT NULL
          LEFT JOIN member_teams t ON t.id = a.managing_team_id
            AND t.archived_at IS NULL
          LEFT JOIN slack_outbox n
            ON n.dedupe_key = ${publishNoticeKey("")} || lower(a.id::text)
          WHERE b.surface = 'slack' AND b.home AND b.status = 'ready'
            AND b.mode <> 'off' AND b.revoked_at IS NULL
            AND b.membership = 'joined' AND b.external_surface_id IS NOT NULL
            AND a.status = 'active' AND a.deleted_at IS NULL
            AND a.active_release_id IS NOT NULL
            AND NOT COALESCE(
              t.managing_slack_channel_id = b.external_surface_id
              AND (n.id IS NULL
                OR (n.channel_id = b.external_surface_id AND n.status <> 'failed')),
              false)
            AND NOT EXISTS (
              SELECT 1 FROM channel_introductions ci
              WHERE ci.installation_id = b.installation_id
                AND ci.channel_id = b.external_surface_id
                AND ci.state IN ('awaiting_join', 'awaiting_approval', 'queued',
                  'turn_queued', 'posting', 'posted', 'greeted'))
            AND NOT EXISTS (
              SELECT 1 FROM slack_outbox o
              WHERE o.dedupe_key = 'deployment-welcome:' || lower(b.agent_id::text)
                || ':' || lower(b.id::text))
            AND (${after}::uuid IS NULL OR b.agent_id > ${after}::uuid)
          ORDER BY b.agent_id
          LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        installationId: row.installation_id,
        slackTeamId: row.slack_team_id,
      }));
    },
  };
}
