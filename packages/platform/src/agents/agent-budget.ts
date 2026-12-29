import type {
  AgentBudgetLimitResponse,
  ListAgentBudgetsQuery,
  ListAgentBudgetsResponse,
  PutAgentBudgetLimitRequest,
  PutAgentBudgetLimitResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  AGENT_ADMIN_ACTIONS,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import { microsOf } from "../limits/index.ts";
import type {
  AgentBudgetLimitValue,
  AgentBudgetRead,
  AgentBudgetStore,
  AgentBudgetUsage,
} from "./ports/agent-budget-store.ts";

const READ = "agent.budget_read";
// The store reads the same rule again under its lock, so a write is decided
// by this one rule.
const MANAGE = "agent.budget.manage";

const limitView = (limit: AgentBudgetLimitValue) => ({
  cost_usd: limit.costUsd,
});

const usageView = (usage: AgentBudgetUsage) => ({
  period_start: usage.periodStart,
  time_zone: usage.timeZone,
  agent_stop_percent: usage.agentStopPercent,
  short_of_percent: usage.shortOfPercent,
  estimated_call_count: usage.estimatedCallCount,
  cost_usd: {
    spent: usage.costUsd.spent,
    // Never below 0: an older image's late report can take a converted
    // amount off `spent` alone.
    billed: Math.max(
      0,
      (microsOf(usage.costUsd.spent) - microsOf(usage.costUsd.converted)) /
        1_000_000,
    ),
    converted: usage.costUsd.converted,
    converted_in_workspace: usage.costUsd.convertedInWorkspace,
    reserved: usage.costUsd.reserved,
    agent_stopped: usage.costUsd.agentStopped,
    stopped: usage.costUsd.stopped,
  },
  tokens: usage.tokens,
});

const budgetView = (
  agentId: string,
  read: AgentBudgetRead,
): AgentBudgetLimitResponse => ({
  agent_id: agentId,
  limit: limitView(read.limit),
  revision: read.revision,
  usage: usageView(read.usage),
  unpriced_model: read.unpricedModel,
});

/**
 * An agent's monthly budget: read by the workspace's managers and the
 * agent's managers, set by the managers. A saved budget holds from the next
 * reserve; it is no part of a release.
 */
export function createAgentBudgetService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentBudgetStore;
  newId?: () => string;
}) {
  const { authorization, store } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());

  return {
    async getAgentBudgetLimit(
      caller: Caller,
      agentId: string,
    ): Promise<AgentBudgetLimitResponse> {
      await requirePermitted(authorization, caller, READ, {
        kind: "agent",
        id: agentId,
      });
      const read = await store.get(caller.ownerId, agentId);
      if (!read) throw NOT_FOUND();
      return budgetView(agentId.toLowerCase(), read);
    },

    async listAgentBudgets(
      caller: Caller,
      query: ListAgentBudgetsQuery,
    ): Promise<ListAgentBudgetsResponse> {
      // On the workspace no agent's manager holds it, so only the workspace's
      // managers read every agent.
      await requirePermitted(authorization, caller, READ, {
        kind: "workspace",
        id: caller.ownerId,
      });
      const page = await store.list(caller.ownerId, query);
      return {
        items: page.items.map((agent) => ({
          ...budgetView(agent.id, agent),
          name: agent.name,
          team: agent.team,
          days: agent.days.map((day) => ({
            date: day.date,
            cost_usd: day.costUsd,
            tokens: day.tokens,
          })),
        })),
        next_cursor: page.nextCursor,
      };
    },

    async putAgentBudgetLimit(
      caller: Caller,
      agentId: string,
      request: PutAgentBudgetLimitRequest,
    ): Promise<PutAgentBudgetLimitResponse> {
      await requirePermitted(authorization, caller, MANAGE, {
        kind: "agent",
        id: agentId,
      });
      const receiptId = newId();
      const result = await store.set({
        workspaceId: caller.ownerId,
        agentId,
        principal: caller,
        agentAdmins: AGENT_ADMIN_ACTIONS.has(MANAGE),
        receiptId,
        limit: { costUsd: request.cost_usd },
        ...(request.expected_revision === undefined
          ? {}
          : { expectedRevision: request.expected_revision }),
      });
      switch (result.outcome) {
        case "set":
        case "unchanged":
          return {
            agent_id: agentId.toLowerCase(),
            limit: limitView(result.limit),
            revision: result.revision,
            receipt_id: result.outcome === "set" ? receiptId : null,
          };
        case "revision_conflict":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            "The agent's budget limit changed since expected_revision; read it again",
          );
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "outranked":
          throw OUTRANKED();
        case "not_found":
          throw NOT_FOUND();
      }
    },
  };
}

export type AgentBudgetService = ReturnType<typeof createAgentBudgetService>;
