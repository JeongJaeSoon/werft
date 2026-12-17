import type { SurfaceBudgetNoticeTarget } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { thisMonthAgentBudgetAlerts } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";

/**
 * This month's budget lines of agents whose home channel was not told yet,
 * oldest first. Only a home binding that is `ready`, live and not stopped in
 * an emergency, of a live agent with its identity, install and app, is
 * told: without one the line stays in the admins' inbox alone. An 80 its
 * month's 100 has passed is not told, so a reserve that reached both posts
 * one line. A row of the key in any state counts as told: a line goes out
 * once at most.
 */
export async function unnoticedBudgetAlerts(
  db: Database,
  limit: number,
): Promise<SurfaceBudgetNoticeTarget[]> {
  // The key the adapter's slackBudgetNoticeDedupeKey makes, spelled in SQL.
  const key = sql`'budget-alert:' || al.account_id || ':' || al.line`;
  return rowsOf<SurfaceBudgetNoticeTarget>(
    await db.execute(sql`
      SELECT al.workspace_id AS "workspaceId", a.id AS "agentId",
        sa.id AS "slackAppId", b.installation_id AS "installationId",
        b.external_surface_id AS "channelId", al.account_id AS "accountId",
        al.line,
        ${noticeLocale(sql`a.active_release_id`, sql`NULL`)} AS locale
      FROM ${thisMonthAgentBudgetAlerts()} al
      JOIN agents a ON a.id = al.agent_id AND a.workspace_id = al.workspace_id
        AND a.status = 'active' AND a.deleted_at IS NULL
      JOIN surface_bindings b ON b.agent_id = a.id
        AND b.workspace_id = a.workspace_id AND b.surface = 'slack' AND b.home
        AND b.status = 'ready' AND b.revoked_at IS NULL
        AND b.emergency_stopped_at IS NULL
        AND b.external_surface_id IS NOT NULL
      JOIN agent_identities ai ON ai.installation_id = b.installation_id
        AND ai.agent_id = b.agent_id AND ai.status = 'active'
      JOIN slack_installations i ON i.id = b.installation_id
        AND i.status <> 'revoked'
      JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.state <> 'deleted'
      WHERE (al.line = 100 OR NOT al.topped)
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox o WHERE o.dedupe_key = ${key})
      ORDER BY al.created_at, al.account_id, al.line
      LIMIT ${limit}`),
  );
}
