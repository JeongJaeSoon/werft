import { listAgentBudgetAlertsResponseSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID } from "../shared.ts";

export const agentBudgetAlertsApi = defineApi({
  listAgentBudgetAlerts: {
    method: "get",
    path: "/v1/agent-budget-alerts",
    tag: "Agents",
    summary: "Agents near or at the end of their monthly budget",
    description:
      "Lists agents that used 80% of their monthly budget or were stopped by it, one alert per agent, oldest first. Workspace owners see every agent, and an agent's managers and the people in its managing team and additional teams see their own. Anyone else gets an empty list.\n\n`percent` is 80 while the agent works on as before, and 100 when all its work has stopped. With `short`, it stopped with some of the budget left, but too little for any call.\n\nAn alert goes away when the month ends or the budget is raised enough, and one of 100 also once a call of the agent goes through again. An agent with a budget of 0 has none.",
    auth: "session",
    success: {
      status: 200,
      schema: listAgentBudgetAlertsResponseSchema,
      description: "The alerts of the agents you may read.",
      example: {
        items: [
          {
            agent_id: EXAMPLE_AGENT_ID,
            agent_name: "release keeper",
            percent: 80,
            period_start: "2026-12-01",
            reached_at: "2026-12-14T11:20:00.000Z",
          },
        ],
      },
    },
    errors: [401, 503],
  },
});
