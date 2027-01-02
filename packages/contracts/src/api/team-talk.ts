import { z } from "zod";
import {
  conversationInputIdSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import { sessionIdSchema, timestampSchema } from "../shared/ids.ts";
import { photoUrlSchema } from "../shared/named-person.ts";
import {
  DM_NOT_STARTED_REASON_VALUES,
  dmMessageSchema,
} from "./direct-messages.ts";
import {
  DM_THREAD_GROUP_VALUES,
  dmTalkAnswerSchema,
  dmTalkRequestSchema,
  dmThreadSchema,
} from "./dm-talk.ts";
import { routineRunSchema } from "./routines.ts";

// The one talk an agent has with the team that manages it: whoever is inside
// the agent reads and writes in it. Each piece of work asked for there is a
// thread, a session of its own.

const teamTalkItemSchema = z.discriminatedUnion("kind", [
  dmMessageSchema
    .omit({ source: true, slack: true, mirror: true })
    .extend({
      kind: z.literal("message"),
      id: conversationInputIdSchema,
      author: z
        .object({
          id: z.uuid(),
          name: z.string().nullable(),
          photo_url: photoUrlSchema,
        })
        .strict()
        .meta({ description: "Who wrote it, by the name they go by now." }),
      threads: z
        .array(
          z
            .object({
              topic_id: conversationTopicIdSchema,
              session_id: sessionIdSchema,
            })
            .strict(),
        )
        .meta({
          description:
            "The threads it went to, of those the caller sees, the first first. None for one answered in the talk itself.",
        }),
    })
    .strict(),
  dmTalkAnswerSchema.omit({ slack_late: true }).strict(),
  dmTalkRequestSchema,
  z
    .object({
      kind: z.literal("routine_run"),
      id: z.uuid(),
      topic_id: conversationTopicIdSchema.nullable(),
      session_id: sessionIdSchema.nullable(),
      sent_at: timestampSchema,
      routine_id: z.uuid(),
      name: z.string().nullable().meta({
        description: "The routine's name now; null once it is deleted.",
      }),
      state: routineRunSchema.shape.state,
      reason: routineRunSchema.shape.reason,
      stopped: z.boolean().meta({
        description:
          "The routine stopped with this run, having missed too many in a row, and was not turned on again since.",
      }),
    })
    .strict()
    .meta({
      description:
        "A run of a routine whose results go to this talk. `topic_id` and `session_id` are the thread it opened; null for a run that did not start: one that failed before it, one the budget did not take, and one that stopped its routine. Its answers stand in the talk once it ends.",
    }),
]);

export const readTeamTalkResponseSchema = z
  .object({
    team: z.object({ id: z.uuid(), name: z.string() }).strict(),
    topic_id: conversationTopicIdSchema.nullable().meta({
      description:
        "The topic of what is written in the talk itself, its threads apart: what an owner hides the talk by. Null until something is written there, and again once it was hidden.",
    }),
    items: z.array(teamTalkItemSchema).meta({
      description:
        "What stands in the talk itself, oldest first; `next_cursor` reads the ones before.",
    }),
    next_cursor: z.string().min(1).nullable(),
    open: z.boolean().meta({
      description: "The agent is still to answer a message of the talk.",
    }),
    rollout_on: z.boolean().meta({
      description:
        "The agent's conversation rollout is on: a new message is answered.",
    }),
  })
  .strict();

export const postTeamTalkMessageResponseSchema = z
  .object({
    id: conversationInputIdSchema,
    not_started: z
      .object({ reason: z.enum(DM_NOT_STARTED_REASON_VALUES) })
      .strict()
      .nullable()
      .meta({
        description:
          "Why the agent does not answer it yet, though it is kept; null when it will.",
      }),
  })
  .strict();

const teamThreadSchema = z
  .object({
    session: dmThreadSchema.shape.session.unwrap(),
    group: z.enum(DM_THREAD_GROUP_VALUES),
    started_at: timestampSchema,
    last_activity_at: timestampSchema,
    place: z
      .discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("talk"),
            topic_id: conversationTopicIdSchema,
          })
          .strict(),
        z
          .object({
            kind: z.literal("channel"),
            id: z.string().min(1),
            name: z.string().nullable(),
          })
          .strict(),
      ])
      .meta({
        description:
          "Where it was asked for: the talk, or a Slack channel, whose `name` is null while it is not known.",
      }),
  })
  .strict();

export const listTeamThreadsResponseSchema = z
  .object({
    items: z.array(teamThreadSchema).meta({
      description:
        "Those waiting for the caller's answer first, then those worked on or waiting for someone else, then the rest, each the latest first. Only threads the caller sees.",
    }),
    next_cursor: z.string().min(1).nullable(),
    counts: z
      .object({
        waiting: z.number().int().nonnegative(),
        working: z.number().int().nonnegative(),
        resting: z.number().int().nonnegative(),
      })
      .strict()
      .meta({
        description:
          "How many the caller sees in each group, on every page and whatever `group` is. `resting` is counted up to 1,001, which says there are more than 1,000.",
      }),
  })
  .strict();

export type TeamTalkItem = z.infer<typeof teamTalkItemSchema>;
export type ReadTeamTalkResponse = z.infer<typeof readTeamTalkResponseSchema>;
export type PostTeamTalkMessageResponse = z.infer<
  typeof postTeamTalkMessageResponseSchema
>;
export type TeamThread = z.infer<typeof teamThreadSchema>;
export type ListTeamThreadsResponse = z.infer<
  typeof listTeamThreadsResponseSchema
>;
