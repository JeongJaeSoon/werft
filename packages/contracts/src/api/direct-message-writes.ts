import { z } from "zod";
import {
  clientMessageIdSchema,
  conversationInputIdSchema,
  conversationInputSlackMirrorSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import { agentIdSchema } from "../shared/ids.ts";
import { CONVERSATION_TURN_TEXT_MAX } from "../worker-protocol/conversation-runtime.ts";
import { DM_NOT_STARTED_REASON_VALUES } from "./direct-messages.ts";

// A person's own message to an agent in their DM, written in the console.

export const postDmMessageRequestSchema = z
  .object({
    /** Null opens a new topic. */
    topic_id: conversationTopicIdSchema.nullable(),
    client_message_id: clientMessageIdSchema,
    body: z.string().min(1).max(CONVERSATION_TURN_TEXT_MAX),
  })
  .strict();

export const postDmMessageResponseSchema = z
  .object({
    id: conversationInputIdSchema,
    topic_id: conversationTopicIdSchema,
    /** From 1 within the topic. */
    seq: z.number().int().positive(),
    mirror: conversationInputSlackMirrorSchema,
    /** Why no turn answers it yet, as a topic's read says; null once one does. */
    not_started: z
      .object({ reason: z.enum(DM_NOT_STARTED_REASON_VALUES) })
      .strict()
      .nullable(),
  })
  .strict();

export const dmMessageParamsSchema = z.object({
  id: agentIdSchema,
  message_id: conversationInputIdSchema,
});

export const resendDmMirrorResponseSchema = z
  .object({ mirror: z.literal("pending") })
  .strict();

export type PostDmMessageRequest = z.infer<typeof postDmMessageRequestSchema>;
export type PostDmMessageResponse = z.infer<typeof postDmMessageResponseSchema>;
export type ResendDmMirrorResponse = z.infer<
  typeof resendDmMirrorResponseSchema
>;
