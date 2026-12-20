import type { ConversationRollout } from "@werft-ai/contracts";

/**
 * How long a new agent's conversation layer only listens (`shadow`) before
 * it takes part (`on`), counted from when the first channel a person invited
 * it to could be heard: the invite, or a private channel's approval.
 */
export const SHADOW_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Where an agent stands on the shadow day it gets by itself: `awaits_invite`
 * while it is `off` and no person chose its switch yet, `listening` once that
 * invite put it in `shadow`, null for a switch a person chose (or an agent
 * from before the day existed).
 */
export type ShadowDay = "awaits_invite" | "listening" | null;

export function shadowDayOf(agent: {
  rollout: ConversationRollout;
  awaitsInvite: boolean;
  since: Date | null;
}): ShadowDay {
  if (agent.rollout === "off" && agent.awaitsInvite) return "awaits_invite";
  if (agent.rollout === "shadow" && agent.since !== null) return "listening";
  return null;
}

/** Whether a shadow day begun at `since` is over at `now`. */
export function shadowDayOver(since: Date, now: Date): boolean {
  return now.getTime() - since.getTime() >= SHADOW_DAY_MS;
}
