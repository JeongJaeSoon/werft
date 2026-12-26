import { z } from "zod";
import { AGENT_BUDGET_ALERT_LINE_VALUES } from "../domain/budget.ts";
import { agentIdSchema, timestampSchema } from "../shared/index.ts";

export const agentBudgetAlertSchema = z
  .object({
    agent_id: agentIdSchema,
    agent_name: z.string(),
    percent: z.literal(AGENT_BUDGET_ALERT_LINE_VALUES).meta({
      description:
        "Whose work has stopped. At 80 the agent's own, at 100 every call.",
    }),
    short: z.literal(true).optional().meta({
      description:
        "The agent has not reached that share: some of the budget is left, but too little for one call. Absent when it reached it.",
    }),
    period_start: z.iso.date(),
    reached_at: timestampSchema.meta({
      description: "When that first happened this month.",
    }),
  })
  .strict();

/** At most one alert per agent, oldest first. */
export const listAgentBudgetAlertsResponseSchema = z
  .object({ items: z.array(agentBudgetAlertSchema) })
  .strict();

export type AgentBudgetAlert = z.infer<typeof agentBudgetAlertSchema>;
export type ListAgentBudgetAlertsResponse = z.infer<
  typeof listAgentBudgetAlertsResponseSchema
>;
