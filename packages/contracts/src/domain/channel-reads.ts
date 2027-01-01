import { z } from "zod";
import {
  CHANNEL_ID_WITHHELD,
  channelNameWithheldSchema,
} from "../agents/surfaces.ts";
import { timestampSchema } from "../shared/index.ts";
import { settingSchema } from "../shared/setting-schema.ts";
import { CHECKED_VALUES as VALUES } from "../shared/setting-value-checked.ts";

// What a conversation turn read of its chat's other channels: which channel,
// how, from when to when and how many posts, or why it was not read. Never
// what a post said, who wrote it or where it is.

/** `history`: a channel's posts of a period. `search`: posts a search found. */
export const CHANNEL_READ_METHOD_VALUES = ["history", "search"] as const;
export type ChannelReadMethod = (typeof CHANNEL_READ_METHOD_VALUES)[number];

/**
 * Why what a turn read was not used after all. The turn did read it: whatever
 * asks whether one read a channel counts every one of these.
 */
export const CHANNEL_READ_WITHHELD_VALUES = [
  // No longer the answer's readers' to see as it was to go out.
  "withheld",
  // A search found it too long before its answer could go out.
  "answer_late",
] as const;

/**
 * Why a channel was not read, or what was read of it went no further.
 * `not_found` and `private_elsewhere` say nothing of whether the channel
 * exists, and are kept with no channel.
 */
export const CHANNEL_READ_REFUSAL_VALUES = [
  // No channel the person can see: none, or one they are not in.
  "not_found",
  // Asked in a channel of anything but a public one: never read there.
  "private_elsewhere",
  // A public channel the agent is not in.
  "not_in_channel",
  // A guest or another organization reads the place the answer goes to, or
  // whether one does could not be told.
  "outsiders_here",
  // The agent is turned off in the channel, or does not listen to it.
  "channel_off",
  "external_shared",
  "sharing_unconfirmed",
  "unavailable",
  // No search is open to the turn: it is off, the app may not search yet, or
  // a guest asked.
  "search_off",
  // Slack lets an app search only on a person's fresh call, and this turn
  // has none, or no longer.
  "search_call_again",
  "search_rate_limited",
  ...CHANNEL_READ_WITHHELD_VALUES,
] as const;
export type ChannelReadRefusal = (typeof CHANNEL_READ_REFUSAL_VALUES)[number];

/** How far back a channel is read at first, until an owner sets another. */
export const CHANNEL_HISTORY_DEFAULT_DAYS = 7;
export const CHANNEL_HISTORY_MAX_DAYS = VALUES.channel_history_days.max;
/** How many posts one read of a channel takes, until an owner sets another. */
export const CHANNEL_HISTORY_DEFAULT_POSTS = 50;
export const channelHistoryDaysSchema = settingSchema("channel_history_days");
export const channelHistoryPostsSchema = settingSchema("channel_history_posts");

/**
 * The tools that read the chat's other channels, served by the control host.
 * A turn is given them by name, so a runtime offers only those it knows.
 */
export const CHANNEL_READ_TOOL_VALUES = [
  "read_channel",
  "search_channels",
] as const;
export type ChannelReadTool = (typeof CHANNEL_READ_TOOL_VALUES)[number];

const channelReadFromSchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    is_private: channelNameWithheldSchema,
  })
  .strict();
/**
 * The other channels an answer was made from, for the line under it: those
 * whose posts were read, each with how many days back, and those a search
 * found posts in, with when the first of those was found. Made of what the
 * turn's reads were kept as, never of what the answer says of itself.
 */
export const answerChannelsReadSchema = z
  .object({
    history: z.array(
      channelReadFromSchema.extend({ days: z.number().int().positive() }),
    ),
    search: z.array(channelReadFromSchema),
    /** Absent when `search` is empty. */
    found_at: timestampSchema.optional(),
    /**
     * The search was an earlier turn's of the same conversation, not of the
     * turn what this is of was made in.
     */
    in_conversation: z.literal(true).optional(),
  })
  .strict();
export type AnswerChannelsRead = z.infer<typeof answerChannelsReadSchema>;

const toldChannel = {
  id: z.string().nullable().meta({ description: CHANNEL_ID_WITHHELD }),
};
/** The same as one caller is told of them. */
export const toldChannelsReadSchema = answerChannelsReadSchema.extend({
  history: z.array(
    answerChannelsReadSchema.shape.history.element.extend(toldChannel),
  ),
  search: z.array(channelReadFromSchema.extend(toldChannel)),
});
/** The line names this many channels of each kind, and counts the rest. */
export const ANSWER_CHANNELS_NAMED = 3;

/** A turn's channel reads as its detail shows them. */
export const conversationTurnChannelReadsSchema = z
  .object({
    items: z.array(
      z
        .object({
          /** Null when the read was refused without saying of which channel. */
          channel: channelReadFromSchema.nullable(),
          // history, search, or one a later release added.
          method: z.string(),
          /** The period read; null for a search and for one not read. */
          since: timestampSchema.nullable(),
          until: timestampSchema.nullable(),
          posts: z.number().int().nonnegative(),
          /** Why it was not read or not used; null for one that was. */
          refused: z.string().nullable(),
          read_at: timestampSchema,
        })
        .strict(),
    ),
    /** Reads of channels this reader may not see: counted, not told. */
    hidden: z.number().int().nonnegative(),
  })
  .strict();
export type ConversationTurnChannelReads = z.infer<
  typeof conversationTurnChannelReadsSchema
>;
