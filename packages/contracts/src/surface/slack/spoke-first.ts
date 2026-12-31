import { z } from "zod";

/** The days the counts cover, up to the request. */
export const SPOKE_FIRST_WINDOW_DAYS = 30;

const countSchema = z.number().int().nonnegative();

export const getAgentSpokeFirstResponseSchema = z
  .object({
    window_days: z.literal(SPOKE_FIRST_WINDOW_DAYS),
    /** Null when the agent is in no channel the caller may see. */
    counts: z
      .object({
        /** Answers and proposals it posted in a channel with no one calling it. */
        spoke_first: countSchema,
        /** Of those, the ones a person wrote under later. */
        answered: countSchema,
        /**
         * Threads of those a person muted, and channels set to answer only
         * when called after one.
         */
        quieted: countSchema,
      })
      .strict()
      .nullable(),
  })
  .strict();
export type GetAgentSpokeFirstResponse = z.infer<
  typeof getAgentSpokeFirstResponseSchema
>;
