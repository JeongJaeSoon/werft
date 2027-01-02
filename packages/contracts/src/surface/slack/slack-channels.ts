import { z } from "zod";

import { slackIdSchema } from "../../access-control/agent-identities.ts";
import { SLACK_MEMBER_CACHE_TTL_MS } from "../../domain/slack-member-cache.ts";
import { opaqueCursorSchema } from "../../shared/index.ts";

export const lookupSlackChannelsQuerySchema = z
  .object({
    ids: z
      .string()
      .min(1)
      .max(3249)
      .transform((value) => value.split(","))
      .pipe(z.array(slackIdSchema).min(1).max(50)),
  })
  .strict();

export const lookupSlackChannelsResponseSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: slackIdSchema,
            name: z.string().min(1).max(255),
            state: z.enum(["known", "unknown"]),
            archived: z.boolean().optional().meta({
              description:
                "True for a channel Slack says is archived, so nothing can be posted there. Left out otherwise, and for a channel whose name is not told unless the agent is connected to it and the caller may change the agent's channels, or it is the agent's home channel.",
            }),
            deleted: z.boolean().optional().meta({
              description:
                "True for a connected public channel Slack no longer finds: it was deleted, and its binding is `gone` from now on. Left out otherwise, and whenever Slack could not be asked.",
            }),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();

export type LookupSlackChannelsQuery = z.infer<
  typeof lookupSlackChannelsQuerySchema
>;
export type LookupSlackChannelsResponse = z.infer<
  typeof lookupSlackChannelsResponseSchema
>;

// Searching the channels an agent's Slack bot can see, for the console's
// channel picker. The server reads Slack's whole list into a short
// cache and pages through it with a cursor of its own.

export const SLACK_CHANNEL_SEARCH_LIMIT_DEFAULT = 20;
export const SLACK_CHANNEL_SEARCH_LIMIT_MAX = 50;
export const SLACK_CHANNEL_QUERY_MAX_LENGTH = 80;

export const searchSlackChannelsQuerySchema = z
  .object({
    q: z.string().max(SLACK_CHANNEL_QUERY_MAX_LENGTH).default("").meta({
      description:
        "A prefix of the channel name, any case; a leading `#` is ignored. Empty matches every channel.",
    }),
    cursor: opaqueCursorSchema.max(512).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(SLACK_CHANNEL_SEARCH_LIMIT_MAX)
      .default(SLACK_CHANNEL_SEARCH_LIMIT_DEFAULT),
  })
  .strict();

export const slackChannelSchema = z
  .object({
    id: z.string().min(1).max(64),
    name: z.string().min(1).max(255),
    is_private: z.boolean(),
    /** Whether the agent's bot is in the channel. Always true for a private one. */
    is_member: z.boolean(),
    /**
     * True where Slack lists the channel as shared with another organization,
     * or an invitation to one as pending; left out otherwise.
     */
    external_shared: z.boolean().optional(),
  })
  .strict();

export const searchSlackChannelsResponseSchema = z
  .object({
    items: z.array(slackChannelSchema).max(SLACK_CHANNEL_SEARCH_LIMIT_MAX),
    next_cursor: opaqueCursorSchema.nullable(),
    /** The bot sees more channels than the server keeps; some are missing. */
    truncated: z.boolean(),
    /** Slack is rate limiting: this is the last list read, older than usual. */
    stale: z.boolean(),
  })
  .strict();

// Shown as the API's error message, so the web screen says the same.
export const SLACK_CHANNEL_SEARCH_MESSAGES = {
  cursorExpired:
    "채널 목록이 새로 바뀌어 이 다음 페이지는 더 쓸 수 없어요. 처음부터 다시 검색하세요",
  rateLimited: "Slack이 잠시 요청을 막고 있어요. 조금 뒤에 다시 검색하세요",
} as const;

export type SearchSlackChannelsQuery = z.infer<
  typeof searchSlackChannelsQuerySchema
>;
export type SlackChannel = z.infer<typeof slackChannelSchema>;
export type SearchSlackChannelsResponse = z.infer<
  typeof searchSlackChannelsResponseSchema
>;

/**
 * How long Slack's word on whether another organization shares a channel
 * holds. A channel can be shared, or an invitation sent or taken back, with no
 * event to say so: an older word is asked again before it is judged on, as a
 * share is kept no longer than a member list.
 */
export const SLACK_CHANNEL_INTERNAL_FRESH_MS = SLACK_MEMBER_CACHE_TTL_MS;

/**
 * How long a whole read of an install's people (`users.list`) tells who is a
 * guest or of another organization. `user_change` and `team_join` keep it
 * right between reads, but Slack gives up on an event after three tries in
 * about five minutes; this bounds how long a lost one goes unnoticed. A read
 * that takes longer than this is dropped.
 */
export const SLACK_PEOPLE_KINDS_MAX_AGE_MS = 60 * 60_000;
