import { isChannelThread } from "@werft-ai/contracts";
import type { SlackPostFile } from "./slack-post-files.ts";

/**
 * The `thread_ts` a call names for a kept thread: none for a DM's main channel
 * and for a code channel, whose work is answered in the channel itself.
 */
export const slackThreadField = (threadTs: string): { thread_ts?: string } =>
  threadTs === "" || isChannelThread(threadTs) ? {} : { thread_ts: threadTs };

/** The thread a found message is a reply in: its link alone says it. */
export function threadOfPermalink(permalink: string | undefined): {
  threadTs?: string;
} {
  const threadTs = /[?&]thread_ts=([0-9]{1,20}\.[0-9]{1,20})(?:&|$)/.exec(
    permalink ?? "",
  )?.[1];
  return threadTs === undefined ? {} : { threadTs };
}

/** One message of a thread as `conversations.replies` gives it. */
export type SlackThreadMessage = {
  ts: string;
  /** The person who wrote it; absent for some bot posts. */
  user?: string;
  /** Set when an app or a bot posted it. */
  botId?: string;
  subtype?: string;
  text: string;
  /** What a person attached to it, named in `text` too. */
  files?: SlackPostFile[];
  /** Set on every message of a thread with replies, its first one too. */
  threadTs?: string;
};

/**
 * `conversations.replies` (`channels:history`, `groups:history`,
 * `im:history`, which an agent's app already holds): one thread from its
 * first message, one page. Slack's Tier 3. Of a code channel, the channel's
 * last messages (`conversations.history`), oldest first too; asked from an
 * `oldest`, its pages go back from the newest.
 */
export interface SlackThreadApi {
  threadReplies(
    botToken: string,
    input: {
      channelId: string;
      threadTs: string;
      limit: number;
      /** Only the replies from this ts on, itself included; the thread's first message comes with them. */
      oldest?: string;
      /** Only the replies up to this ts, itself included. */
      latest?: string;
      /** A page's `nextCursor`: the next page of the same ask. */
      cursor?: string;
    },
  ): Promise<{
    messages: SlackThreadMessage[];
    /** Null when the range has no more. */
    nextCursor: string | null;
  }>;
}
