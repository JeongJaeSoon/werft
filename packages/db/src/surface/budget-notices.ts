import type { BudgetZeroReader } from "@werft-ai/contracts";
import type { SurfaceBudgetNoticeTarget } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { budgetZeroReader } from "../access-control/index.ts";
import {
  endPassedBudgetStops,
  standingAgentBudgetAlerts,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { linkedAccounts, sessionLinks } from "../schema.ts";
import { budgetRefusalOfTurn, turnAskedByOutsider } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { answeredInChannel } from "./code-channel-links.ts";
import { publishedNoticeLocale } from "./notice-locale.ts";
import { channelInside } from "./slack-channel-left.ts";

/**
 * The line each agent stands at, with the home channel to tell of it: only a
 * home binding that is `ready`, live, not stopped in an emergency and not
 * known to be shared with another organization, of a live agent with its
 * identity, install and app. Not `channelInside`: a quiet home whose sharing
 * was never heard is asked of Slack as its line goes out. `key` is the one the
 * adapter's slackBudgetNoticeDedupeKey makes, spelled in SQL.
 */
const tellable = () => sql`(
  SELECT al.workspace_id, a.id AS agent_id, sa.id AS slack_app_id,
    b.installation_id, b.external_surface_id AS channel_id, al.account_id,
    al.line, al.short, al.created_at, a.active_release_id,
    'budget-alert:' || al.account_id || ':' || al.line
      || CASE WHEN al.short THEN ':short' ELSE '' END AS key
  FROM ${standingAgentBudgetAlerts()} al
  JOIN agents a ON a.id = al.agent_id AND a.workspace_id = al.workspace_id
    AND a.status = 'active' AND a.deleted_at IS NULL
  JOIN surface_bindings b ON b.agent_id = a.id
    AND b.workspace_id = a.workspace_id AND b.surface = 'slack' AND b.home
    AND b.status = 'ready' AND b.revoked_at IS NULL
    AND b.emergency_stopped_at IS NULL AND NOT b.external_shared
    AND b.external_surface_id IS NOT NULL
  JOIN agent_identities ai ON ai.installation_id = b.installation_id
    AND ai.agent_id = b.agent_id AND ai.status = 'active'
  JOIN slack_installations i ON i.id = b.installation_id
    AND i.status <> 'revoked'
  JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.state <> 'deleted')`;

/**
 * The lines agents stand at whose home channel was not told yet, oldest
 * first. A row of the key in any state counts as told, so a line goes out
 * once at most. The stops that are over are ended first, so a line waiting to
 * go out is judged by the same answer (`budgetNoticeHolds`).
 */
export async function untoldBudgetAlerts(
  db: Database,
  limit: number,
): Promise<SurfaceBudgetNoticeTarget[]> {
  await endPassedBudgetStops(db);
  return rowsOf<SurfaceBudgetNoticeTarget>(
    await db.execute(sql`
      SELECT tell.workspace_id AS "workspaceId", tell.agent_id AS "agentId",
        tell.slack_app_id AS "slackAppId",
        tell.installation_id AS "installationId",
        tell.channel_id AS "channelId", tell.account_id AS "accountId",
        tell.line, tell.short,
        ${publishedNoticeLocale(sql`tell.active_release_id`)} AS locale
      FROM ${tellable()} tell
      WHERE NOT EXISTS (
        SELECT 1 FROM slack_outbox o WHERE o.dedupe_key = tell.key)
      ORDER BY tell.created_at, tell.account_id
      LIMIT ${limit}`),
  );
}

// Whether the workspace alone reads the channel the outer statement's `turns`
// row is answered in, which for work moved to a code channel may be the one it
// came from.
const answeredInside = channelInside(
  sql`${sessionLinks.installationId}`,
  answeredInChannel,
);

/**
 * Of the outer statement's `turns` row answered under its `session_links` row,
 * beside the `linked_accounts` row of who asked: what they are to an agent
 * whose budget refused the turn. Null when it was refused for something
 * else, and for whoever learns no reason: a guest, a person of another
 * organization, and anyone in a channel not known to be the workspace's alone.
 */
export const budgetZeroReaderOfTurn = (
  db: Database,
) => sql<BudgetZeroReader | null>`(
  CASE WHEN ${budgetRefusalOfTurn} IS NOT NULL
    AND NOT coalesce(${turnAskedByOutsider}, false)
    AND ${answeredInside}
  THEN ${budgetZeroReader(
    db,
    sql`${sessionLinks.workspaceId}`,
    sql`${sessionLinks.agentId}`,
    sql`${linkedAccounts.userId}`,
  )} END)`;

/**
 * Of the same row: whether its thread may be told that too little of the
 * budget is left. The whole thread reads it, and a routine's turn has no one
 * who asked, so the place decides, and a guest who did ask.
 */
export const budgetTellableInThread = sql<boolean>`(
  ${answeredInside}
  AND NOT coalesce(${turnAskedByOutsider}, false))`;

/**
 * SQL: the outbox row `row`, a `budget_notice`, may still go. The month may
 * have ended, the budget been raised or the home moved while it waited.
 */
export const budgetNoticeHolds = (row: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM ${tellable()} tell
  WHERE tell.key = ${row}.dedupe_key AND tell.channel_id = ${row}.channel_id
    AND tell.installation_id = ${row}.installation_id)`;
