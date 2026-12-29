/** A channel of one Slack install. */
export type SurfaceGuestPauseChannel = {
  installationId: string;
  channelId: string;
};

/**
 * A channel's agent account as a guest check needs it: whether it is on, by
 * the channel's own switch or the agent's "every public channel", and when a
 * guest paused it (null while not).
 */
export type SurfaceAgentAccountState = {
  on: boolean;
  guestPausedAt: Date | null;
};

/**
 * The pause a guest puts on a channel's agent account. A pause is written
 * once and ends only when a manager of the agent turns that channel's account
 * on again; guests leaving never end it. Each step tells the agent's managers
 * once per pause, and the pause itself the channel.
 */
export interface SurfaceGuestPauseStore {
  /** The agent's live install, the newest; null when it has none. */
  installOf(
    workspaceId: string,
    agentId: string,
  ): Promise<{ installationId: string; teamId: string } | null>;
  /** The live binding's account; null when the channel has none. */
  agentAccountOf(
    channel: SurfaceGuestPauseChannel,
  ): Promise<SurfaceAgentAccountState | null>;
  /**
   * Pauses an account that is on and not paused, and in the same
   * transaction keeps a receipt and queues the channel's line and a direct
   * message to each manager of the agent with a linked Slack account.
   * `not_on` when it is off, already paused, or the channel has no binding.
   */
  pause(channel: SurfaceGuestPauseChannel): Promise<"paused" | "not_on">;
  /**
   * Tells each manager of the agent, once per pause, that every guest has
   * left the paused channel. The pause stays. `not_paused` when it is not.
   */
  guestsLeft(channel: SurfaceGuestPauseChannel): Promise<"told" | "not_paused">;
}
