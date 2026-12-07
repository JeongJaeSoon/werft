import { z } from "zod";

/**
 * An agent's one-to-one conversations: off, neither the web console nor a
 * Slack DM takes a new message to it.
 */
export const agentDmSettingsSchema = z
  .object({ dm_enabled: z.boolean() })
  .strict();

export type AgentDmSettings = z.infer<typeof agentDmSettingsSchema>;
