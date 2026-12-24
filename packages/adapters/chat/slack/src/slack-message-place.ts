import { slackScopeSegmentSchema, slackTsSchema } from "@werft-ai/contracts";
import { z } from "zod";

// A message's place in the forms Slack gives it, which the session's origin
// reads it in.
export const slackMessageSchema = z.object({
  type: z.enum(["app_mention", "message"]),
  channel: slackScopeSegmentSchema,
  ts: slackTsSchema,
  thread_ts: slackTsSchema.optional(),
  user: z.string().min(1),
  text: z.string().default(""),
  subtype: z.string().optional(),
  // Only whether they are there is read.
  files: z.unknown().optional(),
  attachments: z.unknown().optional(),
  bot_id: z.string().optional(),
  channel_type: z.string().optional(),
});

/** The thread a found message is a reply in: its link alone says it. */
export function threadOfPermalink(permalink: string | undefined): {
  threadTs?: string;
} {
  const threadTs = /[?&]thread_ts=([0-9]{1,20}\.[0-9]{1,20})(?:&|$)/.exec(
    permalink ?? "",
  )?.[1];
  return threadTs === undefined ? {} : { threadTs };
}

/**
 * The place fields of a channel message that are in no form Slack gives;
 * empty for one in those forms and for what is not a channel message.
 */
export function unreadablePlace(
  raw: unknown,
): ("channel" | "ts" | "thread_ts")[] {
  const shape = slackMessageSchema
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
