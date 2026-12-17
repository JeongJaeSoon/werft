import type {
  ChannelIntroductionPlace,
  ChannelIntroductionSkip,
  ChannelIntroductionState,
} from "./ports/channel-introduction-store.ts";

/**
 * Where a channel a person invited the agent to goes: not introduced (why),
 * awaiting its private channel's approval, or queued. Whether a guest or a
 * person of another organization is in it is asked only when its turn comes:
 * the channel's member list is not read yet when the bot is invited.
 */
export function channelIntroductionStep(
  place: ChannelIntroductionPlace,
): ChannelIntroductionState | ChannelIntroductionSkip {
  if (place.home) return "home";
  if (place.mode === "off") return "binding_off";
  if (place.listen === "off") return "not_listening";
  if (place.rollout !== "on") return "rollout_not_on";
  if (place.status === "pending_approval") return "awaiting_approval";
  return place.status === "ready" ? "queued" : "not_ready";
}
