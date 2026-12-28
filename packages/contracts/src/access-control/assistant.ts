import { z } from "zod";
import { agentSchema, settingsSaveSchema } from "../agents/agents.ts";
import { AGENT_BUDGET_COST_USD_MAX } from "../domain/budget.ts";
import { putAgentUsageRequestSchema } from "./agent-usage.ts";
import type { UserLocale } from "./auth.ts";

// The workspace's one assistant. A workspace manager turns it on once and sets
// who uses it, its monthly budget and its model; nobody makes a second one or
// gives it another name or face. Who uses it, its budget, its emergency stop
// and its deletion are the `/v1/agents/{id}` routes every agent has.

export const ASSISTANT_NAMES = {
  ko: "Werft 비서",
  en: "Werft Assistant",
  ja: "Werft アシスタント",
} as const satisfies Record<UserLocale, string>;

const assistantModelSchema = z
  .object({
    connection_id: z.string().min(1).max(128),
    /** One of the connection's models. */
    model: z.string().min(1).max(128),
  })
  .strict();

export const turnOnAssistantRequestSchema = assistantModelSchema
  .extend({
    usage: putAgentUsageRequestSchema,
    monthly_budget_usd: z
      .number()
      .nonnegative()
      .max(AGENT_BUDGET_COST_USD_MAX)
      .meta({
        description:
          "USD a month, to six decimals, for everyone who uses it together. At 0 it does nothing.",
      }),
  })
  .strict();

export const updateAssistantRequestSchema = assistantModelSchema;

export const assistantSchema = agentSchema
  .pick({
    id: true,
    name: true,
    character: true,
    status: true,
    emergency_stop: true,
    awaiting_budget: true,
  })
  .extend({
    /** Whether the caller may use it. */
    usable: z.boolean(),
    /** False until its settings are in use, after a refused first save. */
    ready: z.boolean(),
    /** What was last saved; null for whoever may not change it. */
    settings: assistantModelSchema
      .extend({ failure: z.string().min(1).max(128).nullable() })
      .nullable(),
  })
  .strict();

/** `assistant` is null while the workspace has not turned it on. */
export const getAssistantResponseSchema = z
  .object({ assistant: assistantSchema.nullable() })
  .strict();

export const saveAssistantResponseSchema = z
  .object({ assistant: assistantSchema, settings_save: settingsSaveSchema })
  .strict();

export type Assistant = z.infer<typeof assistantSchema>;
export type TurnOnAssistantRequest = z.infer<
  typeof turnOnAssistantRequestSchema
>;
export type UpdateAssistantRequest = z.infer<
  typeof updateAssistantRequestSchema
>;
export type GetAssistantResponse = z.infer<typeof getAssistantResponseSchema>;
export type SaveAssistantResponse = z.infer<typeof saveAssistantResponseSchema>;
