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

// The engine's two ways to write "this and anything after it".
const PREFIX = /^(.*?)(?::\*| \*)$/s;

/**
 * What a rule covers, for each surface to word: commands that start so, one
 * command, a tool within its bounds, or the tool whatever it is given.
 */
export function ruleCovers(
  rule: PendingRememberRule,
  runsCommands: boolean,
):
  | { readonly kind: "commands_starting"; readonly start: string }
  | { readonly kind: "command"; readonly command: string }
  | { readonly kind: "tool_within"; readonly within: string }
  | { readonly kind: "tool" } {
  const content = rule.rule_content;
  if (content === undefined) return { kind: "tool" };
  if (!runsCommands) {
    return { kind: "tool_within", within: content.replace(/^domain:/, "") };
  }
  const start = PREFIX.exec(content)?.[1];
  // A `*` left in what comes before is the engine's too, so the rule is shown
  // whole.
  return start !== undefined && start !== "" && !start.includes("*")
    ? { kind: "commands_starting", start }
    : { kind: "command", command: content };
}
