import type {
  ChannelMemberCheckable,
  SecretStore,
  SessionStartChannels,
  SurfaceAppLookup,
} from "@werft-ai/platform";
import { agentSlackBotToken } from "./slack-bot-token.ts";
import { SLACK_CHANNEL_CACHE_TTL_MS } from "./slack-channel-search.ts";
import { SlackApiError, type SlackBotApi } from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

// Channels held at once; past it the oldest goes first.
const NAMES_KEPT_MAX = 25_000;

type Read = { name: string; isPrivate: boolean } | "unknown";

/**
 * The Slack channel a session or turn started in, for the viewer. Its name
 * and kind come from `conversations.info` with the agent's own bot token,
 * kept `SLACK_CHANNEL_CACHE_TTL_MS`. A private channel's name goes only to a
 * member on the cached member list (Slack is never asked about members
 * while a read waits); everything not confirmed is held private with no name.
 * No name is written to a log.
 */
export function createSlackStartChannels(deps: {
  apps: Pick<SurfaceAppLookup, "findForAgent">;
  secrets: Pick<SecretStore, "get">;
  slack: Pick<SlackBotApi, "channelNamed">;
  members: Pick<ChannelMemberCheckable, "cachedMembership">;
  logger: Pick<SlackInboxLogger, "warn">;
  now?: () => number;
}): Pick<SessionStartChannels, "named"> {
  const now = deps.now ?? Date.now;
  const kept = new Map<string, { at: number; read: Read }>();
  const reading = new Map<string, Promise<Read>>();

  async function readChannel(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<Read> {
    const warn = (reason: string, slackError?: string) =>
      deps.logger.warn("Slack start channel unconfirmed; held private", {
        event: "slack.start_channel.unconfirmed",
        reason,
        workspace_id: workspaceId,
        agent_id: agentId,
        channel_id: channelId,
        ...(slackError === undefined ? {} : { slack_error: slackError }),
      });
    const channelNamed = deps.slack.channelNamed;
    if (channelNamed === undefined) return "unknown";
    try {
      const token = await agentSlackBotToken(deps, workspaceId, agentId);
      if (token === null) {
        warn("no_bot_token");
        return "unknown";
      }
      return await channelNamed.call(deps.slack, token, channelId);
    } catch (error) {
      if (error instanceof SlackApiError) {
        warn(error.answered ? "slack_error" : "slack_unanswered", error.code);
      } else {
        warn("failed");
      }
      return "unknown";
    }
  }

  async function lookup(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<Read> {
    const key = `${workspaceId}/${agentId}/${channelId}`;
    const hit = kept.get(key);
    if (hit !== undefined && now() - hit.at < SLACK_CHANNEL_CACHE_TTL_MS) {
      return hit.read;
    }
    const running = reading.get(key);
    if (running !== undefined) return running;
    const read = readChannel(workspaceId, agentId, channelId).then((value) => {
      kept.delete(key);
      kept.set(key, { at: now(), read: value });
      if (kept.size > NAMES_KEPT_MAX) {
        const oldest = kept.keys().next().value;
        if (oldest !== undefined) kept.delete(oldest);
      }
      return value;
    });
    reading.set(key, read);
    try {
      return await read;
    } finally {
      reading.delete(key);
    }
  }

  return {
    async named(question) {
      // A DM has no channel name; its id starts with D.
      if (question.channelId.startsWith("D")) return null;
      const read = await lookup(
        question.workspaceId,
        question.agentId,
        question.channelId,
      );
      if (read === "unknown")
        return { name: null, is_private: true, unconfirmed: true };
      if (!read.isPrivate) return { name: read.name, is_private: false };
      if (question.viewerUserId === null)
        return { name: null, is_private: true };
      // A store that cannot answer hides the name; the read goes on.
      const membership = await deps.members
        .cachedMembership({
          workspaceId: question.workspaceId,
          agentId: question.agentId,
          channelId: question.channelId,
          userId: question.viewerUserId,
        })
        .catch(() => "unconfirmed" as const);
      return membership === "member"
        ? { name: read.name, is_private: true }
        : { name: null, is_private: true };
    },
  };
}
