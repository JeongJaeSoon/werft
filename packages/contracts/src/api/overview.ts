import { z } from "zod";
import { slackStartChannelSchema } from "../agents/surfaces.ts";
import { conversationTurnRequesterSchema } from "../shared/conversation-turn-requester.ts";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  userIdSchema,
} from "../shared/ids.ts";
import { namedPeopleSchema, timestampSchema } from "../shared/index.ts";
import { conversationTurnIdSchema } from "../worker-protocol/conversation-turn.ts";
import { routineSchema } from "./routines.ts";
import { LONG_WAIT_MINUTES } from "./session-requests.ts";
import { windowEdgeSchema } from "./timeline.ts";

/** How many agents the overview shows, the last to work first. */
export const OVERVIEW_AGENTS = 5;

const countSchema = z.int().min(0);
const agentRefSchema = z
  .object({ id: agentIdSchema, name: z.string() })
  .strict();

const dayFiguresSchema = z.object({
  finished: countSchema.meta({
    description:
      "Sessions `GET /v1/sessions` lists with the same `finished_since`.",
  }),
  failed: countSchema.meta({
    description:
      "Sessions `GET /v1/sessions` lists with the same `failed_since`.",
  }),
  replies: countSchema.meta({
    description:
      "Messages answered in the conversation itself, with no session: what `GET /v1/conversation-replies` lists for the same time.",
  }),
  running: countSchema,
});

export const overviewQuerySchema = z
  .object({
    since: windowEdgeSchema.meta({
      description: "When the reader's day began, by their own clock.",
    }),
  })
  .strict();

/**
 * A workspace admin's figures are of every agent; anyone else's of the agents
 * they administer. Either way only of the sessions and conversations they may
 * see. No cost and no execution slot is told here.
 */
export const overviewResponseSchema = z
  .object({
    day: dayFiguresSchema
      .extend({
        finished_without_asking: countSchema.meta({
          description:
            "Of `finished`, the sessions that asked nobody for a permission or an answer since `since`.",
        }),
        queued: countSchema,
      })
      .strict(),
    agents: z
      .array(
        dayFiguresSchema
          .extend({
            agent: agentRefSchema,
            last_active_at: timestampSchema,
          })
          .strict(),
      )
      .max(OVERVIEW_AGENTS)
      .meta({
        description: `Up to ${OVERVIEW_AGENTS} agents, the last to work first. One that never worked where the reader may see is left out.`,
      }),
    long_waits: z
      .object({
        sessions: countSchema,
        oldest_at: timestampSchema.nullable(),
        people: z.array(
          z
            .object({
              user_id: userIdSchema,
              display_name: z.string().nullable(),
              sessions: countSchema,
            })
            .strict(),
        ),
      })
      .strict()
      .meta({
        description: `Sessions whose request has waited over ${LONG_WAIT_MINUTES} minutes, as \`long_wait\` of \`GET /v1/sessions\` lists them, and whom they wait for: who asked for the work or, when that is no live member, the agent's admins.`,
      }),
    stopped_routines: z
      .array(
        z
          .object({
            id: routineSchema.shape.id,
            name: routineSchema.shape.name,
            agent: agentRefSchema,
            paused_reason: routineSchema.shape.paused_reason,
          })
          .strict(),
      )
      .meta({
        description: "Routines that stopped without a person pausing them.",
      }),
  })
  .strict();

export const listConversationRepliesQuerySchema = paginationQuerySchema
  .extend({ since: windowEdgeSchema, agent_id: agentIdSchema.optional() })
  .strict();

/** A message answered in the conversation. Never what was said. */
export const conversationReplySchema = z
  .object({
    id: conversationTurnIdSchema,
    at: timestampSchema,
    agent: agentRefSchema,
    place: z.enum(["channel", "dm"]),
    slack_channel: slackStartChannelSchema.nullable(),
    requester: conversationTurnRequesterSchema,
  })
  .strict();

export const listConversationRepliesResponseSchema = pageSchema(
  conversationReplySchema,
)
  .extend({ people: namedPeopleSchema })
  .strict();

export type OverviewQuery = z.infer<typeof overviewQuerySchema>;
export type OverviewResponse = z.infer<typeof overviewResponseSchema>;
export type ListConversationRepliesQuery = z.infer<
  typeof listConversationRepliesQuerySchema
>;
export type ConversationReply = z.infer<typeof conversationReplySchema>;
export type ListConversationRepliesResponse = z.infer<
  typeof listConversationRepliesResponseSchema
>;
