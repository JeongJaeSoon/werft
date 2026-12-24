import { messageTextSchema } from "@werft-ai/contracts";
import type {
  ConversationThreadMessage,
  ConversationThreadReader,
  RoutineThreadFinder,
} from "@werft-ai/platform";
import type { SlackAudience } from "./slack-audience.ts";
import {
  SlackApiError,
  type SlackBotUserApi,
  type SlackChannelMessage,
  SlackRateLimitedError,
  type SlackThreadApi,
} from "./slack-config-api.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { isTokenGone } from "./slack-token-gone.ts";

// Slack answered that the channel is not the bot's to read: it was taken out,
// or its token no longer works.
const noAccess = (error: unknown) =>
  isTokenGone(error) ||
  (error instanceof SlackApiError &&
    error.answered &&
    (error.code === "channel_not_found" || error.code === "not_in_channel"));
const unavailable = (refused: unknown) => ({
  outcome: "unavailable" as const,
  ...(noAccess(refused) && { noAccess: true as const }),
});

// Not a post anyone wrote: a join, a topic change, and the like.
const NOT_WRITTEN = new Set([
  "channel_join",
  "channel_leave",
  "channel_topic",
  "channel_purpose",
  "channel_name",
  "group_join",
  "group_leave",
  "group_topic",
  "group_purpose",
  "group_name",
]);

/**
 * A person's own reply in a thread, read again as it is now, its text as a
 * held reply's is taken; null when Slack gives no such post of theirs (it was
 * deleted) or its text is none a turn takes. Slack's refusals are thrown.
 */
export async function readOwnReply(
  slack: SlackThreadApi,
  botToken: string,
  reply: {
    channelId: string;
    threadTs: string;
    ts: string;
    slackUserId: string;
  },
): Promise<string | null> {
  const { messages } = await slack.threadReplies(botToken, {
    channelId: reply.channelId,
    threadTs: reply.threadTs,
    // The thread's first message comes with it.
    limit: 2,
    oldest: reply.ts,
    latest: reply.ts,
  });
  const post = messages.find((each) => each.ts === reply.ts);
  if (
    post === undefined ||
    post.user !== reply.slackUserId ||
    post.botId !== undefined ||
    (post.subtype !== undefined && post.subtype !== "thread_broadcast")
  ) {
    return null;
  }
  const text = unescapeSlackText(post.text);
  return messageTextSchema.safeParse(text).success ? text : null;
}

/**
 * Whether a ts is a thread's first message in a channel, asked with the
 * agent's bot token. A reply's ts is not: a run keyed by it would miss the
 * thread's session. Any other refusal, or no token, is `unavailable`.
 */
export function createSlackRoutineThreadFinder(deps: {
  slack: SlackThreadApi;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
}): RoutineThreadFinder {
  return {
    async find({ workspaceId, agentId, channelId, threadTs }) {
      try {
        const botToken = await deps.botToken(workspaceId, agentId);
        if (botToken === null) return "unavailable";
        const { messages } = await deps.slack.threadReplies(botToken, {
          channelId,
          threadTs,
          limit: 1,
        });
        return messages[0]?.ts === threadTs ? "found" : "not_found";
      } catch (error) {
        if (error instanceof SlackApiError && error.code === "thread_not_found")
          return "not_found";
        if (error instanceof SlackRateLimitedError && error.retryAfterStated) {
          return { retryAfterSeconds: error.retryAfterSeconds };
        }
        return "unavailable";
      }
    },
  };
}

/**
 * A conversation turn's thread read, with the agent's bot token. A channel
 * another organization shares is not read, nor one whose sharing Slack would
 * not tell, unless Werft's rows hold it to be a one-to-one DM; then the
 * thread's posts by a guest or a stranger, or by someone the
 * audience could not judge, are left out before anything goes to the model.
 * A post through an app is the app's bot's when its user is that bot's own or
 * it names none; any other is its user's, judged as a person's is.
 */
export function createSlackThreadReader(deps: {
  slack: SlackThreadApi & SlackBotUserApi;
  audience: Pick<SlackAudience, "channelSharing" | "authorUnheardReason">;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
}): ConversationThreadReader {
  return {
    async read(input) {
      try {
        return await readThread(input);
      } catch (error) {
        // Any of the read's asks, the audience's too: the turn reads no more.
        if (error instanceof SlackRateLimitedError) {
          return {
            outcome: "rate_limited",
            ...(error.retryAfterStated
              ? { retryAfterMs: error.retryAfterSeconds * 1000 }
              : {}),
          };
        }
        throw error;
      }
    },
  };

  async function readThread({
    workspaceId,
    agentId,
    thread,
    limit,
    oldest,
    latest,
    cursor,
    dm,
    continued,
  }: Parameters<ConversationThreadReader["read"]>[0]): ReturnType<
    ConversationThreadReader["read"]
  > {
    const botToken = await deps.botToken(workspaceId, agentId);
    // No token: the app was removed, or never installed.
    if (botToken === null) return { outcome: "unavailable", noAccess: true };
    const asked = {
      agentId,
      channelId: thread.channelId,
      botToken,
      rateLimitThrows: true,
    };
    // Asked of Slack each read, as a "not shared" answer is never kept: a
    // channel shared since the last read is read no more. A later page of the
    // same request goes on from its first page's answer. A one-to-one DM is
    // not asked: none is shared, and asking it needs a scope (im:read) the
    // app may not hold.
    if (dm !== true && continued !== true) {
      let refused: unknown;
      const sharing = await deps.audience.channelSharing({
        ...asked,
        failed: (error) => {
          refused = error;
        },
      });
      if (sharing === "external") return { outcome: "external_shared" };
      if (sharing === null) return unavailable(refused);
    }
    let page: Awaited<ReturnType<SlackThreadApi["threadReplies"]>>;
    try {
      page = await deps.slack.threadReplies(botToken, {
        channelId: thread.channelId,
        threadTs: thread.ts,
        limit,
        ...(oldest === undefined ? {} : { oldest }),
        ...(latest === undefined ? {} : { latest }),
        ...(cursor === undefined ? {} : { cursor }),
      });
    } catch (error) {
      if (error instanceof SlackRateLimitedError) throw error;
      deps.logger.warn("Slack thread read failed", {
        event: "slack.thread_read.failed",
        agent_id: agentId,
        channel_id: thread.channelId,
        ...(error instanceof SlackApiError ? { slack_error: error.code } : {}),
      });
      return unavailable(error);
    }
    return {
      outcome: "read",
      ...(await heardPosts(page.messages, {
        unheard: (slackUserId) =>
          deps.audience.authorUnheardReason({
            ...asked,
            teamId: thread.teamId,
            slackUserId,
          }),
        botUserOf: botUsersOnce(deps, asked),
      })),
      ...(page.nextCursor === null ? {} : { next: page.nextCursor }),
    };
  }
}

/**
 * A bot's own user, asked once a bot for as long as the answer is used;
 * undefined when Slack did not say. Its 429 is thrown.
 */
export function botUsersOnce(
  deps: { slack: SlackBotUserApi; logger: Pick<SlackInboxLogger, "warn"> },
  { agentId, botToken }: { agentId: string; botToken: string },
): (botId: string) => Promise<string | null | undefined> {
  const asked = new Map<string, Promise<string | null | undefined>>();
  return (botId) => {
    const answer =
      asked.get(botId) ??
      deps.slack.botUserOf(botToken, botId).catch((error) => {
        if (error instanceof SlackRateLimitedError) throw error;
        deps.logger.warn("Slack bot unconfirmed", {
          event: "slack.author.unconfirmed",
          agent_id: agentId,
          ...(error instanceof SlackApiError
            ? { slack_error: error.code }
            : {}),
        });
        return undefined;
      });
    asked.set(botId, answer);
    return answer;
  };
}

/**
 * The posts a model may read, in the order given: a bot's, and a person's
 * whom `unheard` gives no reason to leave out. The rest are counted, but for
 * what no one wrote.
 */
export async function heardPosts(
  posts: readonly SlackChannelMessage[],
  ask: {
    unheard(slackUserId: string): Promise<unknown>;
    botUserOf(botId: string): Promise<string | null | undefined>;
  },
): Promise<{ messages: ConversationThreadMessage[]; withheld: number }> {
  const messages: ConversationThreadMessage[] = [];
  let withheld = 0;
  for (const post of posts) {
    if (post.subtype !== undefined && NOT_WRITTEN.has(post.subtype)) continue;
    const text = unescapeSlackText(post.text);
    const at = {
      ts: post.ts,
      ...(post.threadTs === undefined ? {} : { threadTs: post.threadTs }),
    };
    const byApp = post.botId !== undefined || post.subtype === "bot_message";
    const botUser =
      post.botId === undefined || post.user === undefined
        ? null
        : await ask.botUserOf(post.botId);
    if (byApp && (post.user === undefined || post.user === botUser)) {
      messages.push({
        ...at,
        author: {
          kind: "bot",
          botId: post.botId ?? null,
          slackUserId: post.user,
        },
        text,
      });
      continue;
    }
    if (
      post.user === undefined ||
      // Whether the user is the bot's own could not be told.
      botUser === undefined ||
      (await ask.unheard(post.user)) !== null
    ) {
      withheld += 1;
      continue;
    }
    messages.push({
      ...at,
      author: { kind: "person", slackUserId: post.user },
      text,
    });
  }
  return { messages, withheld };
}
