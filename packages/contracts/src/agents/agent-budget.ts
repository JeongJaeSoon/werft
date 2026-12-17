import { z } from "zod";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  receiptIdSchema,
} from "../shared/index.ts";

// An agent's monthly budget limit (the agent's budget account), months cut in
// the installation's budget time zone. Each part may be unset; with neither
// the agent has no limit. The cost fits the ledger's numeric(14, 6).
export const AGENT_BUDGET_COST_USD_MAX = 99_999_999;
export const agentBudgetLimitSchema = z
  .object({
    cost_usd: z
      .number()
      .nonnegative()
      .max(AGENT_BUDGET_COST_USD_MAX)
      .nullable()
      .meta({
        description:
          "USD a month, to six decimals; null leaves cost unlimited.",
      }),
    tokens: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable()
      .meta({ description: "Tokens a month; null leaves tokens unlimited." }),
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
const agentBudgetPartUsageSchema = <T extends z.ZodNumber>(amount: T) =>
  z
    .object({
      spent: amount.meta({
        description: "Charged this month, estimates included.",
      }),
      reserved: amount.meta({ description: "Held by running calls." }),
      agent_stopped: z.boolean().nullable().meta({
        description:
          "Spent and reserved together reached `agent_stop_percent` of this part's limit: the agent's own work is refused. Null: no limit.",
      }),
      stopped: z.boolean().nullable().optional().meta({
        description:
          "Spent and reserved together reached this part's limit: every call is refused. Null: no limit.",
      }),
    })
    .strict();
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
      description: "Where the agent's own work stops, in percent of a limit.",
    }),
    estimated_call_count: z.number().int().nonnegative().meta({
      description: "Calls in `spent` charged from an estimate.",
    }),
    cost_usd: agentBudgetPartUsageSchema(z.number().nonnegative()),
    tokens: agentBudgetPartUsageSchema(z.number().int().nonnegative()),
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
  .extend({ usage: agentBudgetUsageSchema })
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
        .meta({ description: "The managing team; null when archived." }),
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
            "Charged each day this month, oldest first; they add up to `usage`'s spent.",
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
