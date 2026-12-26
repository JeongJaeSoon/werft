import { slackScopeSegmentSchema } from "@werft-ai/contracts";
import { z } from "zod";
import { type SlackApiOptions, slackCaller } from "./slack-config-api.ts";

/** What Slack shows of a pull request in a code channel's header. */
export type SlackPullRequestStatus = "open" | "merged" | "closed";

/** `agents.conversations.*` (`code_channels:manage`), and the calls beside it. */
export interface SlackCodeChannelApi {
  /**
   * Opens the code channel of `sessionId`, or answers the one it already has.
   * Slack invites the author of the origin message and, unless asked for a
   * private one, makes the channel private when the origin's is.
   */
  createCodeChannel(
    token: string,
    input: {
      name: string;
      isPrivate: boolean;
      sessionId: string;
      originChannelId: string;
      originMessageTs: string;
    },
  ): Promise<{ channelId: string }>;
  renameCodeChannel(
    token: string,
    input: { channelId: string; name: string },
  ): Promise<void>;
  archiveCodeChannel(token: string, channelId: string): Promise<void>;
  /** Brings a person of the workspace into a channel the app is in. */
  invite(
    token: string,
    input: { channelId: string; userId: string },
  ): Promise<void>;
  /**
   * The channel's tab for a pull request, by its address alone: Slack reads
   * the rest from GitHub, as each person who looks may.
   */
  showPullRequest(
    token: string,
    input: {
      channelId: string;
      url: string;
      viewKey: string;
      status: SlackPullRequestStatus;
    },
  ): Promise<void>;
}

const opened = z.object({ channel_id: slackScopeSegmentSchema });
const done = z.object({});

export function createSlackCodeChannelApi(
  options?: SlackApiOptions,
): SlackCodeChannelApi {
  const call = slackCaller(options);
  return {
    async createCodeChannel(token, input) {
      const answer = await call(
        "agents.conversations.create",
        {
          token,
          body: {
            name: input.name,
            session_id: input.sessionId,
            origin_channel_id: input.originChannelId,
            origin_message_ts: input.originMessageTs,
            ...(input.isPrivate && { is_private: true }),
          },
        },
        opened,
      );
      return { channelId: answer.channel_id };
    },
    // Without a thread it renames the channel's one session, and so the channel.
    async renameCodeChannel(token, { channelId, name }) {
      await call(
        "agents.sessions.rename",
        { token, body: { channel_id: channelId, title: name } },
        done,
      );
    },
    async archiveCodeChannel(token, channelId) {
      await call(
        "agents.conversations.archive",
        { token, body: { channel_id: channelId } },
        done,
      );
    },
    async invite(token, { channelId, userId }) {
      await call(
        "conversations.invite",
        { token, body: { channel: channelId, users: userId } },
        done,
      );
    },
    async showPullRequest(token, { channelId, url, viewKey, status }) {
      await call(
        "agents.conversations.setView",
        {
          token,
          body: {
            channel_id: channelId,
            type: "pull_request",
            view_key: viewKey,
            pr_url: url,
          },
        },
        done,
      );
      await call(
        "agents.conversations.setProperties",
        {
          token,
          body: { channel_id: channelId, code_channel: { pr_status: status } },
        },
        done,
      );
    },
  };
}
