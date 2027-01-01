import { z } from "zod";
import {
  agentIdSchema,
  namedPeopleSchema,
  receiptIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";

/**
 * What the rules of one place, a workspace or an agent, may take. Both places
 * full have to fit beside the engine's other rules (`RULES_SIZE` in the Claude
 * runtime, held by `judged-groups.integration.test.ts`). `total` is the one to
 * change when there is room for more.
 */
export const AUTO_MODE_ALLOW_RULE_LIMITS = {
  rule: 1_024,
  total: 1_300,
  count: 50,
} as const;

/**
 * JSON writes one as six bytes where the limits count one character, and a
 * lone half of a surrogate pair is no character at all.
 */
const UNWRITABLE = /[\p{Cc}\p{Cs}]/u;
/** The engine reads this entry as its own rules, not as a sentence. */
const ENGINE_DEFAULTS = "$defaults";

export const isAutoModeAllowRuleText = (text: string): boolean =>
  text.trim() !== "" &&
  text.trim() !== ENGINE_DEFAULTS &&
  !UNWRITABLE.test(text.replace(/[\r\n\t]/g, ""));

export type AutoModeAllowRuleRefusal = {
  reason_code:
    | "allow_rule_too_long"
    | "allow_rules_too_long"
    | "too_many_allow_rules";
  max: number;
  /** How many characters, or rules, have to go. */
  over: number;
};

/** Why `text` has no place beside the place's `others`; null where it has. */
export function autoModeAllowRuleRefusal(
  others: readonly string[],
  text: string,
): AutoModeAllowRuleRefusal | null {
  const { rule, total, count } = AUTO_MODE_ALLOW_RULE_LIMITS;
  const length = others.reduce((sum, other) => sum + other.length, text.length);
  const asked = [
    ["allow_rule_too_long", rule, text.length],
    ["too_many_allow_rules", count, others.length + 1],
    ["allow_rules_too_long", total, length],
  ] as const;
  for (const [reason_code, max, size] of asked) {
    if (size > max) return { reason_code, max, over: size - max };
  }
  return null;
}

export const autoModeAllowRuleRequestSchema = z
  .object({
    text: z
      .string()
      .refine(isAutoModeAllowRuleText, {
        error:
          "Must be a sentence of its own, without control characters other than a line break or a tab",
      })
      .meta({
        description: `What may be done and where, in the owner's own words. Kept and sent to auto mode as written. Up to ${AUTO_MODE_ALLOW_RULE_LIMITS.rule} characters (UTF-16 code units).`,
      }),
  })
  .strict();

export const autoModeAllowRuleSchema = z
  .object({
    id: z.uuid(),
    text: z.string(),
    /** Whoever wrote the text as it is now, and when. */
    updated_by: userIdSchema,
    updated_at: timestampSchema,
  })
  .strict();

const rulesSchema = z.array(autoModeAllowRuleSchema);

/** Oldest first. */
export const workspaceAutoModeAllowRulesSchema = z
  .object({ rules: rulesSchema, people: namedPeopleSchema })
  .strict();

export const agentAutoModeAllowRulesSchema = z
  .object({
    /** The agent's own; its workspace's apply to it as well. */
    rules: rulesSchema,
    workspace_rules: rulesSchema,
    /**
     * Whether the agent's settings in use run in auto mode, which their model
     * and connection decide. The rules are kept but reach no session where
     * they do not. Null while the agent has no settings in use.
     */
    in_auto_mode: z.boolean().nullable(),
    people: namedPeopleSchema,
  })
  .strict();

/** The latest changes to an agent's own rules, newest first. */
export const AUTO_MODE_ALLOW_RULE_CHANGES_MAX = 50;
export const autoModeAllowRuleChangesSchema = z
  .object({
    items: z.array(
      z
        .object({
          receipt_id: receiptIdSchema,
          change: z.enum(["added", "edited", "deleted"]),
          /** Null for an added rule. */
          text_before: z.string().nullable(),
          /** Null for a deleted rule. */
          text_after: z.string().nullable(),
          changed_by: userIdSchema,
          changed_at: timestampSchema,
        })
        .strict(),
    ),
    people: namedPeopleSchema,
  })
  .strict();

export const savedAutoModeAllowRuleSchema = z
  .object({
    rule: autoModeAllowRuleSchema,
    receipt_id: receiptIdSchema.nullable().meta({
      description: "Null when the text was already the one asked for.",
    }),
  })
  .strict();

export const deletedAutoModeAllowRuleSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();

export const workspaceAutoModeAllowRuleParamsSchema = z.object({
  id: z.uuid(),
  rule_id: z.uuid(),
});
export const agentAutoModeAllowRuleParamsSchema = z.object({
  id: agentIdSchema,
  rule_id: z.uuid(),
});

export type AutoModeAllowRule = z.infer<typeof autoModeAllowRuleSchema>;
export type WorkspaceAutoModeAllowRules = z.infer<
  typeof workspaceAutoModeAllowRulesSchema
>;
export type AgentAutoModeAllowRules = z.infer<
  typeof agentAutoModeAllowRulesSchema
>;
export type AutoModeAllowRuleChanges = z.infer<
  typeof autoModeAllowRuleChangesSchema
>;
export type SavedAutoModeAllowRule = z.infer<
  typeof savedAutoModeAllowRuleSchema
>;
