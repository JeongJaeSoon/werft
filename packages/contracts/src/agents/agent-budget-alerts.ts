import { z } from "zod";
import { AGENT_BUDGET_ALERT_LINE_VALUES } from "../domain/budget.ts";
import { agentIdSchema, timestampSchema } from "../shared/index.ts";

export const agentBudgetAlertSchema = z
  .object({
    agent_id: agentIdSchema,
    agent_name: z.string(),
    percent: z.literal(AGENT_BUDGET_ALERT_LINE_VALUES).meta({
      description:
        "The share of the monthly budget the agent reached. At 80 its own work has stopped. At 100 work that others ask for has stopped too.",
    }),
    period_start: z.iso.date().meta({
      description: "The first day of the budget month.",
    }),
    reached_at: timestampSchema.meta({
      description:
        "When the agent first reached that share this month. Lowering the budget again does not change it.",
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
