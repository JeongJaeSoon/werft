import { slackScopeSegmentSchema, slackTsSchema } from "@werft-ai/contracts";
import { z } from "zod";
import { slackReactedSchema } from "./slack-emoji-ask.ts";
import { postWithFiles } from "./slack-post-files.ts";

// A message's place in the forms Slack gives it, which the session's origin
// reads it in.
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
  // Set by `createSlackReactionHandler`: the message an emoji asks about.
  reacted: slackReactedSchema.optional(),
});

/** A post as the handler reads it, one of a person's with files as `postWithFiles`. */
export const slackMessageSchema = slackMessageShape.transform(postWithFiles);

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
