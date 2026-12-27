import type { ListAgentBudgetAlertsResponse } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";
import type { AgentBudgetAlertStore } from "./ports/agent-budget-alert-store.ts";

/**
 * The admin inbox's budget lines, of the agents whose budget the caller may
 * read. Each agent is judged with nothing recorded, as a list that shows less
 * rather than refuses.
 */
export function createAgentBudgetAlertService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentBudgetAlertStore;
}) {
  return {
    async listAgentBudgetAlerts(
      caller: Caller,
    ): Promise<ListAgentBudgetAlertsResponse> {
      const items: ListAgentBudgetAlertsResponse["items"] = [];
      for (const alert of await deps.store.standing(caller.ownerId)) {
        const readable = await wouldAllow(
          deps.authorization,
          caller,
          "agent.budget_read",
          { kind: "agent", id: alert.agentId },
        );
        if (!readable) continue;
        items.push({
          agent_id: alert.agentId.toLowerCase(),
          agent_name: alert.agentName,
          percent: alert.line,
          ...(alert.short ? { short: true } : {}),
          period_start: alert.periodStart,
          reached_at: alert.createdAt.toISOString(),
        });
      }
      return { items };
    },
  };
}

export type AgentBudgetAlertService = ReturnType<
  typeof createAgentBudgetAlertService
>;
