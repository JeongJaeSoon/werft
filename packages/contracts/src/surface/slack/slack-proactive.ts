import { z } from "zod";

export const AGENT_PROACTIVE_STATE_VALUES = [
  "off",
  "waiting",
  "listening",
  "on",
] as const;

/** `details.reason_code` of the 409 a turn on is refused with. */
export const AGENT_PROACTIVE_RUNTIME_MISSING = "conversation_runtime_missing";

export const agentProactiveSchema = z
  .object({
    /**
     * `off`: speaks first nowhere. `waiting`: on, until the first channel a
     * person invites it to. `listening`: on, through its first day. `on`.
     */
    state: z.enum(AGENT_PROACTIVE_STATE_VALUES),
    /** When the first day ends; null unless `state` is `listening`. */
    listening_until: z.iso.datetime().nullable(),
    /** The reader may change the setting. */
    can_manage: z.boolean(),
    /**
     * Turning it on also raises the agent's conversation switch to `on`,
     * because a person had set it to `off` or `shadow`.
     */
    switches_mention_path: z.boolean(),
    /** Why it cannot be turned on now, or null. */
    unavailable: z.literal(AGENT_PROACTIVE_RUNTIME_MISSING).nullable(),
  })
  .strict();

export const setAgentProactiveRequestSchema = z
  .object({ enabled: z.boolean() })
  .strict();

export type AgentProactive = z.infer<typeof agentProactiveSchema>;
export type SetAgentProactiveRequest = z.infer<
  typeof setAgentProactiveRequestSchema
>;
