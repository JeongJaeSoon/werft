import type {
  BindingListen,
  BindingMode,
  ConversationRollout,
  SurfaceBindingStatus,
} from "@werft-ai/contracts";

/**
 * Where a channel's one introduction stands. Its row is written before any
 * model is asked, so a channel a person invited the agent to is introduced
 * once, whatever is sent again: `awaiting_approval` while its private channel
 * waits for one of the agent's admins, then `queued` for its turn.
 */
export const CHANNEL_INTRODUCTION_STATES = [
  "awaiting_approval",
  "queued",
] as const;
export type ChannelIntroductionState =
  (typeof CHANNEL_INTRODUCTION_STATES)[number];

/** Why a channel is not introduced now; nothing is written for it. */
export type ChannelIntroductionSkip =
  | "home"
  | "binding_off"
  | "not_listening"
  | "rollout_not_on"
  | "external_shared"
  | "not_ready";

/** What is read of the channel's live binding and its agent for the step. */
export type ChannelIntroductionPlace = {
  home: boolean;
  mode: BindingMode;
  listen: BindingListen;
  externalShared: boolean;
  status: SurfaceBindingStatus;
  rollout: ConversationRollout;
};

export type ChannelIntroductionStore = {
  /**
   * After a person invited the agent's bot to the channel: writes the
   * channel's introduction at the step its binding and agent allow now.
   * `introduced_before` when the channel has one, whatever its state;
   * `no_binding` when the channel has no live binding.
   */
  claim(input: {
    installationId: string;
    channelId: string;
    inviterSlackUserId: string;
  }): Promise<
    | ChannelIntroductionState
    | ChannelIntroductionSkip
    | "introduced_before"
    | "no_binding"
  >;
  /**
   * After one of the agent's admins approved the private channel: an
   * introduction awaiting that approval is queued, or removed when the
   * channel is no longer one to introduce, so a later invite may write it
   * again. `none` when no introduction awaits it.
   */
  approved(
    installationId: string,
    channelId: string,
  ): Promise<ChannelIntroductionState | ChannelIntroductionSkip | "none">;
};
