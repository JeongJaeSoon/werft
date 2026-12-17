import type { AgentBudgetAlertsResponse } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  wouldAllow,
} from "../access-control/index.ts";
import type { AgentBudgetAlertStore } from "./ports/agent-budget-alert-store.ts";

// The right that reads an agent's budget: its alerts are read with it.
const READ = "agent.budget_read";

/**
 * The admin inbox's budget lines: this month's alerts of the agents whose
 * budget the caller may read, each agent judged once and nothing recorded,
 * as a list that shows less rather than refuses.
 */
export function createAgentBudgetAlertService(deps: {
  authorization: AuthorizationPolicy;
  store: AgentBudgetAlertStore;
}) {
  const { authorization, store } = deps;
  return {
    async listAgentBudgetAlerts(
      caller: Caller,
    ): Promise<AgentBudgetAlertsResponse> {
      const alerts = await store.thisMonth(caller.ownerId);
      const readable = new Map<string, boolean>();
      for (const agentId of new Set(alerts.map((alert) => alert.agentId))) {
        readable.set(
          agentId,
          await wouldAllow(authorization, caller, READ, {
            kind: "agent",
            id: agentId,
          }),
        );
      }
      return {
        items: alerts
          .filter((alert) => readable.get(alert.agentId) === true)
          .map((alert) => ({
            agent_id: alert.agentId.toLowerCase(),
            agent_name: alert.agentName,
            line: alert.line,
            period_start: alert.periodStart,
            created_at: alert.createdAt.toISOString(),
          })),
      };
    },
  };
}

export type AgentBudgetAlertService = ReturnType<
  typeof createAgentBudgetAlertService
>;
