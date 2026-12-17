import type {
  AgentBudgetAlertLine,
  BudgetAccountId,
} from "@werft-ai/contracts";
import type {
  AgentBudgetAlertRead,
  AgentBudgetAlertStore,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentBudgetAlerts, agents, budgetAccounts } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { periodStartNow } from "./budget-accounts.ts";

/**
 * Keeps the lines a reserve reached, in the reserve's transaction under the
 * account row's lock: a line its account month already has is kept as it
 * was, so each goes out once whatever the limit does after. Returns the
 * lines new here; with any, the Slack role is woken to tell the channel.
 */
export async function recordAgentBudgetAlertsIn(
  tx: Database,
  input: {
    workspaceId: string;
    accountId: BudgetAccountId;
    lines: readonly AgentBudgetAlertLine[];
  },
): Promise<AgentBudgetAlertLine[]> {
  if (input.lines.length === 0) return [];
  const added = await tx
    .insert(agentBudgetAlerts)
    .values(
      input.lines.map((line) => ({
        accountId: input.accountId,
        line,
        workspaceId: input.workspaceId,
      })),
    )
    .onConflictDoNothing()
    .returning({ line: agentBudgetAlerts.line });
  if (added.length > 0) await wakeSlack(tx, "outbox");
  return added.map((row) => row.line);
}

/**
 * This month's alerts of agents' accounts, for a read in another folder to
 * select from: `workspace_id`, `agent_id`, `account_id`, `line`,
 * `created_at`, and `topped`, whether the account's month also has its 100.
 */
export function thisMonthAgentBudgetAlerts(): SQL {
  return sql`(
    SELECT al.workspace_id, ac.owner_id AS agent_id, al.account_id, al.line,
      al.created_at,
      EXISTS (SELECT 1 FROM ${agentBudgetAlerts} top
        WHERE top.account_id = al.account_id AND top.line = 100) AS topped
    FROM ${agentBudgetAlerts} al
    JOIN ${budgetAccounts} ac ON ac.id = al.account_id
      AND ac.owner_kind = 'agent'
      AND ac.period_start = (${periodStartNow})::date)`;
}

export function createPostgresAgentBudgetAlertStore(
  db: Database,
): AgentBudgetAlertStore {
  return { thisMonth: (workspaceId) => agentBudgetAlertsOf(db, workspaceId) };
}

/**
 * This month's alerts of the workspace's live agents, oldest first, the
 * month cut as a reserve cuts it.
 */
export async function agentBudgetAlertsOf(
  db: Database,
  workspaceId: string,
): Promise<AgentBudgetAlertRead[]> {
  return db
    .select({
      agentId: agents.id,
      agentName: agents.name,
      line: agentBudgetAlerts.line,
      periodStart: budgetAccounts.periodStart,
      createdAt: agentBudgetAlerts.createdAt,
    })
    .from(agentBudgetAlerts)
    .innerJoin(
      budgetAccounts,
      and(
        eq(budgetAccounts.id, agentBudgetAlerts.accountId),
        eq(budgetAccounts.ownerKind, "agent"),
        sql`${budgetAccounts.periodStart} = (${periodStartNow})::date`,
      ),
    )
    .innerJoin(
      agents,
      and(
        sql`${agents.id} = ${budgetAccounts.ownerId}`,
        eq(agents.workspaceId, workspaceId),
        isNull(agents.deletedAt),
      ),
    )
    .where(eq(agentBudgetAlerts.workspaceId, workspaceId))
    .orderBy(
      asc(agentBudgetAlerts.createdAt),
      asc(agents.id),
      asc(agentBudgetAlerts.line),
    );
}
