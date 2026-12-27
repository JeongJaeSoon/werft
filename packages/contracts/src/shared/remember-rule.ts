import { z } from "zod";

/**
 * One permission rule the engine proposed to remember for the session: the
 * tool, and the part of its input the rule matches when it has one. A rule
 * the engine would add is always an allow; anything else is dropped before
 * it is offered.
 */
export const rememberRuleSchema = z
  .object({
    tool_name: z.string().min(1),
    rule_content: z.string().min(1).optional(),
  })
  .strict();
export type PendingRememberRule = z.infer<typeof rememberRuleSchema>;
