import {
  type AgentBudgetLimitValue,
  type AgentBudgetStore,
  budgetTakesAgentWork,
  type SetAgentBudgetLimitResult,
} from "@werft-ai/platform";
import { and, eq, ne } from "drizzle-orm";
import { holdsRight, lockedRole } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import {
  budgetLimitRowOf,
  budgetUsageOf,
  saveBudgetLimit,
  toStoredCost,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { usageEstimated } from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

// No row, or a row with neither part, is no limit (budgetLimitOf).
const NO_LIMIT: AgentBudgetLimitValue = { costUsd: null, tokens: null };

// The workspace's live agent: another workspace's, or an archived one, is none.
const liveAgentOf = (workspaceId: string, agentId: string) =>
  and(
    eq(agents.id, agentId),
    eq(agents.workspaceId, workspaceId),
    ne(agents.status, "archived"),
  );

/** The live agent's limit and its use of it this budget month. */
export async function readAgentBudget(
  tx: Database,
  workspaceId: string,
  agentId: string,
) {
  const [agent] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(liveAgentOf(workspaceId, agentId));
  if (!agent) return null;
  const target = { kind: "agent" as const, agentId: agent.id };
  const read = (await budgetLimitRowOf(tx, workspaceId, target)) ?? {
    limit: NO_LIMIT,
    revision: null,
  };
  const usage = await budgetUsageOf(
    tx,
    workspaceId,
    target,
    read.limit,
    usageEstimated,
  );
  return { ...read, usage };
}

/**
 * The part another domain has in an agent's budget being set: told in the
 * set's transaction when the budget as set takes the agent's own work.
 */
export type AgentBudgetParticipation = {
  budgetOpen(tx: Database, workspaceId: string, agentId: string): Promise<void>;
};

async function set(
  db: Database,
  participation: AgentBudgetParticipation,
  input: Parameters<AgentBudgetStore["set"]>[0],
): Promise<SetAgentBudgetLimitResult> {
  if (!UUID.test(input.agentId)) return { outcome: "not_found" };
  const agentId = input.agentId.toLowerCase();
  const { workspaceId } = input;
  return db.transaction(async (tx) => {
    // The right as it stands under the share locks, so a demotion committed
    // after the policy's decision is seen here.
    const userId = input.principal.actor?.userId;
    if (!userId) return { outcome: "actor_inactive" };
    const role = await lockedRole(tx, workspaceId, userId);
    if (role === null) return { outcome: "actor_inactive" };
    const holds = await holdsRight(tx, workspaceId, userId, {
      role,
      action: "agent.budget.manage",
      agentId: input.agentAdmins ? agentId : null,
    });
    if (!holds) return { outcome: "outranked" };
    // The agent row's lock serializes the limit's read with other writes.
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(liveAgentOf(workspaceId, agentId))
      .for("no key update");
    if (!agent) return { outcome: "not_found" };
    const target = { kind: "agent" as const, agentId };
    const row = await budgetLimitRowOf(tx, workspaceId, target);
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== (row?.revision ?? null)
    ) {
      return { outcome: "revision_conflict" };
    }
    const before = row?.limit ?? NO_LIMIT;
    const { costUsd, tokens } = input.limit;
    const limit = {
      costUsd: costUsd === null ? null : toStoredCost(costUsd),
      tokens,
    };
    if (before.costUsd === limit.costUsd && before.tokens === limit.tokens) {
      return {
        outcome: "unchanged",
        limit,
        revision: row?.revision ?? null,
      };
    }
    const unset = limit.costUsd === null && limit.tokens === null;
    await saveBudgetLimit(tx, workspaceId, target, unset ? null : limit);
    await writeSucceededReceipt(tx, input.principal, {
      id: input.receiptId,
      operation: "set_agent_budget_limit",
      resource: { kind: "agent", id: agentId },
      workspaceId,
      result: {
        from: { cost_usd: before.costUsd, tokens: before.tokens },
        to: { cost_usd: limit.costUsd, tokens: limit.tokens },
      },
    });
    const after = await readAgentBudget(tx, workspaceId, agentId);
    if (budgetTakesAgentWork(after)) {
      await participation.budgetOpen(tx, workspaceId, agentId);
    }
    return { outcome: "set", limit, revision: after?.revision ?? null };
  });
}

export function createPostgresAgentBudgetStore(
  db: Database,
  participation: AgentBudgetParticipation,
): AgentBudgetStore {
  return {
    async get(workspaceId, agentId) {
      if (!UUID.test(workspaceId) || !UUID.test(agentId)) return null;
      // One snapshot, so the stops are judged on the limit shown beside them.
      return db.transaction(
        (tx) => readAgentBudget(tx, workspaceId, agentId.toLowerCase()),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    set: (input) => set(db, participation, input),
  };
}
