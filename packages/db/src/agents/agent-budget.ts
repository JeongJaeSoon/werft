import type {
  AgentBudgetLimitValue,
  AgentBudgetStore,
  SetAgentBudgetLimitResult,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { holdsRight, lockedRole } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { decodeAgentNameCursor, encodeAgentNameCursor } from "../cursors.ts";
import {
  budgetDaysOf,
  budgetLimitRowOf,
  budgetUsageOf,
  saveBudgetLimit,
  toStoredCost,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberTeams } from "../schema.ts";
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
            .select({ id: agents.id })
            .from(agents)
            .where(liveAgentOf(workspaceId, agentId.toLowerCase()));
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
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async list(workspaceId, query) {
      const cursor = query.cursor ? decodeAgentNameCursor(query.cursor) : null;
      if (!UUID.test(workspaceId)) return { items: [], nextCursor: null };
      // One snapshot for the page, so every agent is read at the same moment.
      return db.transaction(
        async (tx) => {
          const rows = await tx
            .select({
              id: agents.id,
              name: agents.name,
              teamId: memberTeams.id,
              teamName: memberTeams.name,
            })
            .from(agents)
            .leftJoin(
              memberTeams,
              and(
                eq(memberTeams.id, agents.managingTeamId),
                eq(memberTeams.workspaceId, agents.workspaceId),
                isNull(memberTeams.archivedAt),
              ),
            )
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
            const target = { kind: "agent" as const, agentId: row.id };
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
            const days = await budgetDaysOf(
              tx,
              workspaceId,
              target,
              usage.periodStart,
            );
            items.push({
              id: row.id,
              name: row.name,
              team:
                row.teamId === null || row.teamName === null
                  ? null
                  : { id: row.teamId, name: row.teamName },
              ...read,
              usage,
              days,
            });
          }
          const last = page[page.length - 1];
          return {
            items,
            nextCursor:
              rows.length > query.limit && last
                ? encodeAgentNameCursor({ name: last.name, id: last.id })
                : null,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    set: (input) => set(db, input),
  };
}
