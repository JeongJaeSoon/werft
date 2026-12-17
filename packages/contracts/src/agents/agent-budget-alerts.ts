import { z } from "zod";
import { AGENT_BUDGET_ALERT_LINE_VALUES } from "../domain/budget.ts";
import { agentIdSchema, timestampSchema } from "../shared/index.ts";

export const agentBudgetAlertSchema = z
  .object({
    agent_id: agentIdSchema,
    agent_name: z.string(),
    line: z.literal(AGENT_BUDGET_ALERT_LINE_VALUES).meta({
      description:
        "Percent of the agent's monthly budget reached: at 80 its own work stops, at 100 every call does.",
    }),
    period_start: z.iso.date().meta({
      description: "The month's first day.",
    }),
    created_at: timestampSchema,
  })
  .strict();

/**
 * This month's alerts of the agents whose budget the caller may read,
 * oldest first: a workspace admin's are every agent's, an agent admin's
 * their own agents'. Nothing to read is an empty list.
 */
export const agentBudgetAlertsResponseSchema = z
  .object({ items: z.array(agentBudgetAlertSchema) })
  .strict();

export type AgentBudgetAlert = z.infer<typeof agentBudgetAlertSchema>;
export type AgentBudgetAlertsResponse = z.infer<
  typeof agentBudgetAlertsResponseSchema
>;
