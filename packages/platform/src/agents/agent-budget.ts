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
  MANAGEMENT_ROLES,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  AgentBudgetLimitValue,
  AgentBudgetPartUsage,
  AgentBudgetStore,
  AgentBudgetUsage,
} from "./ports/agent-budget-store.ts";

const READ = "agent.budget_read";
// The store reads the same rule again under its lock, so a write is decided
// by this one rule.
const MANAGE = "agent.budget.manage";

const limitView = (limit: AgentBudgetLimitValue) => ({
  cost_usd: limit.costUsd,
  tokens: limit.tokens,
});

const partView = (part: AgentBudgetPartUsage) => ({
  spent: part.spent,
  reserved: part.reserved,
  agent_stopped: part.agentStopped,
  stopped: part.stopped,
});

const usageView = (usage: AgentBudgetUsage) => ({
  period_start: usage.periodStart,
  time_zone: usage.timeZone,
  agent_stop_percent: usage.agentStopPercent,
  estimated_call_count: usage.estimatedCallCount,
  cost_usd: partView(usage.costUsd),
  tokens: partView(usage.tokens),
});

/**
 * An agent's monthly budget limit: read by the workspace's managers and the
 * agent's admins, set by the managers. A saved limit holds from the next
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
      return {
        agent_id: agentId.toLowerCase(),
        limit: limitView(read.limit),
        revision: read.revision,
        usage: usageView(read.usage),
      };
    },

    async listAgentBudgets(
      caller: Caller,
      query: ListAgentBudgetsQuery,
    ): Promise<ListAgentBudgetsResponse> {
      // On the workspace no agent's admin holds it: the workspace's managers
      // alone read every agent.
      await requirePermitted(authorization, caller, READ, {
        kind: "workspace",
        id: caller.ownerId,
      });
      const page = await store.list(caller.ownerId, query);
      return {
        items: page.items.map((agent) => ({
          agent_id: agent.id,
          name: agent.name,
          team: agent.team,
          limit: limitView(agent.limit),
          revision: agent.revision,
          usage: usageView(agent.usage),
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
        managerRoles: MANAGEMENT_ROLES[MANAGE] ?? [],
        agentAdmins: AGENT_ADMIN_ACTIONS.has(MANAGE),
        receiptId,
        limit: { costUsd: request.cost_usd, tokens: request.tokens },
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
