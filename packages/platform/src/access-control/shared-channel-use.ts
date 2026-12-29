/** What the workspace's owners allow in shared channels. */
export type SharedChannelSwitches = {
  /** Being called there, and posting there. */
  calls: boolean;
  /** Connected tools: MCP servers, API connections and GitHub. */
  tools: boolean;
  /** Posting the files the agent made. */
  files: boolean;
};

/** What an agent's manager turned on in one channel, out of what is allowed. */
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

/**
 * Whether sharing with another organization keeps an agent from `use` in a
 * channel: null when it does not, and the person's and the agent's own
 * permissions decide as anywhere. A channel whose sharing is not known now
 * (`sharing` null: neither `sharingHeard` nor Slack tells) is taken as shared,
 * and what was turned on for who shared it is `unconfirmed`. The one place
 * that decides it.
 */
export function sharedChannelRefusal(
  use: SharedChannelUse,
  channel: {
    sharing: "internal" | "external" | null;
    workspace: SharedChannelSwitches;
    channel: ChannelSwitches;
  },
): "never" | "workspace_off" | "channel_off" | "unconfirmed" | null {
  if (channel.sharing === "internal") return null;
  const needed = SWITCH_OF[use];
  if (needed === null) return "never";
  if (!channel.workspace.calls || !channel.workspace[needed]) {
    return "workspace_off";
  }
  if (needed === "calls") return null;
  if (!channel.channel[needed]) return "channel_off";
  return channel.sharing === null ? "unconfirmed" : null;
}
