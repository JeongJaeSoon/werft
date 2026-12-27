import { SlackApiError, type SlackBotApi } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** A message's link as Slack gives it; whoever asks goes on without one. */
export async function slackPermalinkOf(
  deps: {
    slack: Pick<SlackBotApi, "permalink">;
    logger: Pick<SlackInboxLogger, "warn">;
  },
  botToken: string,
  message: { channelId: string; ts: string },
  ids: Record<string, unknown>,
): Promise<string | null> {
  try {
    return await deps.slack.permalink(botToken, message);
  } catch (error) {
    const code = error instanceof SlackApiError ? error.code : "error";
    deps.logger.warn("Slack permalink not given; going on", { ...ids, code });
    return null;
  }
}
