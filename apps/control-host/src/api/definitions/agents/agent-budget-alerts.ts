import { listAgentBudgetAlertsResponseSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID } from "../shared.ts";

export const agentBudgetAlertsApi = defineApi({
  listAgentBudgetAlerts: {
    method: "get",
    path: "/v1/agent-budget-alerts",
    tag: "Agents",
    summary: "Agents stopped by their monthly budget",
    description:
      "Lists agents whose monthly budget has stopped some or all of their work, one alert per agent, oldest first. Workspace owners see every agent, and an agent's managers and the people in its managing team and additional teams see their own. Anyone else gets an empty list.\n\n`percent` is 80 when the agent's own work has stopped (routines, watched items, stepping into conversations) and 100 when work that people, API keys and Slack bots ask for has stopped too. With `short`, that share is not reached: some of the budget is left, but too little for one call.\n\nAn alert goes away when the month ends, or when the budget is raised enough for the work to go on. An agent with a budget of 0 has none.",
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
