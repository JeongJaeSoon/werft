import {
  SLACK_ASK_ROUTINE_VALUES,
  SLACK_EMOJI_ASK_VALUES,
  slackPermalinkSchema,
  slackScopeSegmentSchema,
  slackTsSchema,
  userLocaleSchema,
} from "@werft-ai/contracts";
import type { SurfaceInboundClaim } from "@werft-ai/platform";
import { z } from "zod";
import { heldSlackText, unescapeSlackText } from "./slack-entities.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { withoutBotMention } from "./slack-mention.ts";
import { postWithFiles, textWithFileNames } from "./slack-post-files.ts";
import { slackAnsweredSchema } from "./slack-question-answer.ts";

/** The message an emoji asked about, as the synthetic mention carries it. */
export const slackReactedSchema = z.object({
  ask: z.enum(SLACK_EMOJI_ASK_VALUES),
  ts: slackTsSchema,
  /** Whether its thread has replies, so a line said there is seen. */
  threaded: z.boolean(),
  user: z.string().min(1),
  text: z.string(),
  /** Whose answer to it its thread already holds. */
  answered_by: z.enum(["self", "other"]).optional(),
  /** That answer's address; not in one taken in by a version before. */
  answer_url: slackPermalinkSchema.optional(),
  /** The routine its thread drafted, as it stood when this was asked. */
  routine: z.enum(SLACK_ASK_ROUTINE_VALUES).optional(),
  /** Of who asked; not in one taken in by a version before. */
  locale: userLocaleSchema.optional(),
  files: z
    .array(z.object({ id: z.string(), name: z.string().nullable() }))
    .optional(),
});

const slackMessageShape = z.object({
  type: z.enum(["app_mention", "message"]),
  channel: slackScopeSegmentSchema,
  ts: slackTsSchema,
  thread_ts: slackTsSchema.optional(),
  user: z.string().min(1),
  text: z.string().default(""),
  subtype: z.string().optional(),
  files: z.unknown().optional(),
  x_files: z.unknown().optional(),
  // Only whether they are there is read.
  attachments: z.unknown().optional(),
  bot_id: z.string().optional(),
  channel_type: z.string().optional(),
  // Set by `withEditedText`: the edit `text` is of, one made before the
  // message was taken.
  text_edited_at: z.string().optional(),
  // Set by `createSlackReactionHandler`: the message an emoji asks about.
  reacted: slackReactedSchema.optional(),
  // Set by `recordQuestionAnswer`: what a reply with no mention answers.
  answered: slackAnsweredSchema.optional(),
});

/**
 * A message in the forms Slack gives it, which the session's origin reads it
 * in. A person's post with files is a plain message: it goes the way its text
 * alone would, and `text` stays the words they wrote.
 */
export const slackMessageSchema = slackMessageShape.transform((message) => ({
  ...postWithFiles(message),
  text: message.text,
}));

type SlackWords = Pick<z.infer<typeof slackMessageSchema>, "text" | "files">;

/**
 * What a turn is given of a message: Slack's entities decoded, the agent's own
 * mention taken out, and its files named. Who it speaks to and whether it
 * stops anything is judged on `text`.
 */
export const slackBodyOf = (message: SlackWords, botUserId: string): string =>
  unescapeSlackText(
    textWithFileNames(
      withoutBotMention(message.text, botUserId),
      message.files ?? [],
    ),
  );

/** The edit a message's text is of, for one edited before it was taken. */
export const editOf = (
  message: Pick<z.infer<typeof slackMessageSchema>, "text_edited_at">,
): { editedAt?: string } =>
  message.text_edited_at === undefined
    ? {}
    : { editedAt: message.text_edited_at };

/** A message as it is held to be judged (`heldSlackText`), its files named. */
export const heldSlackBody = (message: SlackWords): string =>
  heldSlackText(textWithFileNames(message.text, message.files ?? []));

/** What the buffer holds of a message: its words, its writer and its edit. */
export const heldSlackPost = (message: z.infer<typeof slackMessageSchema>) => ({
  body: heldSlackBody(message),
  slackUserId: message.user,
  ...editOf(message),
});

/**
 * The place fields of a channel message that are in no form Slack gives;
 * empty for one in those forms and for what is not a channel message.
 */
function unreadablePlace(raw: unknown): ("channel" | "ts" | "thread_ts")[] {
  const shape = slackMessageShape
    .extend({
      channel: z.string().min(1),
      ts: z.string().min(1),
      thread_ts: z.string().min(1).optional(),
    })
    .safeParse(raw);
  if (!shape.success) return [];
  const { channel, ts, thread_ts } = shape.data;
  return [
    ...(slackScopeSegmentSchema.safeParse(channel).success
      ? []
      : ["channel" as const]),
    ...(slackTsSchema.safeParse(ts).success ? [] : ["ts" as const]),
    ...(thread_ts === undefined || slackTsSchema.safeParse(thread_ts).success
      ? []
      : ["thread_ts" as const]),
  ];
}

/** Says so of a channel message whose place is in no form Slack gives. */
export function warnUnreadablePlace(
  { logger }: { logger: Pick<SlackInboxLogger, "warn"> },
  claim: Pick<SurfaceInboundClaim, "id" | "eventId">,
  raw: unknown,
): void {
  const unreadable = unreadablePlace(raw);
  if (unreadable.length === 0) return;
  const { channel } = raw as { channel: string };
  logger.warn("Slack message's place is unreadable; dropped", {
    id: claim.id,
    event_id: claim.eventId,
    ...(unreadable.includes("channel") ? {} : { channel }),
    fields: unreadable,
  });
}
