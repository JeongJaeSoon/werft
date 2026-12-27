import { z } from "zod";
import {
  clientMessageIdSchema,
  conversationInputIdSchema,
  conversationInputSlackMirrorSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import {
  FILE_IDS_DESCRIPTION,
  messageFileIdsSchema,
} from "../domain/message-files.ts";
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
    /** Null opens a new topic. */
    topic_id: conversationTopicIdSchema.nullable(),
    client_message_id: clientMessageIdSchema,
    /** Blank only with files, whose names count toward its length. */
    body: z.string().max(CONVERSATION_TURN_TEXT_MAX).refine(storesAsSent),
    file_ids: messageFileIdsSchema
      .optional()
      .meta({ description: FILE_IDS_DESCRIPTION }),
  })
  .strict()
  .refine(({ body, file_ids }) => body !== "" || (file_ids?.length ?? 0) > 0, {
    message: "Message is blank",
    path: ["body"],
  });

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
