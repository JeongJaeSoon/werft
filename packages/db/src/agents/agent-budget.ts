import {
  type AgentBudgetStore,
  agentBudgetOf,
  modelHasPrice,
  type SetAgentBudgetLimitResult,
} from "@werft-ai/platform";
import { and, eq, ne, sql } from "drizzle-orm";
import { holdsRight, lockedRole } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import {
  budgetLimitRowOf,
  budgetUsageOf,
  connectionRatesColumn,
  saveBudgetLimit,
  toStoredCost,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents } from "../schema.ts";
import { usageEstimated } from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

// The workspace's live agent: another workspace's, or an archived one, is none.
const liveAgentOf = (workspaceId: string, agentId: string) =>
  and(
    eq(agents.id, agentId),
    eq(agents.workspaceId, workspaceId),
    ne(agents.status, "archived"),
  );

async function set(
  db: Database,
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
      roles: input.managerRoles,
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
    const before = agentBudgetOf(row?.limit ?? null).costUsd;
    const limit = { costUsd: toStoredCost(input.limit.costUsd) };
    if (before === limit.costUsd) {
      return {
        outcome: "unchanged",
        limit,
        revision: row?.revision ?? null,
      };
    }
    await saveBudgetLimit(tx, workspaceId, target, limit);
    await writeSucceededReceipt(tx, input.principal, {
      id: input.receiptId,
      operation: "set_agent_budget_limit",
      resource: { kind: "agent", id: agentId },
      workspaceId,
      result: {
        from: { cost_usd: before },
        to: { cost_usd: limit.costUsd },
      },
    });
    const after = await budgetLimitRowOf(tx, workspaceId, target);
    return { outcome: "set", limit, revision: after?.revision ?? null };
  });
}

export function createPostgresAgentBudgetStore(db: Database): AgentBudgetStore {
  return {
    async get(workspaceId, agentId) {
      if (!UUID.test(workspaceId) || !UUID.test(agentId)) return null;
      // One snapshot, so the stops are judged on the limit shown beside them.
      return db.transaction(
        async (tx) => {
          const [agent] = await tx
            .select({
              id: agents.id,
              model: sql<
                string | null
              >`${agentReleases.runtimeConfigSnapshot}->>'model'`,
              rates: connectionRatesColumn(sql`${agentReleases.connectionId}`),
            })
            .from(agents)
            .leftJoin(
              agentReleases,
              and(
                eq(agentReleases.id, agents.activeReleaseId),
                eq(agentReleases.agentId, agents.id),
              ),
            )
            .where(liveAgentOf(workspaceId, agentId.toLowerCase()));
          if (!agent) return null;
          const target = { kind: "agent" as const, agentId: agent.id };
          const row = await budgetLimitRowOf(tx, workspaceId, target);
          const limit = agentBudgetOf(row?.limit ?? null);
          const { costUsd, tokens, convertedCostUsd, ...usage } =
            await budgetUsageOf(tx, workspaceId, target, limit, usageEstimated);
          return {
            limit: { costUsd: limit.costUsd },
            revision: row?.revision ?? null,
            unpricedModel:
              agent.model === null ||
              modelHasPrice(agent.model, agent.rates ?? undefined)
                ? null
                : agent.model,
            usage: {
              ...usage,
              costUsd: {
                spent: costUsd.spent,
                converted: convertedCostUsd,
                reserved: costUsd.reserved,
                // Null is no limit, which an agent never has.
                agentStopped: costUsd.agentStopped !== false,
                stopped: costUsd.stopped !== false,
              },
              tokens: { spent: tokens.spent, reserved: tokens.reserved },
            },
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    set: (input) => set(db, input),
  };
}
