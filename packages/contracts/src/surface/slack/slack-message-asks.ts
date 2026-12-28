import { z } from "zod";

import { slackScopeSegmentSchema } from "../../domain/conversation.ts";
import {
  SLACK_EMOJI_ASK_VALUES,
  type SlackEmojiAsk,
} from "../../domain/slack-emoji.ts";
import {
  slackBlockActionsPayloadSchema,
  slackQuestionViewMetadataSchema,
} from "./slack-interactions.ts";

// What a person asks of an agent on someone's message, by an emoji or from
// the message's ⋯ menu. Beside slack-interactions.ts and not in it: the
// browser's bundle of the API's answers reaches that file, and needs none of
// this.

const slackId = slackBlockActionsPayloadSchema.shape.api_app_id;
const slackTs = slackQuestionViewMetadataSchema.shape.m;

/** The `callback_id` of each ask's item in a message's ⋯ menu. */
export const SLACK_ASK_MENU_CALLBACKS: Readonly<Record<SlackEmojiAsk, string>> =
  { take: "message.take", look: "message.look", tidy: "message.tidy" };

/**
 * The agent picked for an emoji's ask: the agent, the message's ts, what is
 * asked and when the emoji was put on. In a direct message, which is not where
 * the message is, `c` and `h` name its channel and thread too.
 */
export const slackEmojiPickValueSchema = z
  .object({
    a: z.uuid(),
    p: slackTs,
    e: z.enum(SLACK_EMOJI_ASK_VALUES),
    t: slackTs,
    c: slackScopeSegmentSchema.optional(),
    h: slackTs.optional(),
  })
  .strict();
export type SlackEmojiPickValue = z.infer<typeof slackEmojiPickValueSchema>;

/**
 * An item of a message's ⋯ menu, chosen. The message's own text is here too,
 * and is not read off it: only where the message is.
 */
export const slackMessageActionPayloadSchema = z.looseObject({
  type: z.literal("message_action"),
  callback_id: z.string().min(1).max(255),
  /** Not in every example Slack gives; the signature names the app anyway. */
  api_app_id: slackId.optional(),
  /** Names this one choice. */
  trigger_id: z.string().min(1).max(256),
  team: z.looseObject({ id: slackId }),
  user: z.looseObject({ id: slackId }),
  channel: z.looseObject({ id: slackId }),
  message: z.looseObject({ ts: slackTs }),
  response_url: z.string().max(512).optional(),
});
export type SlackMessageActionPayload = z.infer<
  typeof slackMessageActionPayloadSchema
>;
