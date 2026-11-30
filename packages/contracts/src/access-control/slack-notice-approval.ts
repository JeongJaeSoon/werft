import { z } from "zod";
import { conversationRolloutSchema } from "../agents/surfaces.ts";

export const getSlackNoticeResponseSchema = z
  .object({
    /** The agent's conversation switch. */
    rollout: conversationRolloutSchema,
    /** The reader may change `rollout`: a workspace owner or admin. */
    can_approve: z.boolean(),
  })
  .strict();

export const setConversationRolloutRequestSchema = z
  .object({
    /** `on` only from `shadow`; from `off` it is refused. No approval is asked. */
    rollout: conversationRolloutSchema,
  })
  .strict();

export type GetSlackNoticeResponse = z.infer<
  typeof getSlackNoticeResponseSchema
>;
export type SetConversationRolloutRequest = z.infer<
  typeof setConversationRolloutRequestSchema
>;
