/** A channel of one Slack install. */
export type SurfaceGuestPauseChannel = {
  installationId: string;
  channelId: string;
};

/**
 * A channel's agent account as a guest check needs it: whether an admin of
 * the agent turned it on, and when a guest paused it (null while not).
 */
export type SurfaceAgentAccountState = {
  on: boolean;
  guestPausedAt: Date | null;
};

/**
 * The pause a guest puts on a channel's agent account. A pause is written
 * once and ends only when an admin of the agent turns the account on again;
 * guests leaving never end it. Each step tells the channel and the agent's
 * admins once per pause.
 */
export interface SurfaceGuestPauseStore {
  /** The live binding's account; null when the channel has none. */
  agentAccountOf(
    channel: SurfaceGuestPauseChannel,
  ): Promise<SurfaceAgentAccountState | null>;
  /**
   * Pauses an account that is on and not paused, and in the same
   * transaction keeps a receipt and queues the channel's line and a direct
   * message to each admin of the agent with a linked Slack account.
   * `not_on` when it is off, already paused, or the channel has no binding.
   */
  pause(channel: SurfaceGuestPauseChannel): Promise<"paused" | "not_on">;
  /**
   * Tells each admin of the agent, once per pause, that every guest has
   * left the paused channel. The pause stays. `not_paused` when it is not.
   */
  guestsLeft(channel: SurfaceGuestPauseChannel): Promise<"told" | "not_paused">;
}
