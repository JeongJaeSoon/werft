import { z } from "zod";
import { justificationSchema } from "../access-control/session-share-requests.ts";
import { CONVERSATION_DELETE_REASON_VALUES } from "../domain/hidden-conversations.ts";
import {
  opaqueCursorSchema,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
} from "../shared/index.ts";

// What hiding and deleting a conversation is asked with. Apart from the
// answers, which the core package's `./schemas` entry carries.

/**
 * What names a conversation: the id of a session of it or of its topic, the
 * console address of the session, a link to a Slack message in it, or the
 * first eight characters of the session's id for one the caller may see.
 */
const conversationNameSchema = z.string().trim().min(1).max(2048);

export const previewConversationHidingQuerySchema = z.object({
  conversation: conversationNameSchema,
});

export const listConversationMemoryQuerySchema =
  previewConversationHidingQuerySchema;

export const hideConversationRequestSchema = z
  .object({
    conversation: conversationNameSchema,
    /** For a conversation of a person who left, and kept with the decision. */
    justification: justificationSchema.optional(),
  })
  .strict();

export const restoreHiddenConversationRequestSchema =
  hideConversationRequestSchema.pick({ justification: true });

/** One reason: chosen, or written for a conversation of a person who left. */
export const deleteConversationRequestSchema = z.union([
  z
    .object({
      conversation: conversationNameSchema,
      reason: z.enum(CONVERSATION_DELETE_REASON_VALUES),
    })
    .strict(),
  z
    .object({
      conversation: conversationNameSchema,
      justification: justificationSchema,
    })
    .strict(),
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

export type HideConversationRequest = z.infer<
  typeof hideConversationRequestSchema
>;
export type RestoreHiddenConversationRequest = z.infer<
  typeof restoreHiddenConversationRequestSchema
>;
export type DeleteConversationRequest = z.infer<
  typeof deleteConversationRequestSchema
>;
export type ListHiddenConversationsQuery = z.infer<
  typeof listHiddenConversationsQuerySchema
>;
