import { z } from "zod";
import {
  conversationInputIdSchema,
  conversationTopicIdSchema,
  MESSAGE_THREAD_PLACER_VALUES,
} from "../domain/conversation.ts";
import {
  pageSchema,
  paginationQuerySchema,
  requestIdSchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/ids.ts";
import {
  dmHiddenTopicSchema,
  dmMessageSchema,
  dmTopicItemSchema,
} from "./direct-messages.ts";
import { FILES_WITHHELD_VALUES } from "./output.ts";
import {
  sessionSummarySchema,
  TERMINAL_TURN_STATUS_VALUES,
} from "./session.ts";
import { turnSentFileSchema } from "./turn.ts";

// A person's own DM with an agent as one talk: what stands in the DM itself,
// and the threads its work is in.

/** What stands in the DM itself, in the order it was said. */
const dmTalkItemSchema = z.discriminatedUnion("kind", [
  dmMessageSchema
    .extend({
      kind: z.literal("message"),
      /** The talk, or the thread the message began. */
      topic_id: conversationTopicIdSchema,
      /** The threads it went to, the first first; none for one answered here. */
      threads: z.array(
        z
          .object({
            topic_id: conversationTopicIdSchema,
            /** Null where the message itself began the thread. */
            placed_by: z.enum(MESSAGE_THREAD_PLACER_VALUES).nullable(),
          })
          .strict(),
      ),
    })
    .strict(),
  /** What a thread's work answered a message of the talk with. */
  z
    .object({
      kind: z.literal("answer"),
      id: z.guid(),
      topic_id: conversationTopicIdSchema,
      session_id: sessionIdSchema,
      turn_id: turnIdSchema,
      sent_at: timestampSchema,
      status: z.enum(TERMINAL_TURN_STATUS_VALUES),
      /** Null when it said nothing, or Slack deleted what it answers. */
      text: z.string().nullable(),
      /** The files the agent handed over with it; absent when there are none. */
      sent_files: z.array(turnSentFileSchema).min(1).optional(),
      /** Why some of them are left out, as a turn's `files_withheld` says. */
      files_withheld: z.enum(FILES_WITHHELD_VALUES).optional(),
      /** Not posted to Slack, as a day had passed since it was given. */
      slack_late: z.literal(true).optional(),
    })
    .strict(),
  /** A run of the person's own routine with the assistant began this thread. */
  z
    .object({
      kind: z.literal("routine"),
      id: z.guid(),
      topic_id: conversationTopicIdSchema,
      session_id: sessionIdSchema,
      sent_at: timestampSchema,
      /** Null once the routine is deleted. */
      name: z.string().nullable(),
    })
    .strict(),
  /** What a thread's work asked the person for, answering such a message. */
  z
    .object({
      kind: z.literal("request"),
      id: z.guid(),
      topic_id: conversationTopicIdSchema,
      session_id: sessionIdSchema,
      turn_id: turnIdSchema,
      sent_at: timestampSchema,
      request_id: requestIdSchema,
      asks: z.enum(["permission", "question"]),
      /** It still waits for an answer. */
      open: z.boolean(),
    })
    .strict(),
]);

const standingSchema = {
  /** The agent's one-to-one conversations are on: a new message may be sent. */
  dm_enabled: z.boolean(),
  /** The agent's conversation rollout is on: a new message's turn may start. */
  rollout_on: z.boolean(),
};

export const readDmTalkQuerySchema = paginationQuerySchema;
export const readDmTalkResponseSchema = z
  .object({
    /** Oldest first; `next_cursor` reads the ones before. */
    items: z.array(dmTalkItemSchema),
    next_cursor: z.string().min(1).nullable(),
    /** The talk new messages go on; null until the first one. */
    topic_id: conversationTopicIdSchema.nullable(),
    /** The DM in Slack; null while it is not known there. */
    in_slack: z.object({ url: z.url() }).strict().nullable(),
    /** The threads an owner hid, on every page, oldest first. */
    hidden_topics: z.array(dmHiddenTopicSchema),
    /** A turn of the DM waits or runs, on this page or not. */
    open: z.boolean(),
    ...standingSchema,
  })
  .strict();

/**
 * Where a thread stands among the person's: `waiting` for their answer,
 * `working`, or `resting`.
 */
export const DM_THREAD_GROUP_VALUES = [
  "waiting",
  "working",
  "resting",
] as const;
export type DmThreadGroup = (typeof DM_THREAD_GROUP_VALUES)[number];

export const dmThreadSchema = dmTopicItemSchema
  .pick({
    id: true,
    started_at: true,
    last_activity_at: true,
    first_message: true,
    open: true,
    slack_thread: true,
  })
  .extend({
    group: z.enum(DM_THREAD_GROUP_VALUES),
    /** The thread's work; null for one that has none the person may see. */
    session: sessionSummarySchema
      .pick({
        id: true,
        title: true,
        status: true,
        admission_state: true,
        pause_reason: true,
        last_turn_cut_off: true,
        closed_unfinished: true,
      })
      .required()
      .extend({ awaiting: sessionSummarySchema.shape.awaiting.unwrap() })
      .strict()
      .nullable(),
    /**
     * The turns of its work that came from messages of the talk; `moved` for
     * one the person has since taken out of the thread.
     */
    from_talk: z.array(
      z
        .object({
          turn_id: turnIdSchema,
          message_id: conversationInputIdSchema,
          moved: z.boolean(),
          /** The turn told to undo what was done for it; null for none. */
          undo_turn_id: turnIdSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const listDmThreadsQuerySchema = paginationQuerySchema.extend({
  /** This one thread alone, by its id or by the session its work is in. */
  topic_id: conversationTopicIdSchema.optional(),
  session_id: sessionIdSchema.optional(),
});
/** Those waiting first, then those worked on, each the latest first. */
export const listDmThreadsResponseSchema = pageSchema(dmThreadSchema).strict();

/**
 * Moves one of the person's own messages of the talk: from the thread it is in
 * (null: it was answered in the talk) to another one, to a new one, or back to
 * the talk.
 */
export const moveDmMessageRequestSchema = z
  .object({
    from_topic_id: conversationTopicIdSchema.nullable(),
    to: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("thread"),
          topic_id: conversationTopicIdSchema,
        })
        .strict(),
      z.object({ kind: z.literal("new_thread") }).strict(),
      z.object({ kind: z.literal("talk") }).strict(),
    ]),
  })
  .strict()
  .refine(
    ({ from_topic_id: from, to }) =>
      to.kind === "talk"
        ? from !== null
        : to.kind === "new_thread" || to.topic_id !== from,
    { message: "The message is there already", path: ["to"] },
  );

export const moveDmMessageResponseSchema = z
  .object({
    /** The thread it is in now; null for the talk. */
    topic_id: conversationTopicIdSchema.nullable(),
    /**
     * The thread it left had worked on it and takes no more messages: the
     * agent was not asked to undo that work. Absent otherwise.
     */
    undo_not_asked: z.literal(true).optional(),
  })
  .strict();

export type DmTalkItem = z.infer<typeof dmTalkItemSchema>;
export type ReadDmTalkQuery = z.infer<typeof readDmTalkQuerySchema>;
export type ReadDmTalkResponse = z.infer<typeof readDmTalkResponseSchema>;
export type DmThread = z.infer<typeof dmThreadSchema>;
export type ListDmThreadsQuery = z.infer<typeof listDmThreadsQuerySchema>;
export type ListDmThreadsResponse = z.infer<typeof listDmThreadsResponseSchema>;
export type MoveDmMessageRequest = z.infer<typeof moveDmMessageRequestSchema>;
export type MoveDmMessageResponse = z.infer<typeof moveDmMessageResponseSchema>;
