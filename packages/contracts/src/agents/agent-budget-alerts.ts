import { z } from "zod";
import { AGENT_BUDGET_ALERT_LINE_VALUES } from "../domain/budget.ts";
import { agentIdSchema, timestampSchema } from "../shared/index.ts";

export const agentBudgetAlertSchema = z
  .object({
    agent_id: agentIdSchema,
    agent_name: z.string(),
    percent: z.literal(AGENT_BUDGET_ALERT_LINE_VALUES).meta({
      description:
        "At 80 nothing has stopped: it is told ahead of time. At 100 all the agent's work has.",
    }),
    short: z.literal(true).optional().meta({
      description:
        "The agent stopped with some of the budget left: it is too little for any call. Absent when the budget is spent.",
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
