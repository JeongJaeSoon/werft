import { slackScopeSegmentSchema, slackTsSchema } from "@werft-ai/contracts";
import { z } from "zod";
import { SlackApiError } from "./slack-config-api.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import { slackFileCount, withFilesNote } from "./slack-files.ts";
import { withoutBotMention } from "./slack-mention.ts";
import type { SlackSessionHandlerDeps } from "./slack-session-handler-deps.ts";

const slackMessageShape = z.object({
  type: z.enum(["app_mention", "message"]),
  channel: slackScopeSegmentSchema,
  ts: slackTsSchema,
  thread_ts: slackTsSchema.optional(),
  user: z.string().min(1),
  text: z.string().default(""),
  subtype: z.string().optional(),
  // Only how many there are is read.
  files: z.unknown().optional(),
  attachments: z.unknown().optional(),
  bot_id: z.string().optional(),
  channel_type: z.string().optional(),
});

/**
 * A message in the forms Slack gives it, which the session's origin reads it
 * in. A person's post with files is a plain message: it goes the way its text
 * alone would.
 */
export const slackMessageSchema = slackMessageShape.transform((message) => ({
  ...message,
  subtype:
    message.subtype === "file_share" && message.bot_id === undefined
      ? undefined
      : message.subtype,
  fileCount: slackFileCount(message),
}));

/**
 * What a turn or a judgment is given of a message: Slack's entities decoded,
 * the agent's own mention taken out where `botUserId` is given, and its files
 * said. Who it speaks to and whether it stops anything is judged on `text`.
 */
export const slackBodyOf = (
  message: Pick<z.infer<typeof slackMessageSchema>, "text" | "fileCount">,
  botUserId?: string,
): string =>
  withFilesNote(
    unescapeSlackText(
      botUserId === undefined
        ? message.text
        : withoutBotMention(message.text, botUserId),
    ),
    message.fileCount,
  );

/** The message's link for the web; a turn goes on without one. */
export async function permalinkOf(
  deps: Pick<SlackSessionHandlerDeps, "slack" | "logger">,
  botToken: string,
  message: { channel: string; ts: string },
  ids: Record<string, unknown>,
): Promise<string | null> {
  try {
    return await deps.slack.permalink(botToken, {
      channelId: message.channel,
      ts: message.ts,
    });
  } catch (error) {
    const code = error instanceof SlackApiError ? error.code : "error";
    deps.logger.warn("Slack permalink not given; going on", { ...ids, code });
    return null;
  }
}

/**
 * The place fields of a channel message that are in no form Slack gives;
 * empty for one in those forms and for what is not a channel message.
 */
export function unreadablePlace(
  raw: unknown,
): ("channel" | "ts" | "thread_ts")[] {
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
