import { z } from "zod";
import {
  conversationInputIdSchema,
  conversationInputSlackMirrorSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import { DM_NOT_STARTED_REASON_VALUES } from "./direct-messages.ts";

// A person's own message to an agent in their DM, written in the console.

/**
 * Whether Postgres keeps the text as sent: it takes no NUL, and stores a
 * lone surrogate as U+FFFD.
 */
export function storesAsSent(text: string): boolean {
  return !text.includes("\u0000") && !/\p{Cs}/u.test(text);
}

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

export const resendDmMirrorResponseSchema = z
  .object({ mirror: z.literal("pending") })
  .strict();

export const startDmTaskDraftResponseSchema = z
  .object({ state: z.literal("accepted") })
  .strict();

export type StartDmTaskDraftResponse = z.infer<
  typeof startDmTaskDraftResponseSchema
>;
export type PostDmMessageResponse = z.infer<typeof postDmMessageResponseSchema>;
export type ResendDmMirrorResponse = z.infer<
  typeof resendDmMirrorResponseSchema
>;
