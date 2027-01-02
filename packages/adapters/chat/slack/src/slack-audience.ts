import {
  SLACK_MEMBER_CACHE_TTL_MS,
  type SlackChannelShares,
  type SlackChannelSharing,
  type SlackUnheardReason,
  type SlackUserKind,
  slackUnheardReasonOf,
  slackUserKindOf,
} from "@werft-ai/contracts";
import type { SurfaceExternalShares } from "@werft-ai/platform";
import {
  SlackApiError,
  type SlackBotApi,
  type SlackChannelSharingApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

/** How long a share or a person's kind is reused, as the member list is. */
export const SLACK_AUDIENCE_CACHE_TTL_MS = SLACK_MEMBER_CACHE_TTL_MS;
const CACHE_LIMIT = 10_000;

export type SlackChannelQuestion = {
  agentId: string;
  channelId: string;
  /** Null when the app has no bot token: nothing can be confirmed. */
  botToken: string | null;
  /** Skips what is kept and asks Slack. */
  fresh?: boolean;
  /**
   * Slack's word this input already had from its own `conversations.info`,
   * as of `askedAt`: recorded as an answer, Slack not asked again.
   */
  heard?: SlackChannelShares & { askedAt: Date };
  /** Throws Slack's 429 instead of answering null, for a caller that stops on it. */
  rateLimitThrows?: boolean;
  /** Told why `conversations.info` gave no answer. */
  failed?: (error: unknown) => void;
};

export type SlackAuthorQuestion = SlackChannelQuestion & {
  /** The team that installed the app; a person of another is external. */
  teamId: string;
  slackUserId: string;
};

/**
 * Who may be heard in a channel: whether another organization shares it and
 * whether the author is a guest or a stranger. The judgment buffer, the M1
 * judgment and the read tools ask here, so they agree.
 */
export type SlackAudience = {
  /**
   * Why a post is not taken as something to judge or act on; null when it may
   * be. One by an account Slack turned off never is, nor one by a bot: this is
   * asked of posts that came as a person's.
   */
  unheardReason(
    question: SlackAuthorQuestion,
  ): Promise<SlackUnheardReason | "author_deactivated" | "author_bot" | null>;
  /**
   * Why a post of a channel already found not shared is not heard: its
   * author is a guest or a stranger, or could not be told. Asks only of the
   * author. For reading what was written: who has left since is still read.
   */
  authorUnheardReason(
    question: SlackAuthorQuestion,
  ): Promise<SlackUnheardReason | null>;
  /** Who the author is to the install's team; null when Slack could not tell. */
  authorKind(question: SlackAuthorQuestion): Promise<SlackUserKind | null>;
  /**
   * Whether another organization shares the channel; null when Slack could
   * not tell. An answer Slack gives is recorded on the channel's binding,
   * which removes the channel's held posts when it is shared.
   */
  channelSharing(
    question: SlackChannelQuestion,
  ): Promise<SlackChannelSharing | null>;
};

type Kept<T> = Map<string, { value: T; at: number }>;

/**
 * What the audience keeps between answers. The slack role makes its handlers
 * again every pass; one cache made once outlives them.
 */
export type SlackAudienceCache = {
  channels: Kept<SlackChannelSharing>;
  authors: Kept<SlackAuthor>;
};

type SlackAuthor = { kind: SlackUserKind; deactivated: boolean; bot: boolean };

export function createSlackAudienceCache(): SlackAudienceCache {
  return { channels: new Map(), authors: new Map() };
}

/**
 * Asks Slack whether another organization shares the channel, for the place
 * a session's MCP calls are judged on: an answer is recorded on the binding;
 * none unconfirms an "internal" told before the ask, since the channel may
 * have been shared since with no event to say so.
 */
export async function observeChannelSharing(
  deps: {
    audience: Pick<SlackAudience, "channelSharing">;
    bindings: Pick<SurfaceExternalShares, "unconfirmExternalShared">;
  },
  question: SlackChannelQuestion,
): Promise<SlackChannelSharing | null> {
  const askedAt = new Date();
  const sharing = await deps.audience
    .channelSharing(question)
    .catch(() => null);
  if (sharing === null) {
    await deps.bindings.unconfirmExternalShared(
      question.agentId,
      question.channelId,
      askedAt,
    );
  }
  return sharing;
}

export function createSlackAudience(deps: {
  slack: Pick<SlackBotApi, "userInfo"> & SlackChannelSharingApi;
  bindings: Pick<SurfaceExternalShares, "recordExternalShared">;
  logger: Pick<SlackInboxLogger, "warn">;
  cache?: SlackAudienceCache;
  ttlMs?: number;
  now?: () => number;
}): SlackAudience {
  const ttlMs = deps.ttlMs ?? SLACK_AUDIENCE_CACHE_TTL_MS;
  const now = deps.now ?? Date.now;
  const { channels, authors } = deps.cache ?? createSlackAudienceCache();

  function kept<T>(map: Kept<T>, key: string): T | undefined {
    const hit = map.get(key);
    if (hit !== undefined && now() - hit.at < ttlMs) return hit.value;
    map.delete(key);
    return undefined;
  }
  function keep<T>(map: Kept<T>, key: string, value: T) {
    map.delete(key);
    const oldest = map.size >= CACHE_LIMIT ? map.keys().next() : undefined;
    if (oldest?.done === false) map.delete(oldest.value);
    map.set(key, { value, at: now() });
  }
  const unanswered = (
    method: string,
    question: SlackChannelQuestion,
    error: unknown,
  ) =>
    deps.logger.warn("Slack audience unconfirmed", {
      event: "slack.audience.unconfirmed",
      method,
      agent_id: question.agentId,
      channel_id: question.channelId,
      ...(error instanceof SlackApiError ? { slack_error: error.code } : {}),
    });

  async function channelSharing(
    question: SlackChannelQuestion,
  ): Promise<SlackChannelSharing | null> {
    const key = `${question.agentId}:${question.channelId}`;
    if (question.fresh || question.heard !== undefined) channels.delete(key);
    const hit = kept(channels, key);
    if (hit !== undefined) return hit;
    if (question.heard !== undefined) {
      return record(key, question, question.heard, question.heard.askedAt);
    }
    if (question.botToken === null) return null;
    const askedAt = new Date(now());
    let shares: SlackChannelShares;
    try {
      shares = await deps.slack.channelSharing(
        question.botToken,
        question.channelId,
      );
    } catch (error) {
      if (question.rateLimitThrows && error instanceof SlackRateLimitedError) {
        throw error;
      }
      unanswered("conversations.info", question, error);
      question.failed?.(error);
      return null;
    }
    return record(key, question, shares, askedAt);
  }

  async function record(
    key: string,
    question: SlackChannelQuestion,
    { sharing, organizations }: SlackChannelShares,
    askedAt: Date,
  ): Promise<SlackChannelSharing> {
    const held = await deps.bindings.recordExternalShared(
      question.agentId,
      question.channelId,
      sharing === "external",
      askedAt,
      organizations,
    );
    // Only a share is kept: a kept "internal" would let posts be held after a
    // share whose event never came.
    if (held === "external") keep(channels, key, held);
    return held ?? sharing;
  }

  async function authorOf(
    question: SlackAuthorQuestion,
  ): Promise<SlackAuthor | null> {
    const key = `${question.agentId}:${question.slackUserId}`;
    if (question.fresh) authors.delete(key);
    const hit = kept(authors, key);
    if (hit !== undefined) return hit;
    if (question.botToken === null) return null;
    try {
      const user = await deps.slack.userInfo(
        question.botToken,
        question.slackUserId,
      );
      const author = {
        kind: slackUserKindOf(user, question.teamId),
        deactivated: user.deleted === true,
        bot: user.is_bot === true,
      };
      keep(authors, key, author);
      return author;
    } catch (error) {
      if (question.rateLimitThrows && error instanceof SlackRateLimitedError) {
        throw error;
      }
      unanswered("users.info", question, error);
      return null;
    }
  }

  const authorKind = async (question: SlackAuthorQuestion) =>
    (await authorOf(question))?.kind ?? null;

  return {
    channelSharing,
    authorKind,
    async authorUnheardReason(question) {
      return slackUnheardReasonOf({
        sharing: "internal",
        author: await authorKind(question),
      });
    },
    async unheardReason(question) {
      const sharing = await channelSharing(question);
      // A shared channel is not heard whoever wrote; its author is not asked.
      const author = sharing === "internal" ? await authorOf(question) : null;
      const reason = slackUnheardReasonOf({
        sharing,
        author: author?.kind ?? null,
      });
      if (reason !== null) return reason;
      if (author?.deactivated) return "author_deactivated";
      return author?.bot ? "author_bot" : null;
    },
  };
}
