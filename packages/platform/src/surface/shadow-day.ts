import type { ConversationRollout } from "@werft-ai/contracts";

/**
 * How long a new agent only listens to what no one addressed to it before it
 * speaks first, counted from when the first channel a person invited it to
 * could be heard: the invite, or a private channel's approval.
 */
export const SHADOW_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Where an agent stands on its first day: `awaits_invite` until a person
 * invites it to a channel, `listening` for the day after that, null once the
 * day is over (or for an agent from before the day existed). The day holds
 * back only its speaking first: how it answers when called is the rollout's.
 * An older version kept the day in the rollout itself, as a `shadow`, and a
 * day it left behind at `off` is none.
 */
export type ShadowDay = "awaits_invite" | "listening" | null;

export function shadowDayOf(agent: {
  rollout: ConversationRollout;
  awaitsInvite: boolean;
  since: Date | null;
}): ShadowDay {
  if (agent.awaitsInvite && agent.rollout !== "shadow") return "awaits_invite";
  if (agent.since !== null && agent.rollout !== "off") return "listening";
  return null;
}

export function shadowDayOver(since: Date, now: Date): boolean {
  return now.getTime() - since.getTime() >= SHADOW_DAY_MS;
}
