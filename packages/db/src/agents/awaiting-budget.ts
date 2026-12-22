import type { Agent } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { namedWorkspaceAdmins } from "../access-control/index.ts";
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
