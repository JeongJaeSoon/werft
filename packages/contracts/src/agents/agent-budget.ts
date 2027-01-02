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
// installation's budget time zone. Every agent has one: 0 until an owner sets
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
        "USD a month, to six decimals. At 0, as it is until an owner sets one, the agent runs for no one.",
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
        "The same as `stopped`. An older server stopped some work at `agent_stop_percent`.",
    }),
    stopped: z.boolean().meta({
      description:
        "No call goes through: the budget is spent, or no call fits in what is left of it (`short_of_percent`). False again once one does, the budget is raised or the month ends. What running calls hold does not count, as it comes back.",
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
        "Where the agent's work stops, in percent of the budget: 100. Less from an older server.",
    }),
    short_of_percent: z
      .literal(AGENT_BUDGET_ALERT_LINE_VALUES)
      .nullable()
      .optional()
      .meta({
        description:
          "`100` when the agent is stopped with some of the budget left: a call was refused for it, and it is too little for a turn's call on the model the agent has now too. Null otherwise. An older server also answers `80`.",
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
    turn_call_usd: z.number().nonnegative().nullable().optional().meta({
      description:
        "What one model call of the agent's turn in a conversation holds of the budget while it runs, before what the agent's own instructions add to it: a budget that is not more than this lets none through. Null while the agent has no model or nothing prices it.",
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
