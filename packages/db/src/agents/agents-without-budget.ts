import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { administers } from "../access-control/administers.ts";
import type { Database } from "../queries.ts";
import { agents, memberships, users, workspaces } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { agentCostsOf } from "../usage/agent-costs.ts";
import { agentBudgetZero } from "./awaiting-budget.ts";

export type AgentWithoutBudget = {
  workspace: string;
  id: string;
  name: string;
  /** Its live admins, by name. */
  admins: string[];
  costUsd: number;
};

/**
 * Every agent in use whose monthly budget is 0 or was never set in dollars, a
 * tokens-only budget included, with its spend since `since`: the most spent
 * first. Reads only what release v0.6.16 already has, so an operator can run
 * it before the upgrade that stops these agents.
 */
export async function agentsWithoutBudget(
  db: Database,
  since: Date,
): Promise<AgentWithoutBudget[]> {
  const adminNames = db
    .select({
      names: sql`coalesce(jsonb_agg(${users.displayName} ORDER BY ${users.displayName}), '[]'::jsonb)`,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, agents.workspaceId),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
        administers(db, agents.workspaceId, memberships.userId, agents.id),
      ),
    );
  const rows = await db
    .select({
      workspaceId: agents.workspaceId,
      workspace: workspaces.name,
      id: agents.id,
      name: agents.name,
      admins: sql<string[]>`(${adminNames})`,
    })
    .from(agents)
    .innerJoin(workspaces, eq(workspaces.id, agents.workspaceId))
    .where(
      and(notDeleted(agents), ne(agents.status, "archived"), agentBudgetZero),
    )
    .orderBy(asc(agents.name), asc(agents.id));
  const costs = new Map<string, number>();
  for (const workspaceId of new Set(rows.map((row) => row.workspaceId))) {
    const ids = rows
      .filter((row) => row.workspaceId === workspaceId)
      .map((row) => row.id);
    for (const [id, micros] of await agentCostsOf(
      db,
      workspaceId,
      ids,
      since,
    )) {
      costs.set(id, micros / 1_000_000);
    }
  }
  return rows
    .map(({ workspaceId: _, ...row }) => ({
      ...row,
      costUsd: costs.get(row.id) ?? 0,
    }))
    .sort((a, b) => b.costUsd - a.costUsd);
}
