import type { SlackChannelSharing } from "@werft-ai/contracts";

/** What the workspace's admins allow in shared channels. */
export type SharedChannelSwitches = {
  /** Being called there, and posting there. */
  calls: boolean;
  /** Connected tools: MCP servers, API connections and GitHub. */
  tools: boolean;
  /** Posting the files the agent made. */
  files: boolean;
};

/** What an agent's admin turned on in one channel, out of what is allowed. */
export type ChannelSwitches = Omit<SharedChannelSwitches, "calls">;

/**
 * What an agent does in a Slack channel, and the switch that allows it while
 * another organization shares the channel. Null: never there, whoever turned
 * what on.
 */
const SWITCH_OF = {
  call: "calls",
  tools: "tools",
  files: "files",
  /** Hearing posts that do not call it, and speaking up unasked. */
  listen: null,
  /** What it knows from elsewhere: memory, other channels, scheduled work. */
  recall: null,
  /** The agent's own account, or a person's, with a connected tool. */
  own_account: null,
  hand_off: null,
} as const satisfies Record<string, keyof SharedChannelSwitches | null>;
export type SharedChannelUse = keyof typeof SWITCH_OF;

export type SharedChannelRefusal = {
  why: "never" | "workspace_off" | "channel_off";
  /** False while Slack has not said whether the channel is shared. */
  confirmed: boolean;
};

/**
 * Whether sharing with another organization keeps an agent from `use` in a
 * channel: null when it does not, and the person's and the agent's own
 * permissions decide as anywhere. A channel Slack did not tell about
 * (`sharing` null) is taken as shared. The one place that decides it.
 */
export function sharedChannelRefusal(
  use: SharedChannelUse,
  channel: {
    sharing: SlackChannelSharing | null;
    workspace: SharedChannelSwitches;
    channel: ChannelSwitches;
  },
): SharedChannelRefusal | null {
  if (channel.sharing === "internal") return null;
  const confirmed = channel.sharing !== null;
  const needed = SWITCH_OF[use];
  if (needed === null) return { why: "never", confirmed };
  if (!channel.workspace.calls || !channel.workspace[needed]) {
    return { why: "workspace_off", confirmed };
  }
  return needed === "calls" || channel.channel[needed]
    ? null
    : { why: "channel_off", confirmed };
}
