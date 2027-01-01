import type {
  UnsureAnswer,
  UnsureAnswerFound,
  UnsureAnswerStore,
} from "@werft-ai/platform";
import { slackPostAgain } from "./outbox-delivery.ts";
import {
  SlackRateLimitedError,
  type SlackThreadApi,
  type SlackThreadMessage,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

/** A look that Slack did not answer is made again after this long. */
const LOOK_AGAIN_MS = 30_000;
/** Slack's clock may be behind the one a row is queued by. */
const CLOCK_SLACK_MS = 5_000;
const PAGE = 100;
/** How much of an answer's start tells its post: the foot under it may vary. */
const START = 500;

/** A post's words alone: Slack rewrites emoji, links and marks as it likes. */
const wordsOf = (text: string) =>
  text.replace(/:[a-z0-9_+-]+:/g, "").replace(/[^\p{L}\p{N}]/gu, "");

/** The post of `posts` that says what the session's answer does. */
async function postOf(
  answer: UnsureAnswer,
  reply: NonNullable<UnsureAnswer["reply"]>,
  posts: readonly SlackThreadMessage[],
): Promise<string | undefined> {
  const { text } = await slackPostAgain(
    {
      kind: "reply",
      channelId: answer.channelId,
      body: reply.body,
      conversationScope: reply.conversationScope ?? null,
    },
    null,
    undefined,
  );
  const words = wordsOf(text).slice(0, START);
  return words === ""
    ? undefined
    : posts.find((post) => wordsOf(post.text).includes(words))?.ts;
}

/**
 * Asks Slack for the thread of each answer whose send ended without its word.
 * It is sent again only when the thread has no post since that may be the
 * answer: any of the agent's own, or of a bot Slack names no user of. A
 * session's answer went when a post no other row is says the same. Whatever
 * cannot be told is never sent again, and the thread of a session's answer is
 * told so.
 */
export async function settleUnsureAnswers(deps: {
  store: UnsureAnswerStore;
  slack: SlackThreadApi;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "info" | "warn">;
  limit: number;
}): Promise<void> {
  const look = async (
    answer: UnsureAnswer,
  ): Promise<UnsureAnswerFound | { again: number }> => {
    const { botUserId, reply } = answer;
    if ((answer.late && reply === undefined) || botUserId === null) {
      return "unconfirmed";
    }
    const token = await deps.botToken(answer.workspaceId, answer.appId);
    if (token === null) return "unconfirmed";
    const since = (answer.queuedAt.getTime() - CLOCK_SLACK_MS) / 1000;
    try {
      const { messages, nextCursor } = await deps.slack.threadReplies(token, {
        channelId: answer.channelId,
        threadTs: answer.threadTs,
        limit: PAGE,
        oldest: since.toFixed(6),
      });
      const maybeIt = messages.filter(
        (post) =>
          Number(post.ts) >= since &&
          reply?.known.includes(post.ts) !== true &&
          (post.user === botUserId ||
            (post.botId !== undefined && post.user === undefined)),
      );
      const ts =
        reply === undefined ? undefined : await postOf(answer, reply, maybeIt);
      if (ts !== undefined) return { ts };
      return maybeIt.length > 0 ||
        nextCursor !== null ||
        (reply !== undefined && answer.attempts >= SLACK_SEND_MAX_ATTEMPTS)
        ? "unconfirmed"
        : "not_sent";
    } catch (error) {
      if (answer.late) return "unconfirmed";
      return {
        again:
          error instanceof SlackRateLimitedError
            ? Math.max(LOOK_AGAIN_MS, error.retryAfterSeconds * 1000)
            : LOOK_AGAIN_MS,
      };
    }
  };
  try {
    for (const answer of await deps.store.due(deps.limit)) {
      const found = await look(answer);
      if (typeof found === "object" && "again" in found) {
        await deps.store.putOff(answer, found.again);
        continue;
      }
      await deps.store.settle(answer, found);
      deps.logger.info("Slack send of an unconfirmed answer looked up", {
        id: answer.outboxId,
        channel_id: answer.channelId,
        found: typeof found === "object" ? "sent" : found,
      });
    }
  } catch (error) {
    // The pass's other work goes on; the rows are looked at in the next.
    deps.logger.warn("Unconfirmed Slack answers were not looked up", {
      error,
    });
  }
}
