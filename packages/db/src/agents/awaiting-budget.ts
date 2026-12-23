import type { Agent } from "@werft-ai/contracts";
import { and, eq, type SQL, sql } from "drizzle-orm";
import {
  budgetZeroReader,
  namedWorkspaceAdmins,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents, budgetLimits } from "../schema.ts";

/** Beside an agents row: its monthly budget is 0, so it runs for no one. */
export const agentBudgetZero: SQL<boolean> = sql`(coalesce((
  SELECT bl.cost_usd FROM ${budgetLimits} bl
  WHERE bl.workspace_id = ${agents.workspaceId} AND bl.subject = 'agent'
    AND bl.subject_id = ${agents.id}), 0) = 0)`;

/**
 * Beside an agents row: who can set its budget while it is 0, else null. A
 * function, since `access-control` and this folder import each other.
 */
export const awaitingBudget = () => sql<NonNullable<
  Agent["awaiting_budget"]
> | null>`(
  CASE WHEN ${agentBudgetZero} THEN ${namedWorkspaceAdmins(agents.workspaceId)} END)`;

/** What `userId` is to the agent, for telling them it has no budget. */
export async function readBudgetZeroReader(
  db: Database,
  workspaceId: string,
  agentId: string,
  userId: string,
) {
  const [row] = await db
    .select({
      reader: budgetZeroReader(
        db,
        sql`${agents.workspaceId}`,
        sql`${agents.id}`,
        sql`${userId}::uuid`,
      ),
    })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
    .limit(1);
  return row?.reader ?? null;
}
