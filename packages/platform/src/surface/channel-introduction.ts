import type {
  ChannelIntroductionPlace,
  ChannelIntroductionSkip,
  ChannelIntroductionState,
} from "./ports/channel-introduction-store.ts";

/**
 * Where a channel a person invited the agent to goes: not introduced (why),
 * awaiting its private channel's approval, or queued. A channel shared with
 * another organization is skipped: its people never agreed to the agent
 * reading what they wrote before it came.
 */
export function channelIntroductionStep(
  place: ChannelIntroductionPlace,
): ChannelIntroductionState | ChannelIntroductionSkip {
  if (place.home) return "home";
  if (place.mode === "off") return "binding_off";
  if (place.listen === "off") return "not_listening";
  if (place.rollout !== "on") return "rollout_not_on";
  if (place.externalShared) return "external_shared";
  if (place.status === "pending_approval") return "awaiting_approval";
  return place.status === "ready" ? "queued" : "not_ready";
}
