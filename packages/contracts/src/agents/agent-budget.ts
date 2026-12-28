import { z } from "zod";
import {
  AGENT_BUDGET_ALERT_LINE_VALUES,
  AGENT_BUDGET_COST_USD_MAX,
} from "../domain/budget.ts";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  receiptIdSchema,
} from "../shared/index.ts";

// An agent's monthly budget (the agent's budget account), months cut in the
// installation's budget time zone. Every agent has one: 0 until an admin sets
// it.
/**
 * `details.reason_code` of every refusal an agent's budget of 0 makes: a new
 * session, a session's input and its resume. Apart from `BUDGET_EXCEEDED`,
 * which a budget that was used up answers.
 */
export const AGENT_BUDGET_ZERO_REASON = "agent_budget_zero";
export const agentBudgetLimitSchema = z
  .object({
    cost_usd: z.number().nonnegative().max(AGENT_BUDGET_COST_USD_MAX).meta({
      description:
        "USD a month, to six decimals. At 0, as it is until an admin sets one, the agent runs for no one.",
    }),
  })
  .strict();
// The limit row's last write: compared and sent back, never read as a number
// or a time.
const agentBudgetRevisionSchema = z.string().min(1).max(32);
export const putAgentBudgetLimitRequestSchema = agentBudgetLimitSchema
  .extend({
    expected_revision: agentBudgetRevisionSchema.nullable().optional(),
  })
  .strict();
const agentBudgetCostUsageSchema = z
  .object({
    spent: z.number().nonnegative().meta({
      description:
        "Charged this month, estimates included: `billed` and `converted` together.",
    }),
    billed: z.number().nonnegative().optional().meta({
      description: "What providers bill for.",
    }),
    converted: z.number().nonnegative().optional().meta({
      description: "What nobody bills for, counted at the model's price.",
    }),
    converted_in_workspace: z.boolean().optional().meta({
      description:
        "Whether any agent of the workspace has `converted` this month.",
    }),
    reserved: z.number().nonnegative().meta({
      description: "Held by running calls.",
    }),
    agent_stopped: z.boolean().meta({
      description:
        "Spent and reserved together reached `agent_stop_percent` of the budget: the agent's own work is refused.",
    }),
    stopped: z.boolean().meta({
      description:
        "Spent and reserved together reached the budget: every call is refused.",
    }),
  })
  .strict();
const agentBudgetTokenUsageSchema = z
  .object({
    spent: z.number().int().nonnegative(),
    reserved: z.number().int().nonnegative(),
  })
  .strict()
  .meta({ description: "For information: tokens stop nothing." });
export const agentBudgetUsageSchema = z
  .object({
    period_start: z.iso.date().meta({
      description: "This month's first day in `time_zone`.",
    }),
    time_zone: z.string().min(1).meta({
      description:
        "The installation's budget time zone that cut this month: it starts at 00:00 on the 1st there.",
    }),
    agent_stop_percent: z.number().int().min(1).max(100).meta({
      description:
        "Where the agent's own work stops, in percent of the budget.",
    }),
    short_of_percent: z
      .literal(AGENT_BUDGET_ALERT_LINE_VALUES)
      .nullable()
      .optional()
      .meta({
        description:
          "Work has stopped under this percent of the budget, as a call this month would have cost more than is left below it: `80` is the agent's own work, `100` what people ask for too. Null when no call was, and once the budget is raised. Absent from a server older than the field.",
      }),
    estimated_call_count: z.number().int().nonnegative().meta({
      description: "Calls in `spent` charged from an estimate.",
    }),
    cost_usd: agentBudgetCostUsageSchema,
    tokens: agentBudgetTokenUsageSchema,
  })
  .strict();
const agentBudgetLimitBaseSchema = z
  .object({
    agent_id: agentIdSchema,
    limit: agentBudgetLimitSchema,
    revision: agentBudgetRevisionSchema.nullable(),
  })
  .strict();
export const agentBudgetLimitResponseSchema = agentBudgetLimitBaseSchema
  .extend({
    usage: agentBudgetUsageSchema,
    unpriced_model: z.string().nullable().optional().meta({
      description:
        "The agent's current model when it has no price: its calls take nothing from the budget.",
    }),
  })
  .strict();
export const listAgentBudgetsQuerySchema = paginationQuerySchema;
/** Every agent not deleted, drafts included, by name then id. */
export const listAgentBudgetsResponseSchema = pageSchema(
  agentBudgetLimitResponseSchema
    .extend({
      name: z.string(),
      team: z
        .object({ id: z.uuid(), name: z.string() })
        .strict()
        .nullable()
        .meta({
          description: "Null when archived.",
        }),
      days: z
        .array(
          z
            .object({
              date: z.iso.date(),
              cost_usd: z.number(),
              tokens: z.number().int(),
            })
            .strict(),
        )
        .meta({
          description: "This month by day, oldest first.",
        }),
    })
    .strict(),
);
export const putAgentBudgetLimitResponseSchema = agentBudgetLimitBaseSchema
  .extend({
    /** Null when the limit already was what was asked: nothing was written. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export type AgentBudgetLimit = z.infer<typeof agentBudgetLimitSchema>;
export type PutAgentBudgetLimitRequest = z.infer<
  typeof putAgentBudgetLimitRequestSchema
>;
export type AgentBudgetLimitResponse = z.infer<
  typeof agentBudgetLimitResponseSchema
>;
export type AgentBudgetUsage = z.infer<typeof agentBudgetUsageSchema>;
export type ListAgentBudgetsQuery = z.infer<typeof listAgentBudgetsQuerySchema>;
export type ListAgentBudgetsResponse = z.infer<
  typeof listAgentBudgetsResponseSchema
>;
export type PutAgentBudgetLimitResponse = z.infer<
  typeof putAgentBudgetLimitResponseSchema
>;
