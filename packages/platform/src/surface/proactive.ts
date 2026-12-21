import type { BindingListen, ConversationRollout } from "@werft-ai/contracts";
import { SHADOW_DAY_MS, type ShadowDay } from "./shadow-day.ts";

/**
 * Where an agent's speaking first stands, as a person reads it: `off`,
 * `waiting` for the first channel a person invites it to, `listening` through
 * its first day (until `listeningUntil`), or `on`.
 */
export type ProactiveState =
  | { state: "off" }
  | { state: "waiting" }
  | { state: "listening"; listeningUntil: Date }
  | { state: "on" };

/**
 * Reads the state from the agent's own switch and its conversation layer.
 * The first day lives in the conversation layer alone, so a switch a person
 * set to `off` or `shadow` reads `off` here too.
 */
export function proactiveStateOf(agent: {
  proactiveEnabled: boolean;
  rollout: ConversationRollout;
  shadowDay: ShadowDay;
  since: Date | null;
}): ProactiveState {
  if (!agent.proactiveEnabled) return { state: "off" };
  if (agent.rollout === "on") return { state: "on" };
  if (agent.shadowDay === "awaits_invite") return { state: "waiting" };
  if (agent.shadowDay === "listening" && agent.since !== null) {
    return {
      state: "listening",
      listeningUntil: new Date(agent.since.getTime() + SHADOW_DAY_MS),
    };
  }
  return { state: "off" };
}

/**
 * What a channel hears: its own setting, except that an agent that does not
 * speak first hears mentions alone where the channel would hear every
 * message. `heardListen` in the db package says the same in SQL.
 */
export function effectiveListen(
  listen: BindingListen,
  proactiveEnabled: boolean,
): BindingListen {
  return listen === "free" && !proactiveEnabled ? "mention" : listen;
}
