import type { SlackStartChannel } from "@werft-ai/contracts";

/** The channel a session or turn started in, and who is looking. */
export type StartChannelQuestion = {
  workspaceId: string;
  agentId: string;
  channelId: string;
  /** The signed-in person; null for a key, which is never a channel member. */
  viewerUserId: string | null;
};

/**
 * `unconfirmed`: Slack did not say what the channel is (it is gone, or Slack
 * did not answer), so it is only held private.
 */
export type StartChannelAnswer = SlackStartChannel & {
  readonly unconfirmed?: true;
};

/**
 * The channel as the viewer may see it. A private channel's name goes only
 * to a member; whatever cannot be confirmed is held private with no name.
 * Null for a place that is not a channel (a DM).
 */
export interface SessionStartChannels {
  named(question: StartChannelQuestion): Promise<StartChannelAnswer | null>;
  /** The Slack bot's name now; null when it is not known in time. */
  botName(question: {
    workspaceId: string;
    agentId: string;
    userId: string;
  }): Promise<string | null>;
}

/** The Slack bot an instruction came from, and the agent it wrote to. */
export type AskingBot = { agentId: string; userId: string };

/** Where a session or turn started, kept apart from the response. */
export type StartPlace = { agentId: string; channelId: string };
