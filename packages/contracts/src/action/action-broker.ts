import { z } from "zod";
import type { AgentError } from "../shared/agent-error.ts";
import { AGENT_NEXT_VALUES } from "../shared/agent-error-rows.ts";

/** `AgentError`, as a tool's `outputSchema` states it. */
export const agentErrorSchema = z
  .object({
    code: z.string(),
    type: z.string().exactOptional(),
    message: z.string(),
    who: z.string().exactOptional(),
    where: z.string().exactOptional(),
    reason: z.enum(["unknown", "withheld"]).exactOptional(),
    next: z.enum(AGENT_NEXT_VALUES),
    retry_after: z.union([z.number(), z.string()]).exactOptional(),
    outside_text: z.string().exactOptional(),
    id: z.string().exactOptional(),
  })
  .strict();

/** What a tool answers: its result, or the error every failure is told as. */
export type ActionResult<T> = { ok: true; result: T } | { error: AgentError };

export function actionResultSchema<T extends z.ZodType>(result: T) {
  return z.union([
    z.object({ ok: z.literal(true), result }).strict(),
    z.object({ error: agentErrorSchema }).strict(),
  ]);
}
