import { z } from "zod";
import {
  conversationIdSchema,
  conversationTopicIdSchema,
  THREAD_NOT_CARRIED_VALUES,
} from "../domain/conversation.ts";
import {
  FILE_IDS_DESCRIPTION,
  MESSAGE_BLANK,
  messageFileIdsSchema,
  messageWithFilesInputSchema,
  saysSomething,
} from "../domain/message-files-input.ts";
import {
  agentIdSchema,
  receiptIdSchema,
  sessionIdSchema,
  turnIdSchema,
} from "../shared/index.ts";

// A session as a thread of the conversation it was asked for in: which
// conversation that is, and going on from it once its work ended.

/** Why no thread goes on from a session, whatever its agent is at. */
export const THREAD_REFUSAL_VALUES = [
  "no_conversation",
  "slack_thread",
  "handed_work",
  "preview",
] as const;
export type ThreadRefusal = (typeof THREAD_REFUSAL_VALUES)[number];

const notCarriedSchema = z.enum(THREAD_NOT_CARRIED_VALUES).nullable();

export const continueSessionRequestSchema = z
  .strictObject({
    message: messageWithFilesInputSchema,
    file_ids: messageFileIdsSchema
      .optional()
      .meta({ description: FILE_IDS_DESCRIPTION }),
  })
  .refine(saysSomething, MESSAGE_BLANK);
export type ContinueSessionRequest = z.infer<
  typeof continueSessionRequestSchema
>;

export const continueSessionResponseSchema = z
  .object({
    session_id: sessionIdSchema.meta({
      description:
        "The session that took the message: the one asked for while it takes messages, else the one that goes on from it.",
    }),
    turn_id: turnIdSchema,
    receipt_id: receiptIdSchema,
    created: z.boolean().meta({
      description: "Whether `session_id` was started by this message.",
    }),
    not_carried: notCarriedSchema.meta({
      description:
        "Of a session this message started, why it did not take along what was said before: `audience`, as people who could not read that would see it here, or `nothing_said`. Null when it did, and when none was started.",
    }),
  })
  .strict();
export type ContinueSessionResponse = z.infer<
  typeof continueSessionResponseSchema
>;

const namedSchema = z.object({ id: z.string().min(1), name: z.string() });

export const sessionConversationSchema = z
  .object({
    id: conversationIdSchema,
    kind: z.enum(["team", "dm", "channel"]),
    agent_id: agentIdSchema.nullable().meta({
      description: "Null when the agent is not told to the caller.",
    }),
    /** The thread the session is the work of; null while it is not known. */
    topic_id: conversationTopicIdSchema.nullable(),
    team: namedSchema.strict().nullable().meta({
      description: "The team whose talk it is. Null for any other kind.",
    }),
    channel: namedSchema
      .extend({ name: z.string().nullable() })
      .strict()
      .nullable()
      .meta({
        description:
          "The Slack channel, by its id there; `name` is null while it is not known. Null for any other kind.",
      }),
  })
  .strict();

export const readSessionConversationResponseSchema = z
  .object({
    conversation: sessionConversationSchema.nullable().meta({
      description:
        "Null for a session no conversation asked for, and for one the caller may not see the conversation of: the answer does not say which.",
    }),
    continues: z
      .object({
        session_id: sessionIdSchema,
        not_carried: notCarriedSchema,
      })
      .strict()
      .nullable()
      .meta({
        description:
          "The ended session this one goes on from. Null for none, or for one the caller may not see.",
      }),
    continued_by: sessionIdSchema.nullable().meta({
      description:
        "The newest session that goes on from this one, of those the caller sees.",
    }),
    going_on: z
      .object({
        refused: z.enum(THREAD_REFUSAL_VALUES).nullable(),
        giver_session_id: sessionIdSchema.nullable().meta({
          description:
            "With `handed_work`, the session that handed it its work. Null when it was handed over in a conversation.",
        }),
        not_carried: z.enum(["audience"]).nullable().meta({
          description:
            "`audience` when a session that goes on from this one would be seen by people who cannot read it, so that what was said here would stay behind.",
        }),
      })
      .strict()
      .meta({
        description:
          "What `POST /v1/sessions/{id}/continue` would come to once this session takes no more messages. `refused` null says only that nothing here stands against it: the agent may still be paused or over its budget.",
      }),
  })
  .strict();
export type SessionConversation = z.infer<typeof sessionConversationSchema>;
export type ReadSessionConversationResponse = z.infer<
  typeof readSessionConversationResponseSchema
>;
