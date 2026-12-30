import type { BudgetAccountId } from "@werft-ai/contracts";
import type {
  AgentBudgetAlertRead,
  AgentBudgetAlertStore,
  BudgetAlert,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentBudgetAlerts,
  agents,
  budgetAccounts,
  budgetLimits,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { budgetMonthStart } from "./budget-month.ts";

/**
 * Keeps the lines a reserve reached, in the reserve's transaction under the
 * account row's lock. A line its account month already has is kept as it was,
 * so each goes out once whatever the budget does after; only one work stopped
 * short of becomes the line reached, to be told as that too. With a new one
 * the Slack role is woken to tell the channel.
 */
export async function recordAgentBudgetAlertsIn(
  tx: Database,
  input: {
    workspaceId: string;
    accountId: BudgetAccountId;
    limitUsd: number;
    lines: readonly BudgetAlert[];
  },
): Promise<void> {
  const { lines, ...reached } = input;
  if (lines.length === 0) return;
  const added = await tx
    .insert(agentBudgetAlerts)
    .values(lines.map((line) => ({ ...reached, ...line })))
    .onConflictDoUpdate({
      target: [agentBudgetAlerts.accountId, agentBudgetAlerts.line],
      set: {
        short: sql`excluded.short`,
        limitUsd: sql`excluded.limit_usd`,
        createdAt: sql`excluded.created_at`,
      },
      setWhere: sql`${agentBudgetAlerts.short} AND NOT excluded.short`,
    })
    .returning({ line: agentBudgetAlerts.line });
  if (added.length > 0) await wakeSlack(tx, "outbox");
}

/**
 * The line each agent stands at now, for a read in another folder to select
 * from: `workspace_id`, `agent_id`, `account_id`, `line`, `short`,
 * `period_start` and `created_at`, one row per agent. A line of a month gone
 * by does not stand, nor one of a budget now 0, nor one a raise since left
 * behind: it stands while the budget is no higher than the one it was reached
 * at, or, of a line reached, what the account spent and holds reaches the same
 * share of the higher one.
 */
export function standingAgentBudgetAlerts(): SQL {
  return sql`(
    SELECT DISTINCT ON (al.account_id) al.workspace_id,
      ac.owner_id AS agent_id, al.account_id, al.line,
      al.short, ac.period_start, al.created_at
    FROM ${agentBudgetAlerts} al
    JOIN ${budgetAccounts} ac ON ac.id = al.account_id
      AND ac.owner_kind = 'agent'
      AND ac.period_start = (${budgetMonthStart(DB_NOW)})::date
    JOIN ${budgetLimits} bl ON bl.workspace_id = ac.workspace_id
      AND bl.subject = 'agent' AND bl.subject_id = ac.owner_id
    WHERE bl.cost_usd > 0 AND (bl.cost_usd <= al.limit_usd
      OR (NOT al.short AND (ac.spent_cost_usd + ac.reserved_cost_usd) * 100
        >= bl.cost_usd * al.line))
    ORDER BY al.account_id, al.line DESC)`;
}

/**
 * The line the account `accountId` stands short of, null for none: a call was
 * refused for costing more than is left below it.
 */
export const standingShortLine = (
  accountId: SQL,
): SQL<AgentBudgetAlertRead["line"] | null> =>
  sql`(SELECT standing.line FROM ${standingAgentBudgetAlerts()} standing
    WHERE standing.account_id = ${accountId} AND standing.short)`;

export function createPostgresAgentBudgetAlertStore(
  db: Database,
): AgentBudgetAlertStore {
  return { standing: (workspaceId) => agentBudgetAlertsOf(db, workspaceId) };
}

/** The lines the workspace's live agents stand at now, oldest first. */
export async function agentBudgetAlertsOf(
  db: Database,
  workspaceId: string,
): Promise<AgentBudgetAlertRead[]> {
  const rows = rowsOf<
    Omit<AgentBudgetAlertRead, "createdAt"> & { createdAt: Date | string }
  >(
    await db.execute(sql`
      SELECT a.id AS "agentId", a.name AS "agentName", al.line,
        al.short, al.period_start::text AS "periodStart", al.created_at AS "createdAt"
      FROM ${standingAgentBudgetAlerts()} al
      JOIN ${agents} a ON a.id = al.agent_id
        AND a.workspace_id = al.workspace_id AND a.deleted_at IS NULL
      WHERE al.workspace_id = ${workspaceId}::uuid
      ORDER BY al.created_at, a.id`),
  );
  return rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt) }));
}
