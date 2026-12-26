import {
  messageOf,
  type UnsureAnswer,
  type UnsureAnswerFound,
  type UnsureAnswerStore,
} from "@werft-ai/platform";
import {
  SlackRateLimitedError,
  type SlackThreadApi,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** A look that Slack did not answer is made again after this long. */
const LOOK_AGAIN_MS = 30_000;
/** Slack's clock may be behind the one a row is queued by. */
const CLOCK_SLACK_MS = 5_000;
const PAGE = 100;

/**
 * Asks Slack for the thread of each unasked answer whose send ended without
 * its word. It is sent again only when the thread has no post since that may
 * be the answer: any of the agent's own, or of a bot Slack names no user of.
 * Whatever cannot be told, till the answer is too late, is never sent again.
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
    const { botUserId } = answer;
    if (answer.late || botUserId === null) return "unconfirmed";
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
      const maybeIt = messages.some(
        (post) =>
          Number(post.ts) >= since &&
          (post.user === botUserId ||
            (post.botId !== undefined && post.user === undefined)),
      );
      return maybeIt || nextCursor !== null ? "unconfirmed" : "not_sent";
    } catch (error) {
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
      if (typeof found === "object") {
        await deps.store.putOff(answer, found.again);
        continue;
      }
      await deps.store.settle(answer, found);
      deps.logger.info("Slack send of an unasked answer looked up", {
        id: answer.outboxId,
        channel_id: answer.channelId,
        found,
      });
    }
  } catch (error) {
    // The pass's other work goes on; the rows are looked at in the next.
    deps.logger.warn("Unconfirmed Slack answers were not looked up", {
      error: messageOf(error),
    });
  }
}
