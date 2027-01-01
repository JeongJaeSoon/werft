import type { BudgetAccountId } from "@werft-ai/contracts";
import type {
  AgentBudgetAlertRead,
  AgentBudgetAlertStore,
  BudgetAlert,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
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
 * account row's lock. An 80 its account month already has is kept as it was; a
 * 100 is one stop, kept until a call gets through (`endAgentBudgetStopIn`) and
 * written over by one of another kind or at another budget. With a change the
 * Slack role is woken to tell the channel, once a month of each.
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
      // An image before this one kept 80 as short too.
      setWhere: sql`(${agentBudgetAlerts.short} AND NOT excluded.short)
        OR (excluded.line = 100
          AND (${agentBudgetAlerts.short}, ${agentBudgetAlerts.limitUsd})
            IS DISTINCT FROM (excluded.short, excluded.limit_usd))`,
    })
    .returning({ line: agentBudgetAlerts.line });
  if (added.length > 0) await wakeSlack(tx, "outbox");
}

/** Ends the stop an account stands at: a call of it just got through. */
export async function endAgentBudgetStopIn(
  tx: Database,
  accountId: BudgetAccountId,
): Promise<void> {
  await tx
    .delete(agentBudgetAlerts)
    .where(
      and(
        eq(agentBudgetAlerts.accountId, accountId),
        eq(agentBudgetAlerts.line, 100),
      ),
    );
}

/**
 * The line each agent stands at now, for a read in another folder to select
 * from: `workspace_id`, `agent_id`, `account_id`, `line`, `short`,
 * `period_start` and `created_at`, one row per agent. A line of a month gone
 * by does not stand, nor one of a budget now 0, nor one a raise since left
 * behind: 80 and a short 100 stand while the budget is no higher than the one
 * they were reached at, and a line reached while what the account spent and
 * holds reaches its share of the budget.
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
    WHERE bl.cost_usd > 0
      AND NOT (al.line = 80 AND al.short)
      AND ((bl.cost_usd <= al.limit_usd AND (al.line = 80 OR al.short))
        OR (NOT al.short AND (ac.spent_cost_usd + ac.reserved_cost_usd) * 100
          >= bl.cost_usd * al.line))
    ORDER BY al.account_id, al.line DESC)`;
}

/**
 * Whether the account `accountId` is stopped with some of its budget left: no
 * call fits in that.
 */
export const stoppedShort = (accountId: SQL): SQL<boolean> =>
  sql`EXISTS (SELECT 1 FROM ${standingAgentBudgetAlerts()} standing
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
