import {
  type AgentBudgetRead,
  type AgentBudgetStore,
  agentBudgetOf,
  budgetTakesAgentWork,
  modelHasPrice,
  type SetAgentBudgetLimitResult,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { holdsRight, lockedRole } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { decodeAgentNameCursor, encodeNameCursor } from "../cursors.ts";
import {
  budgetDaysOf,
  budgetLimitRowOf,
  budgetUsageOf,
  connectionRatesColumn,
  saveBudgetLimit,
  toStoredCost,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { agentReleases, agents, memberTeams } from "../schema.ts";
import { usageEstimated } from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

// The workspace's live agent: another workspace's, or an archived one, is none.
const liveAgentOf = (workspaceId: string, agentId: string) =>
  and(
    eq(agents.id, agentId),
    eq(agents.workspaceId, workspaceId),
    ne(agents.status, "archived"),
  );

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
    const after = await readAgentBudget(tx, workspaceId, agentId);
    if (budgetTakesAgentWork(after)) {
      await participation.budgetOpen(tx, workspaceId, agentId);
    }
    return { outcome: "set", limit, revision: after?.revision ?? null };
  });
}

// The agents of a budget read, each with the model it runs on and the rates
// its connection gives that model.
const agentsRead = (tx: Database) =>
  tx
    .select({
      id: agents.id,
      name: agents.name,
      teamId: memberTeams.id,
      teamName: memberTeams.name,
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
    .leftJoin(
      memberTeams,
      and(
        eq(memberTeams.id, agents.managingTeamId),
        eq(memberTeams.workspaceId, agents.workspaceId),
        isNull(memberTeams.archivedAt),
      ),
    );

async function budgetIn(
  tx: Database,
  workspaceId: string,
  agent: Pick<
    Awaited<ReturnType<typeof agentsRead>>[number],
    "id" | "model" | "rates"
  >,
): Promise<AgentBudgetRead> {
  const target = { kind: "agent" as const, agentId: agent.id };
  const row = await budgetLimitRowOf(tx, workspaceId, target);
  const limit = agentBudgetOf(row?.limit ?? null);
  const { costUsd, tokens, convertedCostUsd, convertedInWorkspace, ...usage } =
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
        convertedInWorkspace,
        reserved: costUsd.reserved,
        // Null is no limit, which an agent never has.
        agentStopped: costUsd.agentStopped !== false,
        stopped: costUsd.stopped !== false,
      },
      tokens: { spent: tokens.spent, reserved: tokens.reserved },
    },
  };
}

/** The live agent's limit and its use of it this budget month. */
export async function readAgentBudget(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentBudgetRead | null> {
  const [agent] = await agentsRead(tx).where(liveAgentOf(workspaceId, agentId));
  return agent ? budgetIn(tx, workspaceId, agent) : null;
}

// One snapshot, so the stops are judged on the limit shown beside them and
// every agent of a page is read at the same moment.
const ONE_SNAPSHOT = {
  isolationLevel: "repeatable read",
  accessMode: "read only",
} as const;

export function createPostgresAgentBudgetStore(
  db: Database,
  participation: AgentBudgetParticipation,
): AgentBudgetStore {
  return {
    async get(workspaceId, agentId) {
      if (!UUID.test(workspaceId) || !UUID.test(agentId)) return null;
      return db.transaction(
        (tx) => readAgentBudget(tx, workspaceId, agentId.toLowerCase()),
        ONE_SNAPSHOT,
      );
    },

    async list(workspaceId, query) {
      const cursor = query.cursor ? decodeAgentNameCursor(query.cursor) : null;
      if (!UUID.test(workspaceId)) return { items: [], nextCursor: null };
      return db.transaction(async (tx) => {
        const rows = await agentsRead(tx)
          .where(
            and(
              eq(agents.workspaceId, workspaceId),
              ne(agents.status, "archived"),
              cursor
                ? sql`(${agents.name}, ${agents.id}) > (${cursor.name}::text, ${cursor.id}::uuid)`
                : undefined,
            ),
          )
          .orderBy(asc(agents.name), asc(agents.id))
          .limit(query.limit + 1);
        const page = rows.slice(0, query.limit);
        const items = [];
        for (const row of page) {
          const read = await budgetIn(tx, workspaceId, row);
          items.push({
            ...read,
            id: row.id,
            name: row.name,
            team:
              row.teamId === null || row.teamName === null
                ? null
                : { id: row.teamId, name: row.teamName },
            days: await budgetDaysOf(
              tx,
              workspaceId,
              { kind: "agent", agentId: row.id },
              read.usage.periodStart,
            ),
          });
        }
        const last = page.at(-1);
        return {
          items,
          nextCursor:
            rows.length > query.limit && last
              ? encodeNameCursor({ name: last.name, id: last.id })
              : null,
        };
      }, ONE_SNAPSHOT);
    },

    set: (input) => set(db, participation, input),
  };
}
