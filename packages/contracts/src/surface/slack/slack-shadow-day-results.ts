import { z } from "zod";
import { agentIdSchema, timestampSchema } from "../../shared/index.ts";

/** How long after its first day ends an agent's result is still listed. */
export const SHADOW_DAY_RESULT_DAYS = 7;
/** The most agents one answer lists. */
export const SHADOW_DAY_RESULT_MAX_AGENTS = 3;
/** The most messages one agent shows as an example. */
export const SHADOW_DAY_RESULT_MAX_EXAMPLES = 2;

export const shadowDayExampleSchema = z
  .object({
    channel_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    /** The message the agent would have answered; its text is not sent. */
    url: z.url(),
    judged_at: timestampSchema,
  })
  .strict();

export const shadowDayResultSchema = z
  .object({
    agent_id: agentIdSchema,
    name: z.string(),
    /** The first day, from when its first channel could be heard. */
    started_at: timestampSchema,
    ended_at: timestampSchema,
    /** Messages the agent read in the day: `would_speak` plus `quiet`. */
    judged: z.number().int().nonnegative(),
    /** Messages it would have answered. */
    would_speak: z.number().int().nonnegative(),
    /** Messages it read and let pass. */
    quiet: z.number().int().nonnegative(),
    /** The latest two it would have answered, in channels the reader may see. */
    examples: z.array(shadowDayExampleSchema),
  })
  .strict();

export const shadowDayResultsSchema = z
  .object({ items: z.array(shadowDayResultSchema) })
  .strict();

export type ShadowDayResult = z.infer<typeof shadowDayResultSchema>;
export type ShadowDayResults = z.infer<typeof shadowDayResultsSchema>;
