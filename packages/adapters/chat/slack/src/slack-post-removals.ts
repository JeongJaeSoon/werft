import type { SurfacePostRemovalStore } from "@werft-ai/platform";
import {
  SlackApiError,
  type SlackBotApi,
  type SlackDirectMessageApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { isTokenRevoked } from "./slack-token-gone.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

/** A pass takes down no more: the posts people wait for come first. */
const PER_PASS = 10;

const isGone = (error: unknown) =>
  isTokenRevoked(error) ||
  (error instanceof SlackApiError &&
    error.answered &&
    error.code === "message_not_found");

/** Slack will not change the post any more, whoever asks. */
const isFixed = (error: unknown) =>
  error instanceof SlackApiError &&
  error.answered &&
  (error.code === "edit_window_closed" || error.code === "cant_update_message");

/**
 * Takes down the notices of sessions emptied since, or has them say only that
 * their thing is over, a few each pass. One that will not go is tried again
 * later; one that is gone, or whose app is, is done with. Returns how many are.
 */
export async function takeDownSlackPosts(deps: {
  store: SurfacePostRemovalStore;
  slack: Required<Pick<SlackBotApi, "removeMessage" | "updateMessage">> &
    Partial<Pick<SlackDirectMessageApi, "openDirectMessage">>;
  botToken: (workspaceId: string, slackAppId: string) => Promise<string | null>;
  logger: SlackInboxLogger;
  deadline: number;
  now?: () => number;
}): Promise<number> {
  const now = deps.now ?? Date.now;
  let done = 0;
  for (let n = 0; n < PER_PASS && now() < deps.deadline; n += 1) {
    const post = await deps.store.next();
    if (post === null) break;
    const { id, channelId: to } = post;
    try {
      const token = await deps.botToken(post.workspaceId, post.appId);
      if (token === null) continue;
      // Slack deletes a direct message by its own channel's id.
      const channelId = /^[UW]/.test(to)
        ? ((await deps.slack.openDirectMessage?.(token, to)) ?? to)
        : to;
      const at = { channelId, ts: post.messageTs };
      const words = post.says;
      if (words === null) await deps.slack.removeMessage(token, at);
      else {
        const { tells, text } = words;
        const blocks = slackWerftSaid(tells, text) ?? [];
        await deps.slack
          .updateMessage(token, { ...at, text, blocks })
          .catch((error) => {
            // What it says may not stay, so it goes instead.
            if (!isFixed(error)) throw error;
            return deps.slack.removeMessage(token, at);
          });
      }
    } catch (error) {
      if (!isGone(error)) {
        deps.logger.warn(
          "Slack notice of an emptied session not dealt with; tried again later",
          {
            id,
            channel_id: to,
            error,
          },
        );
        if (error instanceof SlackRateLimitedError) {
          await deps.store.waits(id, error.retryAfterSeconds * 1000);
          break;
        }
        continue;
      }
    }
    await deps.store.done(id);
    done += 1;
  }
  return done;
}
