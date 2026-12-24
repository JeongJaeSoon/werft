import type { ChannelPostReader } from "@werft-ai/platform";
import type { SlackAudience } from "./slack-audience.ts";
import {
  createSlackChannelCache,
  normalizeChannelQuery,
} from "./slack-channel-search.ts";
import {
  SlackApiError,
  type SlackBotApi,
  type SlackBotUserApi,
  type SlackChannelHistoryApi,
  type SlackSearchApi,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { botUsersOnce, heardPosts } from "./slack-thread-reader.ts";

/** What a turn is told of a search Slack refused; any other is `unavailable`. */
const SEARCH_REFUSED: Partial<
  Record<string, "off" | "expired" | "rate_limited">
> = {
  // The app's bot token lacks `search:read.public`.
  missing_scope: "off",
  invalid_action_token: "expired",
  ratelimited: "rate_limited",
};

/**
 * `ChannelPostReader` with the agent's bot token: a channel's top messages,
 * without the replies in their threads. A post by a guest or a stranger, or
 * by someone the audience could not judge, is left out. What Slack refuses,
 * a 429 with it, is `unavailable`; nothing of a post is logged.
 */
export function createSlackChannelPosts(deps: {
  slack: SlackChannelHistoryApi &
    SlackSearchApi &
    SlackBotUserApi &
    Pick<SlackBotApi, "listChannels">;
  audience: Pick<SlackAudience, "authorUnheardReason">;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  logger: Pick<SlackInboxLogger, "warn">;
}): ChannelPostReader {
  const lists = createSlackChannelCache();

  async function answered<T>(
    agentId: string,
    ask: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await ask();
    } catch (error) {
      warn(agentId, error instanceof SlackApiError ? error.code : undefined);
      return null;
    }
  }

  function warn(agentId: string, code: string | undefined) {
    deps.logger.warn("Slack channel read failed", {
      event: "slack.channel_read.failed",
      agent_id: agentId,
      ...(code === undefined ? {} : { slack_error: code }),
    });
  }

  return {
    async channelIdOf({ workspaceId, agentId, name }) {
      const botToken = await deps.botToken(workspaceId, agentId);
      if (botToken === null) return "unavailable";
      const list = await answered(agentId, () =>
        lists.lookup(
          agentId,
          async () => (cursor) => deps.slack.listChannels(botToken, cursor),
        ),
      );
      if (list === null) return "unavailable";
      // Names typed on a Mac may come with their letters taken apart.
      const asked = normalizeChannelQuery(name).normalize("NFC");
      return (
        list.snapshot.channels.find(
          (channel) => channel.name.normalize("NFC").toLowerCase() === asked,
        )?.id ?? null
      );
    },

    async posts({
      workspaceId,
      agentId,
      teamId,
      channelId,
      after,
      before,
      size,
    }) {
      const botToken = await deps.botToken(workspaceId, agentId);
      if (botToken === null) return { outcome: "unavailable" };
      const read = await answered(agentId, async () => {
        const [about, page] = await Promise.all([
          deps.slack.channelAbout(botToken, channelId),
          deps.slack.channelHistory(botToken, {
            channelId,
            oldest: after,
            latest: before,
            limit: size,
          }),
        ]);
        const posts = [...page.messages].sort(
          (a, b) => Number(a.ts) - Number(b.ts),
        );
        const heard = await heardPosts(posts, {
          unheard: (slackUserId) =>
            deps.audience.authorUnheardReason({
              agentId,
              channelId,
              botToken,
              rateLimitThrows: true,
              teamId,
              slackUserId,
            }),
          botUserOf: botUsersOnce(deps, { agentId, botToken }),
        });
        return {
          name: about.name,
          posts: heard.messages,
          withheld: heard.withheld,
          earlierBefore: page.more ? (posts[0]?.ts ?? null) : null,
        };
      });
      return read === null
        ? { outcome: "unavailable" }
        : { outcome: "read", ...read };
    },

    async search({ workspaceId, agentId, teamId, pass, query, channelId }) {
      const botToken = await deps.botToken(workspaceId, agentId);
      if (botToken === null) return { outcome: "unavailable" };
      try {
        const found = await deps.slack.searchPublicMessages(botToken, {
          query: channelId === null ? query : `${query} in:<#${channelId}>`,
          pass,
        });
        const botUserOf = botUsersOnce(deps, { agentId, botToken });
        // One of another team's is of a channel that team shares.
        const heard = await Promise.all(
          found
            .filter((post) => post.teamId === teamId)
            .map(async (post) => {
              const { messages } = await heardPosts([post], {
                unheard: (slackUserId) =>
                  deps.audience.authorUnheardReason({
                    agentId,
                    channelId: post.channelId,
                    botToken,
                    rateLimitThrows: true,
                    teamId,
                    slackUserId,
                  }),
                botUserOf,
              });
              return messages.map((message) => ({
                ...message,
                channel: { id: post.channelId, name: post.channelName ?? null },
              }));
            }),
        );
        return { outcome: "found", posts: heard.flat() };
      } catch (error) {
        const code = error instanceof SlackApiError ? error.code : undefined;
        warn(agentId, code);
        return { outcome: SEARCH_REFUSED[code ?? ""] ?? "unavailable" };
      }
    },
  };
}
