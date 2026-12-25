import { slackUserKindOf } from "@werft-ai/contracts";
import type {
  AskedAuthor,
  AuthorStanding,
  CarriedAuthors,
  StoredSourceSet,
  WrittenPost,
} from "@werft-ai/platform";
import type { SlackAudience } from "./slack-audience.ts";
import {
  SlackApiError,
  type SlackBotApi,
  type SlackBotUserApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type { SlackPostFile } from "./slack-post-files.ts";

type AskDeps = {
  slack: Pick<SlackBotApi, "userInfo">;
  logger: Pick<SlackInboxLogger, "warn">;
};
type Asked = { agentId: string; teamId: string; botToken: string };

/** A post of one channel as the handler read it; `botId` when a bot wrote it. */
type ReadPost = {
  ts: string;
  slackUserId: string;
  botId?: string | undefined;
  files?: SlackPostFile[];
};

/** The posts with who wrote them, and the files a turn may read of them. */
export const writtenPosts = (
  place: { teamId: string; channelId: string },
  posts: readonly ReadPost[],
): WrittenPost[] =>
  posts.map(({ ts, slackUserId, botId, files }) => ({
    place: { teamId: place.teamId, channelId: place.channelId, ts },
    writer:
      botId === undefined
        ? { kind: "slack_user", id: slackUserId }
        : { kind: "bot", id: botId, userId: slackUserId },
    ...(files === undefined || files.length === 0 ? {} : { files }),
  }));

/**
 * What a Slack user, a person or a bot's, is to the team now: asked, never
 * what an earlier answer said. `unknown` when Slack does not say; its 429 is
 * thrown, for the caller's retry.
 */
async function standingNow(
  deps: AskDeps,
  asked: Asked,
  slackUserId: string,
): Promise<AuthorStanding["standing"]> {
  try {
    return slackUserKindOf(
      await deps.slack.userInfo(asked.botToken, slackUserId),
      asked.teamId,
    );
  } catch (error) {
    if (error instanceof SlackRateLimitedError) throw error;
    deps.logger.warn("Slack author unconfirmed", {
      event: "slack.author.unconfirmed",
      agent_id: asked.agentId,
      ...(error instanceof SlackApiError ? { slack_error: error.code } : {}),
    });
    return "unknown";
  }
}

/** What the authors of posts a turn is about to take are now, each asked once. */
export function standingsOf(
  deps: AskDeps,
  asked: Asked,
  posts: readonly ReadPost[],
): Promise<AuthorStanding[]> {
  const authors = new Map(posts.map((post) => [post.slackUserId, post]));
  return Promise.all(
    [...authors.values()].map(async ({ slackUserId, botId }) => ({
      kind: botId === undefined ? ("slack_user" as const) : ("bot" as const),
      teamId: asked.teamId,
      id: botId ?? slackUserId,
      standing: await standingNow(deps, asked, slackUserId),
    })),
  );
}

/**
 * The same for a source set, by the authors kept of its posts. A bot with no
 * user of its own names no organization: it is taken as the workspace's only
 * while none of its posts is in a channel another organization shares, or may
 * share.
 */
export function createCarriedAuthors(deps: {
  authorsOf(
    workspaceId: string,
    sources: StoredSourceSet | null,
  ): Promise<AskedAuthor[]>;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  slack: AskDeps["slack"] & SlackBotUserApi;
  audience: Pick<SlackAudience, "channelSharing">;
  logger: AskDeps["logger"];
}): CarriedAuthors {
  const botStanding = async (
    asked: Asked,
    author: AskedAuthor,
  ): Promise<AuthorStanding["standing"]> => {
    let botUserId: string | null = null;
    if (author.id !== null) {
      try {
        botUserId = await deps.slack.botUserOf(asked.botToken, author.id);
      } catch (error) {
        if (error instanceof SlackRateLimitedError) throw error;
        return "unknown";
      }
    }
    if (botUserId !== null) return standingNow(deps, asked, botUserId);
    for (const channelId of author.channelIds) {
      const sharing = await deps.audience.channelSharing({
        agentId: asked.agentId,
        channelId,
        botToken: asked.botToken,
        fresh: true,
        rateLimitThrows: true,
      });
      if (sharing !== "internal") return "external";
    }
    return "member";
  };
  return async ({ workspaceId, agentId }, sources) => {
    const authors = await deps.authorsOf(workspaceId, sources);
    if (authors.length === 0) return [];
    const botToken = await deps.botToken(workspaceId, agentId);
    if (botToken === null) return [];
    return Promise.all(
      authors.map(async (author) => {
        const { kind, teamId, id } = author;
        const asked = { agentId, teamId, botToken };
        return {
          kind,
          teamId,
          id,
          standing:
            kind === "slack_user" && id !== null
              ? await standingNow(deps, asked, id)
              : await botStanding(asked, author),
        };
      }),
    );
  };
}
