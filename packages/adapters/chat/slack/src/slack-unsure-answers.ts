import type {
  UnsureAnswer,
  UnsureAnswerFound,
  UnsureAnswerStore,
} from "@werft-ai/platform";
import { slackSaysAnswer } from "./slack-answer-words.ts";
import {
  type SlackBotUserApi,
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

/**
 * The one post of `posts` that says what the session's answer does, by the
 * agent's own bot; none when another answer's words are the same.
 */
async function postOf(
  answer: UnsureAnswer,
  reply: NonNullable<UnsureAnswer["reply"]>,
  posts: readonly SlackThreadMessage[],
  isOurs: (botId: string) => Promise<boolean>,
): Promise<string | undefined> {
  const at = {
    channelId: answer.channelId,
    conversationScope: reply.conversationScope ?? null,
  };
  const says = await slackSaysAnswer(reply.body, at);
  const same: SlackThreadMessage[] = [];
  for (const post of posts) {
    if (!says(post.text)) continue;
    const { user, botId } = post;
    // Slack names no user of a post that went out under the agent's name.
    if (user !== undefined || (botId !== undefined && (await isOurs(botId)))) {
      same.push(post);
    }
  }
  const [post] = same;
  if (post === undefined || same.length > 1) return undefined;
  for (const other of reply.others) {
    if ((await slackSaysAnswer(other, at))(post.text)) return undefined;
  }
  return post.ts;
}

/**
 * Asks Slack for the thread of each answer whose send ended without its word.
 * It is sent again only when the thread has no post since that may be the
 * answer: any of the agent's own, or of a bot Slack names no user of. A
 * session's answer went when one post alone, the agent's own and no other
 * row's, says all of it and nothing else. Whatever cannot be told is never
 * sent again, and the thread of a session's answer is told so.
 */
export async function settleUnsureAnswers(deps: {
  store: UnsureAnswerStore;
  slack: SlackThreadApi & SlackBotUserApi;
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
        reply === undefined || nextCursor !== null
          ? undefined
          : await postOf(
              answer,
              reply,
              maybeIt,
              async (botId) =>
                (await deps.slack.botUserOf(token, botId)) === botUserId,
            );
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
