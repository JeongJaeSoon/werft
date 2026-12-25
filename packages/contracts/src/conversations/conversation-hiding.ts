import { z } from "zod";
import { sessionStatusSchema } from "../api/session.ts";
import {
  CONVERSATION_DELETE_REASON_VALUES,
  CONVERSATION_DELETION_VALUES,
  CONVERSATION_HIDE_REASON_VALUES,
  HIDDEN_CONVERSATION_REASON_VALUES,
  HIDDEN_CONVERSATION_STATE_VALUES,
} from "../domain/hidden-conversations.ts";
import { HIDDEN_SESSION_RELATION_VALUES } from "../domain/hidden-sessions.ts";
import {
  agentIdSchema,
  opaqueCursorSchema,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";

// Hiding a conversation, asking for it, and the list of the hidden ones.
// Ids, times and chosen reasons; a title only for who may see it.

/**
 * What names a conversation: the id of a session of it or of its topic, the
 * console address of the session, a link to a Slack message in it, or the
 * first eight characters of the session's id for one the caller may see.
 */
const conversationNameSchema = z.string().trim().min(1).max(2048);

export const conversationHideReasonSchema = z.enum(
  CONVERSATION_HIDE_REASON_VALUES,
);

const countSchema = z.number().int().nonnegative();

export const hidingConversationSchema = z
  .object({
    session_id: sessionIdSchema.nullable(),
    topic_id: z.uuid().nullable(),
    place: z
      .object({
        kind: z.enum(["channel", "private_channel", "dm", "routine", "web"]),
        /** A private channel's goes to its members alone. */
        channel_name: z.string().nullable(),
        /** Its Slack thread; null for one held in no thread. */
        thread_url: z.string().nullable(),
      })
      .strict(),
    title: z.string().nullable(),
    agent_id: agentIdSchema.nullable(),
    requested_by_user_id: userIdSchema.nullable(),
    last_at: timestampSchema,
    sessions: z.array(
      z
        .object({
          id: sessionIdSchema,
          /** Opened from it, or taken on or forked from one that was. */
          relation: z.enum(HIDDEN_SESSION_RELATION_VALUES),
          title: z.string().nullable(),
          status: sessionStatusSchema,
          agent_id: agentIdSchema.nullable(),
          requested_by_user_id: userIdSchema.nullable(),
          /** Approvals and questions it waits on. */
          waiting_count: countSchema,
        })
        .strict(),
    ),
    /** Lines of the channel's summary came from it. */
    in_channel_summary: z.boolean(),
    memory_file_count: countSchema,
    pull_request_urls: z.array(z.string()),
    /** The routines made in it, which run on. */
    routine_count: countSchema,
    /** Those of them the caller may see. */
    routines: z.array(
      z
        .object({ id: z.uuid(), agent_id: agentIdSchema, name: z.string() })
        .strict(),
    ),
    /** Work of its sessions ended with nobody knowing how. */
    unsettled_work: z.boolean(),
  })
  .strict();

export const previewConversationHidingQuerySchema = z.object({
  conversation: conversationNameSchema,
});

export const previewConversationHidingResponseSchema = z.discriminatedUnion(
  "state",
  [
    z
      .object({
        state: z.literal("shown"),
        /** Null for one the caller may not see. */
        conversation: hidingConversationSchema.nullable(),
      })
      .strict(),
    z.object({ state: z.literal("hidden"), hidden_id: z.uuid() }).strict(),
  ],
);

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

export const hiddenConversationSchema = z
  .object({
    id: z.uuid(),
    state: z.enum(HIDDEN_CONVERSATION_STATE_VALUES),
    reason: z.enum(HIDDEN_CONVERSATION_REASON_VALUES),
    hidden_at: timestampSchema,
    /** Null for one hidden again after a restore from a backup. */
    hidden_by_user_id: userIdSchema.nullable(),
    delete_reason: z.enum(CONVERSATION_DELETE_REASON_VALUES).nullable(),
    delete_after: timestampSchema.nullable(),
    deleted_at: timestampSchema.nullable(),
    /** The id it goes by: of its session, or of its topic with none. */
    name_id: z.uuid(),
    restorable: z.boolean(),
    /** Null for one the caller hid and may not see. */
    conversation: hidingConversationSchema.nullable(),
  })
  .strict();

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

export const listHiddenConversationsResponseSchema = z
  .object({
    items: z.array(hiddenConversationSchema).max(PAGE_LIMIT_MAX),
    next_cursor: opaqueCursorSchema.nullable(),
  })
  .strict();

export const listConversationHideRequestsResponseSchema = z
  .object({
    items: z.array(
      z
        .object({
          id: z.uuid(),
          requested_by_user_id: userIdSchema,
          requested_at: timestampSchema,
          reason: conversationHideReasonSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();

const ownHideRequestSchema = z
  .object({ id: z.uuid(), requested_at: timestampSchema })
  .strict();

/** Of a conversation of the caller's, by the id of its session or topic. */
export const conversationHidingQuerySchema = z.object({
  conversation_id: z.uuid(),
});

export const conversationHidingResponseSchema = z
  .object({
    /** The caller started it, and it is not hidden. */
    may_request: z.boolean(),
    /** The caller's request that waits. */
    request: ownHideRequestSchema.nullable(),
    hidden: z
      .object({
        hidden_at: timestampSchema,
        /** When the caller asked for it, if they did. */
        requested_at: timestampSchema.nullable(),
        restored_by: z.enum(["admin", "primary_owner"]),
        /** Its content is being deleted, or is; nothing brings it back. */
        deletion: z.enum(CONVERSATION_DELETION_VALUES).nullable(),
        /** Its messages in Slack are still there. */
        in_slack: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export const requestConversationHidingRequestSchema = z
  .object({
    conversation_id: z.uuid(),
    reason: conversationHideReasonSchema.nullable().default(null),
  })
  .strict();

export const requestConversationHidingResponseSchema = z
  .object({ request: ownHideRequestSchema })
  .strict();

export type HidingConversationView = z.infer<typeof hidingConversationSchema>;
export type PreviewConversationHidingResponse = z.infer<
  typeof previewConversationHidingResponseSchema
>;
export type HideConversationRequest = z.infer<
  typeof hideConversationRequestSchema
>;
export type HiddenConversationView = z.infer<typeof hiddenConversationSchema>;
export type ListHiddenConversationsQuery = z.infer<
  typeof listHiddenConversationsQuerySchema
>;
export type ListHiddenConversationsResponse = z.infer<
  typeof listHiddenConversationsResponseSchema
>;
export type ListConversationHideRequestsResponse = z.infer<
  typeof listConversationHideRequestsResponseSchema
>;
export type ConversationHidingResponse = z.infer<
  typeof conversationHidingResponseSchema
>;
export type RequestConversationHidingRequest = z.infer<
  typeof requestConversationHidingRequestSchema
>;
export type RequestConversationHidingResponse = z.infer<
  typeof requestConversationHidingResponseSchema
>;
