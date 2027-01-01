import {
  agentEmergencyStopPreviewSchema,
  agentEmergencyStopRequestSchema,
  agentEmergencyStopResponseSchema,
  agentIdParamsSchema,
  reenableAgentResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

export const agentEmergencyStopApi = defineApi({
  previewAgentEmergencyStop: {
    method: "get",
    path: "/v1/agents/{id}/emergency-stop",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Count what an emergency stop of the agent would stop",
    description:
      "How many of the agent's sessions have not ended (`open_sessions`), and how many of its turns, in sessions and conversations, are under way (`running_turns`), as of this read. The counts cover sessions the caller may not see, since the stop reaches them too, and name none of them. For whoever may stop the agent: owners, the agent's managers and the people in its managing team and additional teams, signed in; anyone else is 403, API keys too. An id that is no agent of this workspace, or a deleted one, is 404. Changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: agentEmergencyStopPreviewSchema,
      description: "The counts now; more may start before the stop.",
      example: {
        agent_id: "019a0000-0000-7000-8000-0000000000b1",
        open_sessions: 6,
        running_turns: 1,
      },
    },
    errors: [401, 403, 404, 503],
  },
  emergencyStopAgent: {
    method: "post",
    path: "/v1/agents/{id}/emergency-stop",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Stop all of the agent's work at once",
    description:
      "The agent goes `paused` and records who stopped it, when and the `reason` (required; empty or blank answers 400). In the same transaction every open task session of the agent, in any channel, DM, web or API session alike, is stopped as an emergency stop of a Slack channel stops its own: its running turn ends `failed` with `terminal_reason` `emergency_stopped`, its queued input is cancelled and its worker is fenced out at once. One with a committed checkpoint is paused with `pause_reason` `emergency_stopped`; one waiting on a recovery decision or a resume keeps its state, its queued input cancelled. Each turn it cut is answered in its Slack threads as a turn a stop of one session ends; no other line is posted. Every approval and question those sessions wait on (a parked one too, answered or not) is cancelled: each settles `cancelled` and gets a failed `answer` receipt with `reason_code: agent_emergency_stopped` (one already answered fails its own receipt instead), never takes an answer again, even once the agent is on, and its Slack card loses its buttons and says the agent's emergency stop cancelled it. Every conversation turn of the agent, running or waiting in the queue, ends without a decision, and every post of the agent not yet sent is cancelled. While the stop holds the agent starts no new session, on the web, the API or Slack (409 `AGENT_NOT_RUNNABLE`), and takes no conversation turn; none of its sessions takes a message, a resume or a `start_fresh` or `retry_restore` recovery decision (403 FORBIDDEN), until it is turned on again (POST /v1/agents/{id}/reenable). A paused session resumes only after that, when a person resumes it; its cut-off turn goes on only from its [Continue] (POST /v1/sessions/{id}/turns/{turn_id}/continue), never by itself. The answer is the counts of sessions, turns and posts stopped: nothing written in the agent's sessions. An agent stopped already answers 409 REVISION_CONFLICT. Owners, the agent's managers and the people in its managing team and additional teams, signed in; API keys are refused. Writes an `emergency_stop_agent` receipt with the reason, the counts and `cancelled_requests`.",
    auth: "session",
    body: agentEmergencyStopRequestSchema,
    requestExample: { reason: "The agent may be leaking a customer's data" },
    success: {
      status: 200,
      schema: agentEmergencyStopResponseSchema,
      description: "What the stop ended.",
      example: {
        agent_id: "019a0000-0000-7000-8000-0000000000b1",
        stopped: { sessions: 2, turns: 3, posts: 1 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  reenableAgent: {
    method: "post",
    path: "/v1/agents/{id}/reenable",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn an emergency-stopped agent on again",
    description:
      "Ends the agent's emergency stop: it is `active` again and starts sessions and conversation turns as before. The `reason` is required (empty or blank answers 400). Sessions the stop paused stay paused: each goes on only when a person resumes it, and its cut-off turn only from its [Continue]. What the stop cancelled stays cancelled. An agent no stop holds answers 200 with a null `receipt_id` and nothing written, so a second call changes nothing. Owners and the agent's managers (`agent.emergency_resume` on the agent), signed in; API keys are refused. Writes a `reenable_agent` receipt with the reason and the stop it ended.",
    auth: "session",
    body: agentEmergencyStopRequestSchema,
    requestExample: { reason: "The leak is closed" },
    success: {
      status: 200,
      schema: reenableAgentResponseSchema,
      description:
        "The agent, on again; `receipt_id` is null when it was not stopped.",
      example: {
        agent_id: "019a0000-0000-7000-8000-0000000000b1",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
