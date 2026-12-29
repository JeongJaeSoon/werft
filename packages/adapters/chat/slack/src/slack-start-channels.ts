import type {
  ChannelMemberCheckable,
  SearchedStartChannels,
  SecretStore,
  SessionStartChannels,
  StartChannelAnswer,
  StartChannelQuestion,
  SurfaceAppLookup,
} from "@werft-ai/platform";
import { agentSlackBotToken } from "./slack-bot-token.ts";
import { SLACK_CHANNEL_CACHE_TTL_MS } from "./slack-channel-search.ts";
import {
  SlackApiError,
  type SlackBotApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";

// Channels held at once; past it the oldest goes first.
const NAMES_KEPT_MAX = 25_000;

// What all searches together ask with one agent's app in
// `SLACK_CHANNEL_CACHE_TTL_MS`, under half of what Slack allows a method: the
// rest of the app asks by the same limits.
/** `conversations.info`, about 50 a minute. */
export const SEARCH_CHANNELS_ASKED_MAX = 20;
/** Pages of `conversations.list`, about 20 a minute. */
export const SEARCH_PAGES_ASKED_MAX = 8;

type Read = { name: string; isPrivate: boolean } | "unknown";
type Method = "conversations.info" | "conversations.list";

/**
 * The Slack channel a session or turn started in, for the viewer. Its name
 * and kind come from `conversations.info` with the agent's own bot token,
 * kept `SLACK_CHANNEL_CACHE_TTL_MS`; a read Slack did not answer is not kept.
 * A private channel's name goes only to a member on the cached member list
 * (Slack is never asked about members while a read waits); everything not
 * confirmed is held private with no name. No name is written to a log.
 */
export function createSlackStartChannels(deps: {
  apps: Pick<SurfaceAppLookup, "findForAgent">;
  secrets: Pick<SecretStore, "get">;
  slack: Pick<SlackBotApi, "channelNamed" | "listChannels">;
  members: Pick<ChannelMemberCheckable, "cachedMembership" | "forOneRead">;
  logger: Pick<SlackInboxLogger, "warn">;
  now?: () => number;
}): Pick<SessionStartChannels, "named" | "forOneRead"> & SearchedStartChannels {
  const now = deps.now ?? Date.now;
  const kept = new Map<string, { at: number; read: Read }>();
  const reading = new Map<string, Promise<Read>>();
  /** Slack's Retry-After, as a time: no such call for the agent before it. */
  const waits = new Map<string, number>();
  /** What the searches of an agent's channels asked since `at`. */
  const searches = new Map<
    string,
    { at: number; asked: number; listed?: Promise<void> }
  >();

  const isWaiting = (method: Method, agent: string) =>
    now() < (waits.get(`${method}/${agent}`) ?? 0);

  /** Logs why a call failed; whether Slack said no to what was asked. */
  function refused(
    error: unknown,
    method: Method,
    agent: string,
    warn: (reason: string, slackError?: string) => void,
  ): boolean {
    if (!(error instanceof SlackApiError)) {
      warn("failed");
      return false;
    }
    warn(error.answered ? "slack_error" : "slack_unanswered", error.code);
    if (error instanceof SlackRateLimitedError) {
      waits.set(`${method}/${agent}`, now() + error.retryAfterSeconds * 1_000);
      return false;
    }
    return error.answered;
  }

  const warning =
    (workspaceId: string, agentId: string, channelId?: string) =>
    (reason: string, slackError?: string) =>
      deps.logger.warn("Slack start channel unconfirmed; held private", {
        event: "slack.start_channel.unconfirmed",
        reason,
        workspace_id: workspaceId,
        agent_id: agentId,
        ...(channelId === undefined ? {} : { channel_id: channelId }),
        ...(slackError === undefined ? {} : { slack_error: slackError }),
      });

  function keep(key: string, read: Read) {
    kept.delete(key);
    kept.set(key, { at: now(), read });
    if (kept.size > NAMES_KEPT_MAX) {
      const oldest = kept.keys().next().value;
      if (oldest !== undefined) kept.delete(oldest);
    }
  }

  function keptRead(key: string): Read | undefined {
    const hit = kept.get(key);
    return hit !== undefined && now() - hit.at < SLACK_CHANNEL_CACHE_TTL_MS
      ? hit.read
      : undefined;
  }

  async function readChannel(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<Read> {
    const agent = `${workspaceId}/${agentId}`;
    const channelNamed = deps.slack.channelNamed;
    if (channelNamed === undefined || isWaiting("conversations.info", agent)) {
      return "unknown";
    }
    const warn = warning(workspaceId, agentId, channelId);
    let read: Read = "unknown";
    try {
      const token = await agentSlackBotToken(deps, workspaceId, agentId);
      if (token === null) warn("no_bot_token");
      else read = await channelNamed.call(deps.slack, token, channelId);
    } catch (error) {
      if (!refused(error, "conversations.info", agent, warn)) return "unknown";
    }
    keep(`${agent}/${channelId}`, read);
    return read;
  }

  async function lookup(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<Read> {
    const key = `${workspaceId}/${agentId}/${channelId}`;
    const hit = keptRead(key);
    if (hit !== undefined) return hit;
    const running = reading.get(key);
    if (running !== undefined) return running;
    const read = readChannel(workspaceId, agentId, channelId);
    reading.set(key, read);
    try {
      return await read;
    } finally {
      reading.delete(key);
    }
  }

  /** Keeps the names of an agent's channels, a page at a time. */
  async function listChannels(
    workspaceId: string,
    agentId: string,
  ): Promise<void> {
    const agent = `${workspaceId}/${agentId}`;
    if (isWaiting("conversations.list", agent)) return;
    const warn = warning(workspaceId, agentId);
    try {
      const token = await agentSlackBotToken(deps, workspaceId, agentId);
      if (token === null) return;
      let cursor: string | null = null;
      for (let page = 0; page < SEARCH_PAGES_ASKED_MAX; page += 1) {
        const { channels, nextCursor } = await deps.slack.listChannels(
          token,
          cursor,
        );
        for (const { id, name, is_private } of channels) {
          keep(`${agent}/${id}`, { name, isPrivate: is_private });
        }
        if (nextCursor === null) return;
        cursor = nextCursor;
      }
    } catch (error) {
      refused(error, "conversations.list", agent, warn);
    }
  }

  /** Each channel as it is known once the searches have asked their share. */
  async function searched(
    workspaceId: string,
    agentId: string,
    channelIds: readonly string[],
  ): Promise<Map<string, Read>> {
    const agent = `${workspaceId}/${agentId}`;
    const unread = () =>
      channelIds.filter((id) => keptRead(`${agent}/${id}`) === undefined);
    let search = searches.get(agent);
    if (
      search === undefined ||
      now() - search.at >= SLACK_CHANNEL_CACHE_TTL_MS
    ) {
      search = { at: now(), asked: 0 };
      searches.set(agent, search);
    }
    const share = search;
    if (unread().length > SEARCH_CHANNELS_ASKED_MAX) {
      share.listed ??= listChannels(workspaceId, agentId);
      await share.listed;
    }
    const reads = new Map<string, Read>();
    await Promise.all(
      channelIds.map(async (id) => {
        const key = `${agent}/${id}`;
        let read = keptRead(key);
        if (read === undefined) {
          if (!reading.has(key)) {
            if (share.asked >= SEARCH_CHANNELS_ASKED_MAX) return;
            share.asked += 1;
          }
          read = await lookup(workspaceId, agentId, id);
        }
        reads.set(id, read);
      }),
    );
    return reads;
  }

  const UNCONFIRMED: StartChannelAnswer = {
    name: null,
    is_private: true,
    unconfirmed: true,
  };

  /** What the viewer is told, and whether it is known that they may be. */
  async function told(
    question: StartChannelQuestion,
    read: Read,
    members: Pick<ChannelMemberCheckable, "cachedMembership">,
  ): Promise<{ answer: StartChannelAnswer; sure: boolean }> {
    if (read === "unknown") return { answer: UNCONFIRMED, sure: false };
    if (!read.isPrivate) {
      return { answer: { name: read.name, is_private: false }, sure: true };
    }
    const withheld = { name: null, is_private: true };
    if (question.viewerUserId === null) return { answer: withheld, sure: true };
    // A store that cannot answer hides the name; the read goes on.
    const membership = await members
      .cachedMembership({
        workspaceId: question.workspaceId,
        agentId: question.agentId,
        channelId: question.channelId,
        userId: question.viewerUserId,
      })
      .catch(() => "unconfirmed" as const);
    return membership === "member"
      ? { answer: { name: read.name, is_private: true }, sure: true }
      : { answer: withheld, sure: membership === "not_member" };
  }

  const membersForOneRead = () => deps.members.forOneRead?.() ?? deps.members;
  const namedBy = (
    members: Pick<ChannelMemberCheckable, "cachedMembership">,
  ): Pick<SessionStartChannels, "named"> => ({
    async named(question) {
      // A DM has no channel name; its id starts with D.
      if (question.channelId.startsWith("D")) return null;
      const { workspaceId, agentId, channelId } = question;
      const read = await lookup(workspaceId, agentId, channelId);
      return (await told(question, read, members)).answer;
    },
  });

  return {
    ...namedBy(deps.members),
    forOneRead: () => namedBy(membersForOneRead()),

    async namedInSearch(viewer, places) {
      const byAgent = new Map<string, Set<string>>();
      for (const { agentId, channelId } of places) {
        const channels = byAgent.get(agentId) ?? new Set();
        byAgent.set(agentId, channels.add(channelId));
      }
      const reads = new Map(
        await Promise.all(
          [...byAgent].map(
            async ([agentId, ids]) =>
              [
                agentId,
                await searched(viewer.workspaceId, agentId, [...ids]),
              ] as const,
          ),
        ),
      );
      const members = membersForOneRead();
      return Promise.all(
        places.map(async (place) => {
          const read = reads.get(place.agentId)?.get(place.channelId);
          const { answer, sure } = await told(
            { ...viewer, ...place },
            read ?? "unknown",
            members,
          );
          return sure ? answer : UNCONFIRMED;
        }),
      );
    },
  };
}
