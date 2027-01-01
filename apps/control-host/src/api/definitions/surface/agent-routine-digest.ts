import {
  agentIdParamsSchema,
  agentRoutineDigestRequestSchema,
  agentRoutineDigestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const agentRoutineDigestApi = defineApi({
  getAgentRoutineDigest: {
    method: "get",
    path: "/v1/agents/{id}/routine-digest",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's overnight digest setting",
    description:
      "Whether the agent posts one digest of its overnight routine runs in each Slack channel they report to, and the hours it covers on the clocks of `time_zone`. Off by default, from 20:00 to 09:00; `time_zone` is null until someone saves one. Whoever reads the agent's settings (`agent.settings_read`); anyone else is 403. An id that is no agent of this workspace, or a deleted one, is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: agentRoutineDigestSchema,
      description: "The setting.",
      example: {
        enabled: false,
        starts_at: "20:00",
        ends_at: "09:00",
        time_zone: null,
      },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentRoutineDigest: {
    method: "put",
    path: "/v1/agents/{id}/routine-digest",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Set the agent's overnight digest",
    description:
      "Changes the values sent and leaves the others as they are; it makes no new settings version. The first save that turns it on needs a `time_zone`. The digest goes up at `ends_at`, and never later than noon that day, or 3 hours after an `ends_at` past noon. None goes up when nothing ran, when only one run finished, or where a guest or another organization reads the channel, and a run whose session not everyone in the channel may read is left out of it. Hours that ended before the change get none. A `time_zone` not known here, or none in the change and none saved, is 400 `bad_time_zone`, and hours that start and end at the same time are 400. A change writes a `set_agent_routine_digest` receipt with the values that changed in `digest_before` and `digest_after`; saving what is already stored writes none. Whoever may change the agent's routines, signed in; anyone else and API keys are 403, refused before the body is read.",
    auth: "session",
    body: agentRoutineDigestRequestSchema,
    requestExample: {
      enabled: true,
      starts_at: "20:00",
      ends_at: "09:00",
      time_zone: "Asia/Seoul",
    },
    success: {
      status: 200,
      schema: agentRoutineDigestSchema,
      description: "Saved; the setting as it is now.",
      example: {
        enabled: true,
        starts_at: "20:00",
        ends_at: "09:00",
        time_zone: "Asia/Seoul",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
