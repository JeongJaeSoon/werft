import { z } from "zod";
import {
  clientMessageIdSchema,
  conversationInputIdSchema,
  conversationInputSlackMirrorSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import { agentIdSchema } from "../shared/ids.ts";
import { CONVERSATION_TURN_TEXT_MAX } from "../worker-protocol/conversation-turn.ts";
import { DM_NOT_STARTED_REASON_VALUES } from "./direct-messages.ts";

// A person's own message to an agent in their DM, written in the console.

/**
 * Whether Postgres keeps the text as sent: it takes no NUL, and stores a
 * lone surrogate as U+FFFD.
 */
export function storesAsSent(text: string): boolean {
  return !text.includes("\u0000") && !/\p{Cs}/u.test(text);
}

export const postDmMessageRequestSchema = z
  .object({
    /** Null writes in the talk itself. */
    topic_id: conversationTopicIdSchema.nullable(),
    client_message_id: clientMessageIdSchema,
    body: z
      .string()
      .min(1)
      .max(CONVERSATION_TURN_TEXT_MAX)
      .refine(storesAsSent),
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
