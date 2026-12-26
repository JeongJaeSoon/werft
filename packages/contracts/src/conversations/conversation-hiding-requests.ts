import { z } from "zod";
import {
  opaqueCursorSchema,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  sessionIdSchema,
} from "../shared/index.ts";
import { conversationHideReasonSchema } from "./conversation-hiding.ts";

// What hiding a conversation is asked with. Apart from the answers, which the
// core package's `./schemas` entry carries.

/**
 * What names a conversation: the id of a session of it or of its topic, the
 * console address of the session, a link to a Slack message in it, or the
 * first eight characters of the session's id for one the caller may see.
 */
const conversationNameSchema = z.string().trim().min(1).max(2048);

export const previewConversationHidingQuerySchema = z.object({
  conversation: conversationNameSchema,
});

export const hideConversationRequestSchema = z.union([
  z
    .object({
      conversation: conversationNameSchema,
      reason: conversationHideReasonSchema,
      /** The copies to leave as they are. */
      keep_session_ids: z.array(sessionIdSchema).max(1000).default([]),
    })
    .strict(),
  z.object({ hide_request_id: z.uuid() }).strict(),
]);

export const hiddenConversationParamsSchema = z.object({ id: z.uuid() });

export const listHiddenConversationsQuerySchema = z.object({
  cursor: opaqueCursorSchema.optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGE_LIMIT_MAX)
    .default(PAGE_LIMIT_DEFAULT),
});

/** Of a conversation of the caller's, by the id of its session or topic. */
export const conversationHidingQuerySchema = z.object({
  conversation_id: z.uuid(),
});

export const requestConversationHidingRequestSchema = z
  .object({
    conversation_id: z.uuid(),
    reason: conversationHideReasonSchema.nullable().default(null),
  })
  .strict();

export type HideConversationRequest = z.infer<
  typeof hideConversationRequestSchema
>;
export type ListHiddenConversationsQuery = z.infer<
  typeof listHiddenConversationsQuerySchema
>;
export type RequestConversationHidingRequest = z.infer<
  typeof requestConversationHidingRequestSchema
>;
