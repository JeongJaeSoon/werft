/** What Slack answers to the calls of `createSlackBotApi`, as far as it is read. */
import { type SlackUser, slackPermalinkSchema } from "@werft-ai/contracts";
import { z } from "zod";
import type { SlackWorkspaceBot } from "./slack-config-api.ts";

export const slackId = z.string().regex(/^[A-Z0-9]{1,64}$/);

export const userImageAnswer = z.object({
  user: z.object({
    profile: z.object({ image_48: z.url().optional() }).optional(),
  }),
});

export const userTimeZoneAnswer = z.object({
  user: z.object({ tz: z.string().min(1).max(128).nullish() }),
});

export const userInfoAnswer = z.object({
  user: z.object({
    id: slackId,
    team_id: slackId,
    is_restricted: z.boolean().optional(),
    is_ultra_restricted: z.boolean().optional(),
    is_stranger: z.boolean().optional(),
    is_external: z.boolean().optional(),
    is_bot: z.boolean().optional(),
    deleted: z.boolean().optional(),
  }),
});

/** The kind flags of a Slack user object, as Slack sent them. */
export const userOf = (
  user: z.infer<typeof userInfoAnswer>["user"],
): SlackUser => ({
  id: user.id,
  team_id: user.team_id,
  ...(user.is_restricted === undefined
    ? {}
    : { is_restricted: user.is_restricted }),
  ...(user.is_ultra_restricted === undefined
    ? {}
    : { is_ultra_restricted: user.is_ultra_restricted }),
  ...(user.is_stranger === undefined ? {} : { is_stranger: user.is_stranger }),
  ...(user.is_external === undefined ? {} : { is_external: user.is_external }),
  ...(user.is_bot === undefined ? {} : { is_bot: user.is_bot }),
  ...(user.deleted === undefined ? {} : { deleted: user.deleted }),
});

export const listPeopleAnswer = z.object({
  members: z.array(userInfoAnswer.shape.user),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

export const slackMember = z.object({
  id: slackId,
  team_id: slackId,
  name: z.string().min(1).max(255),
  real_name: z.string().max(255).optional(),
  profile: z
    .object({ display_name: z.string().max(255).optional() })
    .optional(),
  is_bot: z.boolean().default(false),
  deleted: z.boolean().default(false),
});

export const botOf = (
  member: z.infer<typeof slackMember>,
): SlackWorkspaceBot => ({
  id: member.id,
  teamId: member.team_id,
  name: member.profile?.display_name || member.real_name || member.name,
  deleted: member.deleted,
});

export const listUsersAnswer = z.object({
  members: z.array(slackMember),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

export const conversationInfoAnswer = z.object({
  channel: z.object({
    is_im: z.boolean().optional(),
    is_mpim: z.boolean().optional(),
    is_private: z.boolean().optional(),
    is_member: z.boolean().optional(),
    is_archived: z.boolean().optional(),
    is_ext_shared: z.boolean().optional(),
    is_pending_ext_shared: z.boolean().optional(),
    connected_team_ids: z.array(z.string()).optional().catch(undefined),
    pending_connected_team_ids: z.array(z.string()).optional().catch(undefined),
  }),
});

export const channelNamedAnswer = z.object({
  channel: z.object({
    name: z.string().min(1).max(255),
    is_private: z.boolean().default(true),
    is_mpim: z.boolean().optional(),
    is_archived: z.boolean().optional(),
  }),
});

export const namedConversationAnswer = z.object({
  channel: channelNamedAnswer.shape.channel.extend({ id: slackId }),
});

export const permalinkAnswer = z.object({ permalink: slackPermalinkSchema });

export const listChannelsAnswer = z.object({
  channels: z.array(
    z.object({
      id: slackId,
      name: z.string().min(1).max(255),
      // A missing flag is private: it decides which names reach people who
      // may not see a private channel.
      is_private: z.boolean().default(true),
      is_member: z.boolean().default(false),
      is_archived: z.boolean().default(false),
      is_ext_shared: z.boolean().default(false),
      is_pending_ext_shared: z.boolean().default(false),
    }),
  ),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

export const channelMembersAnswer = z.object({
  members: z.array(slackId).max(1000),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});

export const channelHistoryAnswer = z.object({
  messages: z
    .array(
      z.object({
        ts: z.string().regex(/^[0-9]{1,20}\.[0-9]{1,20}$/),
        thread_ts: z
          .string()
          .regex(/^[0-9]{1,20}\.[0-9]{1,20}$/)
          .optional(),
        user: slackId.optional(),
        bot_id: z.string().max(64).optional(),
        subtype: z.string().max(64).optional(),
        text: z.string().optional(),
      }),
    )
    .max(1000),
  has_more: z.boolean().default(false),
});

export const searchAnswer = z.object({
  results: z.object({
    messages: z
      .array(
        z.object({
          team_id: slackId,
          channel_id: slackId,
          channel_name: z.string().min(1).max(255).optional(),
          message_ts: z.string().regex(/^[0-9]{1,20}\.[0-9]{1,20}$/),
          author_user_id: slackId.optional(),
          is_author_bot: z.boolean().optional(),
          content: z.string().optional(),
          permalink: z.string().max(2048).optional(),
        }),
      )
      .max(1000)
      .default([]),
  }),
});

export const channelAboutAnswer = z.object({
  channel: z.object({
    name: z.string().min(1).max(255),
    topic: z.object({ value: z.string() }).optional(),
    purpose: z.object({ value: z.string() }).optional(),
  }),
});

export const openedDmAnswer = z.object({
  channel: z.object({ id: z.string().regex(/^D[A-Z0-9]{2,40}$/) }),
});

export const threadRepliesAnswer = z.object({
  messages: z
    .array(
      z.object({
        ts: z.string().regex(/^[0-9]{1,20}\.[0-9]{1,20}$/),
        thread_ts: z.string().optional(),
        user: slackId.optional(),
        bot_id: z.string().max(64).optional(),
        subtype: z.string().max(64).optional(),
        text: z.string().default(""),
        files: z.unknown().optional(),
        x_files: z.unknown().optional(),
      }),
    )
    .max(1000),
  response_metadata: z
    .object({ next_cursor: z.string().max(4096).optional() })
    .optional(),
});
