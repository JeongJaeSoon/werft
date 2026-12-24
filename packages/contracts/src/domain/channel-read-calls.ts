import { z } from "zod";
import { channelHistoryDaysSchema } from "./channel-reads.ts";
import { slackTsSchema } from "./conversation.ts";

// Apart from `channel-reads.ts`, which the console's bundle carries.

export const CHANNEL_SEARCH_QUERY_MAX = 500;

/** A call of a tool that reads another channel, with that tool's arguments. */
export const conversationChannelReadSchema = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("read_channel"),
    args: z
      .object({
        // Its name, its id, or its link as a post carries it.
        channel: z.string().trim().min(1).max(255),
        // How many days back from now, or from `before`.
        days: channelHistoryDaysSchema.optional(),
        // The `earlier_before` of the read this one goes on from.
        before: slackTsSchema.optional(),
      })
      .strict(),
  }),
  z.object({
    tool: z.literal("search_channels"),
    args: z
      .object({
        query: z.string().trim().min(1).max(CHANNEL_SEARCH_QUERY_MAX),
        // Only this channel's posts, named as read_channel's is.
        channel: z.string().trim().min(1).max(255).optional(),
      })
      .strict(),
  }),
]);
export type ConversationChannelRead = z.infer<
  typeof conversationChannelReadSchema
>;
