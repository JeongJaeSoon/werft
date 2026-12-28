import { messageTextSchema } from "@werft-ai/contracts";
import type {
  AuditThreadPost,
  AuditThreadReader,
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
  return post === undefined ? null : ownText(post, reply.slackUserId);
}

/** The text of a post `slackUserId` wrote by hand; null for any other. */
function ownText(
  post: Awaited<
    ReturnType<SlackThreadApi["threadReplies"]>
  >["messages"][number],
  slackUserId: string,
): string | null {
  if (
    post.user !== slackUserId ||
    post.botId !== undefined ||
    (post.subtype !== undefined && post.subtype !== "thread_broadcast")
  ) {
    return null;
  }
  const text = unescapeSlackText(post.text);
  return messageTextSchema.safeParse(text).success ? text : null;
}

/** How many of a person's own latest posts are read back, in how many pages. */
const EARLIER_OWN_POSTS = 10;
const EARLIER_PAGES = 5;

/**
 * What a person wrote themselves in a thread before `ts`, oldest first, as it
 * is now: their latest posts there, so one they deleted is not among them,
 * and nobody else's is, a person's, a bot's or the agent's. Slack's refusals
 * are thrown.
 */
export async function readOwnEarlierPosts(
  slack: SlackThreadApi,
  botToken: string,
  at: { channelId: string; threadTs: string; ts: string; slackUserId: string },
): Promise<{ ts: string; text: string }[]> {
  const own: { ts: string; text: string }[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < EARLIER_PAGES; page += 1) {
    const read: Awaited<ReturnType<SlackThreadApi["threadReplies"]>> =
      await slack.threadReplies(botToken, {
        channelId: at.channelId,
        threadTs: at.threadTs,
        limit: 200,
        latest: at.ts,
        ...(cursor === null ? {} : { cursor }),
      });
    for (const post of read.messages) {
      const text = ownText(post, at.slackUserId);
      if (text !== null && Number(post.ts) < Number(at.ts)) {
        own.push({ ts: post.ts, text });
      }
    }
    cursor = read.nextCursor;
    if (cursor === null) break;
  }
  return own.slice(-EARLIER_OWN_POSTS);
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

type ThreadReaderDeps<Asked extends keyof SlackAudience> = {
  slack: SlackThreadApi & SlackBotUserApi;
  audience: Pick<SlackAudience, Asked>;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
};

// The app was removed, or never installed.
const NO_TOKEN = { outcome: "unavailable", noAccess: true } as const;

/** Slack's 429 on any of the read's asks, as the read's answer. */
async function waitingAsked<T>(
  read: () => Promise<T>,
): Promise<T | { outcome: "rate_limited"; retryAfterMs?: number }> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof SlackRateLimitedError)) throw error;
    return {
      outcome: "rate_limited",
      ...(error.retryAfterStated
        ? { retryAfterMs: error.retryAfterSeconds * 1000 }
        : {}),
    };
  }
}

/** One page of a thread as Slack gives it, or why it did not. */
export async function threadPage(
  deps: ThreadReaderDeps<never>,
  botToken: string,
  {
    agentId,
    thread,
    limit,
    oldest,
    latest,
    cursor,
  }: Parameters<AuditThreadReader["readEveryone"]>[0],
): Promise<
  | Awaited<ReturnType<SlackThreadApi["threadReplies"]>>
  | ReturnType<typeof unavailable>
> {
  try {
    return await deps.slack.threadReplies(botToken, {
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
export function createSlackThreadReader(
  deps: ThreadReaderDeps<"channelSharing" | "authorUnheardReason">,
): ConversationThreadReader {
  // Any of the read's asks, the audience's too: the turn reads no more.
  return { read: (input) => waitingAsked(() => readThread(input)) };

  async function readThread(
    input: Parameters<ConversationThreadReader["read"]>[0],
  ): ReturnType<ConversationThreadReader["read"]> {
    const { workspaceId, agentId, thread, dm, continued } = input;
    const botToken = await deps.botToken(workspaceId, agentId);
    if (botToken === null) return NO_TOKEN;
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
    const page = await threadPage(deps, botToken, input);
    if ("outcome" in page) return page;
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
  for await (const { author, ...post } of writtenPosts(posts, ask.botUserOf)) {
    if (
      author === null ||
      (author.kind === "person" &&
        (await ask.unheard(author.slackUserId)) !== null)
    ) {
      withheld += 1;
      continue;
    }
    messages.push({ ...post, author });
  }
  return { messages, withheld };
}

/**
 * The posts someone wrote, in the order given. `author` is null when Slack
 * names no user, or would not say whether the user is the bot's own.
 */
async function* writtenPosts(
  posts: readonly SlackChannelMessage[],
  botUserOf: ReturnType<typeof botUsersOnce>,
): AsyncGenerator<{
  ts: string;
  threadTs?: string;
  text: string;
  author: ConversationThreadMessage["author"] | null;
}> {
  for (const post of posts) {
    if (post.subtype !== undefined && NOT_WRITTEN.has(post.subtype)) continue;
    const { ts, threadTs, user, botId } = post;
    const written = {
      ts,
      ...(threadTs === undefined ? {} : { threadTs }),
      text: unescapeSlackText(post.text),
    };
    const byApp = botId !== undefined || post.subtype === "bot_message";
    const botUser =
      botId === undefined || user === undefined ? null : await botUserOf(botId);
    if (byApp && (user === undefined || user === botUser)) {
      yield {
        ...written,
        author: { kind: "bot", botId: botId ?? null, slackUserId: user },
      };
    } else {
      yield {
        ...written,
        author:
          user === undefined || botUser === undefined
            ? null
            : { kind: "person", slackUserId: user },
      };
    }
  }
}

/**
 * An audit read's thread, with the agent's bot token: every post, whoever
 * wrote it and whoever shares the channel, each person's with who they are to
 * the company. Slack asking to wait before it says who wrote one does not
 * lose the text: that author, and those after, are unconfirmed.
 */
export function createSlackAuditThreadReader(
  deps: ThreadReaderDeps<"authorKind">,
): AuditThreadReader {
  return {
    readEveryone: (input) =>
      waitingAsked(async () => {
        const { workspaceId, agentId, thread } = input;
        const botToken = await deps.botToken(workspaceId, agentId);
        if (botToken === null) return NO_TOKEN;
        const page = await threadPage(deps, botToken, input);
        if ("outcome" in page) return page;
        let limited = false;
        const unlessLimited = async <T>(ask: () => Promise<T>) => {
          if (limited) return undefined;
          try {
            return await ask();
          } catch (error) {
            if (!(error instanceof SlackRateLimitedError)) throw error;
            limited = true;
            return undefined;
          }
        };
        const botUserOf = botUsersOnce(deps, { agentId, botToken });
        const kindOf = async (slackUserId: string) =>
          (await unlessLimited(() =>
            deps.audience.authorKind({
              agentId,
              channelId: thread.channelId,
              botToken,
              teamId: thread.teamId,
              slackUserId,
              rateLimitThrows: true,
            }),
          )) ?? "unconfirmed";
        const posts: AuditThreadPost[] = [];
        for await (const { ts, text, author } of writtenPosts(
          page.messages,
          (botId) => unlessLimited(() => botUserOf(botId)),
        )) {
          posts.push({
            ts,
            text,
            authorKind:
              author === null
                ? "unconfirmed"
                : author.kind === "bot"
                  ? null
                  : await kindOf(author.slackUserId),
          });
        }
        return {
          outcome: "read",
          posts,
          ...(page.nextCursor === null ? {} : { next: page.nextCursor }),
        };
      }),
  };
}
