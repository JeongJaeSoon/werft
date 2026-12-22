import { z } from "zod";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  receiptIdSchema,
} from "../shared/index.ts";

// An agent's monthly budget (the agent's budget account), months cut in the
// installation's budget time zone. Every agent has one: 0 until an admin sets
// it. The cost fits the ledger's numeric(14, 6).
export const AGENT_BUDGET_COST_USD_MAX = 99_999_999;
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
        "USD a month, to six decimals. At 0, which is what an agent has until an admin sets a budget, the agent does not run for anyone.",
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
        "What counts against the budget this month, estimates included: `billed` and `converted` together.",
    }),
    billed: z.number().nonnegative().optional().meta({
      description: "The part of `spent` that providers bill for.",
    }),
    converted: z.number().nonnegative().optional().meta({
      description:
        "The part of `spent` that nobody bills for: calls on connections that charge nothing, counted at the model's price.",
    }),
    reserved: z.number().nonnegative().meta({
      description: "Held by running calls.",
    }),
    agent_stopped: z.boolean().meta({
      description:
        "`spent` and `reserved` together reached `agent_stop_percent` of the budget, so work the agent starts on its own is refused.",
    }),
    stopped: z.boolean().meta({
      description:
        "`spent` and `reserved` together reached the budget, so every call is refused.",
    }),
  })
  .strict();
const agentBudgetTokenUsageSchema = z
  .object({
    spent: z.number().int().nonnegative().meta({
      description: "Used this month, estimates included.",
    }),
    reserved: z.number().int().nonnegative().meta({
      description: "Held by running calls.",
    }),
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
        "Where work the agent starts on its own stops, in percent of the budget.",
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
        "The model of the agent's active release when no price table or operator rate prices it, so its calls take nothing from the budget; otherwise null.",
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
          description: "The managing team, or null when it is archived.",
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
          description:
            "What was charged each day this month, oldest first. The days add up to `spent` in `usage`.",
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
