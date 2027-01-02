import { z } from "zod";
import { sessionStatusSchema } from "../api/session.ts";
import {
  CONVERSATION_DELETE_REASON_VALUES,
  CONVERSATION_DELETION_VALUES,
  HIDDEN_CONVERSATION_STATE_VALUES,
} from "../domain/hidden-conversations.ts";
import { HIDDEN_SESSION_RELATION_VALUES } from "../domain/hidden-sessions.ts";
import { SESSION_STATE_VALUES } from "../domain/session-state.ts";
import {
  agentIdSchema,
  opaqueCursorSchema,
  PAGE_LIMIT_MAX,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";

// Hiding and deleting a conversation, and the list of the hidden ones. Ids,
// times and chosen reasons; a title only for who may see it.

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
        /**
         * Something written in it stands in Slack, in a thread or not; absent
         * from an older server.
         */
        in_slack: z.boolean().optional(),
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
          /** As the session's own `state`; absent from an older server. */
          state: z.enum(SESSION_STATE_VALUES).optional(),
          agent_id: agentIdSchema.nullable(),
          requested_by_user_id: userIdSchema.nullable(),
          /** Approvals and questions it waits on. */
          waiting_count: countSchema,
        })
        .strict(),
    ),
    /** Lines of the channel's summary came from it. */
    in_channel_summary: z.boolean(),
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
    /**
     * It is what was written in the talk itself, and the talk has threads,
     * which stay; absent from an older server.
     */
    threads_stay: z.boolean().optional(),
  })
  .strict();

/** Why the caller may not hide or delete a conversation. */
export const HIDING_REFUSAL_VALUES = [
  "role",
  "primary_owner_only",
  /** Only who sees it hides it. */
  "conversation_unseen",
  /** An owner is in its private channel, who deletes it. */
  "owner_in_channel",
  /** The session is shared with chosen people, an owner among them, who deletes it. */
  "owner_in_share",
  /** Slack did not say who is in its private channel. */
  "channel_unknown",
] as const;
export type HidingRefusalReason = (typeof HIDING_REFUSAL_VALUES)[number];

export const previewConversationHidingResponseSchema = z.discriminatedUnion(
  "state",
  [
    z
      .object({
        state: z.literal("shown"),
        /** Each null where the caller may. */
        hide_refusal: z.enum(HIDING_REFUSAL_VALUES).nullable().optional(),
        delete_refusal: z.enum(HIDING_REFUSAL_VALUES).nullable().optional(),
        /** Either takes a `justification`: the person it was with has left. */
        justification_required: z.boolean().optional(),
        /**
         * It is hidden already, with a conversation it went on from, and may
         * still be deleted alone; absent from an older server.
         */
        already_hidden: z.boolean().optional(),
        /** Null for one the caller may not see. */
        conversation: hidingConversationSchema.nullable(),
      })
      .strict(),
    z.object({ state: z.literal("hidden"), hidden_id: z.uuid() }).strict(),
  ],
);

export const hiddenConversationSchema = z
  .object({
    id: z.uuid(),
    state: z.enum(HIDDEN_CONVERSATION_STATE_VALUES),
    hidden_at: timestampSchema,
    /**
     * Null for one hidden again after a restore from a backup, and for one the
     * caller may not see.
     */
    hidden_by_user_id: userIdSchema.nullable(),
    delete_reason: z.enum(CONVERSATION_DELETE_REASON_VALUES).nullable(),
    /** The owner who booked its deletion; absent from an older server. */
    delete_by_user_id: userIdSchema.nullable().optional(),
    delete_after: timestampSchema.nullable(),
    deleted_at: timestampSchema.nullable(),
    /**
     * When an earlier release let its booked deletion go after a restore from a
     * backup; null once it is booked again.
     */
    deletion_released_at: timestampSchema.nullable(),
    /** The id it goes by: of its session, or of its topic with none. */
    name_id: z.uuid(),
    restorable: z.boolean(),
    /** The caller may delete it; absent from an older server. */
    deletable: z.boolean().optional(),
    /** Either of the two takes a `justification`. */
    justification_required: z.boolean().optional(),
    /**
     * Its deletion is booked, and the caller may call it off; absent from an
     * older server.
     */
    deletion_cancellable: z.boolean().optional(),
    /**
     * Calling that deletion off shows it again as before it was booked, and
     * does not leave it hidden; absent from an older server.
     */
    returns_when_cancelled: z.boolean().optional(),
    /**
     * One session alone, whose record and files are to be deleted as nobody
     * used it for long; what was said stays. Absent from an older server.
     */
    unused: z.boolean().optional(),
    /** Null for one the caller may not see. */
    conversation: hidingConversationSchema.nullable(),
  })
  .strict();

export const listHiddenConversationsResponseSchema = z
  .object({
    items: z.array(hiddenConversationSchema).max(PAGE_LIMIT_MAX),
    next_cursor: opaqueCursorSchema.nullable(),
  })
  .strict();

export const conversationHidingResponseSchema = z
  .object({
    /** What the caller may do to it from its menu; both false once hidden. */
    may_hide: z.boolean(),
    may_delete: z.boolean(),
    hidden: z
      .object({
        /** Null where it is not in the caller's list of hidden ones. */
        id: z.uuid().nullable(),
        hidden_at: timestampSchema,
        /** Who brings it back; `person`: whose conversation it is. */
        restored_by: z.enum(["you", "person", "owner", "primary_owner"]),
        /** When its content is deleted, while that can be called off. */
        delete_after: timestampSchema.nullable(),
        /** As in the list of hidden ones; absent from an older server. */
        returns_when_cancelled: z.boolean().optional(),
        /** As in the list of hidden ones; absent from an older server. */
        unused: z.boolean().optional(),
        /** Its content is being deleted, or is; nothing brings it back. */
        deletion: z.enum(CONVERSATION_DELETION_VALUES).nullable(),
        /** Its messages in Slack are still there. */
        in_slack: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type HidingConversationView = z.infer<typeof hidingConversationSchema>;
export type PreviewConversationHidingResponse = z.infer<
  typeof previewConversationHidingResponseSchema
>;
export type HiddenConversationView = z.infer<typeof hiddenConversationSchema>;
export type ListHiddenConversationsResponse = z.infer<
  typeof listHiddenConversationsResponseSchema
>;
export type ConversationHidingResponse = z.infer<
  typeof conversationHidingResponseSchema
>;
