import {
  agentDmSettingsSchema,
  agentIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const dmSettingsApi = defineApi({
  putAgentDmSettings: {
    method: "put",
    path: "/v1/agents/{id}/dm/settings",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn the agent's one-to-one conversations on or off",
    description:
      "Saves on the agent whether people who may use it can talk with it one to one, in the web console's DMs and in Slack DMs alike; it makes no new settings version, applies at once, and the agent's `dm_enabled` reads it. A new agent starts on. Turned off, a Slack DM to the agent starts no turn and its writer is told once a UTC day that the agent is not taking one-to-one conversations; the agent's DM turns not started yet (queued, or waiting to be tried again), a web message's as a Slack DM's, end unanswered as `dm_turned_off`, each of their Slack threads told the same line once and a web message's turn reading `end_reason` `dm_turned_off` in the DM reads; its channel turns go on; a turn a runtime took goes on to its answer, and open work goes on. Turned on, DMs written after it are taken; nothing ended comes back. Each of the agent's live Slack DM bindings takes the same `mode`. A change writes a `set_agent_dm_enabled` receipt with `dm_enabled_before`, `dm_enabled_after`, `cancelled_turns` and `untold_threads` in its result; saving the value already stored writes none. Owners and the agent's managers, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: agentDmSettingsSchema,
    requestExample: { dm_enabled: false },
    success: {
      status: 200,
      schema: agentDmSettingsSchema,
      description: "Saved; the setting as it is now.",
      example: { dm_enabled: false },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
