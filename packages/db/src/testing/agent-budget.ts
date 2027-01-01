// Test fixtures only.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";

const LIMIT_USD = 10;

/**
 * Has the agent's month stand so: nearly all of its budget spent with room
 * for a call (`nearly`), all of it `spent`, some left that no call fits in
 * (`short`), or a budget of 0 (`zero`).
 */
export async function agentBudgetStands(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  as: "nearly" | "spent" | "short" | "zero",
): Promise<void> {
  const { workspaceId, agentId } = agent;
  await saveBudgetLimit(
    db,
    workspaceId,
    { kind: "agent", agentId },
    { costUsd: as === "zero" ? 0 : LIMIT_USD },
  );
  await db.execute(sql`
    WITH account AS (
      INSERT INTO budget_accounts (id, workspace_id, owner_kind, owner_id,
        period_start, spent_cost_usd)
      VALUES (${randomUUID()}::uuid, ${workspaceId}::uuid, 'agent',
        ${agentId}::uuid,
        date_trunc('month', now() AT TIME ZONE 'UTC')::date,
        ${LIMIT_USD} * ${as === "spent" ? 1 : 0.9}::numeric)
      ON CONFLICT (workspace_id, owner_kind, owner_id, period_start)
        DO UPDATE SET spent_cost_usd = excluded.spent_cost_usd
      RETURNING id, workspace_id),
    left_behind AS (
      DELETE FROM agent_budget_alerts a USING account
      WHERE a.account_id = account.id AND ${as !== "short"}::boolean)
    INSERT INTO agent_budget_alerts (account_id, line, short, workspace_id,
      limit_usd)
    SELECT id, 100, true, workspace_id, ${LIMIT_USD} FROM account
    WHERE ${as === "short"}::boolean
    ON CONFLICT DO NOTHING`);
}
