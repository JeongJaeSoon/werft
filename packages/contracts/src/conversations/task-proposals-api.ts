import { z } from "zod";
import {
  CHANNEL_ID_WITHHELD,
  channelNameWithheldSchema,
} from "../agents/surfaces.ts";
import { slackChannelIdSchema } from "../domain/conversation.ts";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
} from "../shared/ids.ts";
import { timestampSchema } from "../shared/index.ts";
import {
  conversationTurnItemSchema,
  readConversationTurnResponseSchema,
} from "./conversation-turns.ts";

// The open task proposals of the agents a person is inside, read across
// agents. Everything a proposal says comes from its thread or its routine's
// channel, so it is shown only to those who may view that conversation.

export const listTaskProposalsQuerySchema = paginationQuerySchema.extend({
  /** One agent's proposals alone, as its own page lists them. */
  agent_id: agentIdSchema.optional(),
  /** One look-around routine's proposals alone, as its own page lists them. */
  routine_id: z.uuid().optional(),
  /** The look-around ones that never went up in Slack, in place of the open. */
  unposted: z.enum(["true", "false"]).optional(),
});

export const skipTaskProposalParamsSchema = z.object({
  proposal_id: z.uuid(),
});

// Null when an older server withheld it.
const said = z.string().nullable();

export const openTaskProposalSchema = z
  .object({
    id: z.uuid(),
    agent_id: agentIdSchema,
    agent_name: z.string(),
    /**
     * The look-around routine whose run proposed it; null for a thread's
     * proposal, and for a reader who may not read that routine and its runs.
     * `run_id` is that run, as GET /v1/routines/{id} lists it; an older API
     * leaves it out.
     */
    routine: z
      .object({
        id: z.uuid(),
        name: z.string(),
        run_id: z.uuid().nullable().default(null),
      })
      .strict()
      .nullable()
      .default(null),
    opened_at: timestampSchema,
    expires_at: timestampSchema,
    /** The first line of `goal`. */
    title: said,
    /** The model's reading of the thread. */
    goal: said,
    done_when: said,
    /** The proposing turn's answer and its one-line reason. */
    words: said,
    reason: said,
    /** Places the proposing turn read, as its own read gives them. */
    repository_reads:
      readConversationTurnResponseSchema.shape.repository_reads.unwrap(),
    slack_thread: conversationTurnItemSchema.shape.slack_thread,
    /**
     * The Slack channels its look-around run read, over the day before it;
     * without `routine_id` none is named.
     */
    looked_at: z
      .array(
        z
          .object({
            channel_id: slackChannelIdSchema.nullable().meta({
              description: CHANNEL_ID_WITHHELD,
            }),
            name: z.string().nullable(),
            is_private: channelNameWithheldSchema,
          })
          .strict(),
      )
      .optional(),
    /**
     * With `unposted`: why it never went up in Slack, a
     * `LookAroundUnpostedReason` or one a later release added.
     */
    unposted_reason: z.string().optional(),
    /** Always false: kept for a console older than the server. */
    withheld: z.boolean(),
  })
  .strict();

export const listTaskProposalsResponseSchema = pageSchema(
  openTaskProposalSchema,
).strict();

export type OpenTaskProposalItem = z.infer<typeof openTaskProposalSchema>;
export type ListTaskProposalsQuery = z.infer<
  typeof listTaskProposalsQuerySchema
>;
export type ListTaskProposalsResponse = z.infer<
  typeof listTaskProposalsResponseSchema
>;
