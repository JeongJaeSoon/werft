import {
  reenableWorkspaceResponseSchema,
  workspaceEmergencyStopRequestSchema,
  workspaceEmergencyStopResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

export const workspaceEmergencyStopApi = defineApi({
  emergencyStopWorkspace: {
    method: "post",
    path: "/v1/workspaces/{id}/emergency-stop",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Stop all of the workspace's work at once (owner)",
    description:
      "Turns the workspace's `kill_switch` setting on, with the `reason` (required; empty or blank answers 400) kept in the receipt. In the same transaction every open task session of the workspace, whatever its agent, is stopped as an emergency stop of one agent stops its own (POST /v1/agents/{id}/emergency-stop): its running turn ends `failed` with `terminal_reason` `emergency_stopped`, its queued input is cancelled, its worker is fenced out at once, and one with a committed checkpoint is paused with `pause_reason` `emergency_stopped`. Every approval and question those sessions wait on is cancelled as that stop cancels them, with `reason_code: workspace_emergency_stopped` in place of `agent_emergency_stopped`, every conversation turn of the workspace ends without a decision, and every post not yet sent is cancelled. While the stop holds, each refusal carries `details.reason_code` `workspace_stopped`: no new session starts, on the web, the API or Slack (409 `AGENT_NOT_RUNNABLE`, with a failed `create_session` receipt); no session takes a message, a resume or a `start_fresh` or `retry_restore` recovery decision (403 FORBIDDEN, with a failed receipt of that operation); no conversation turn starts; and the egress authorizer answers no call of the workspace's sessions (403 FORBIDDEN to the worker, with one `refuse_egress` receipt per attempt). A call already streaming is cut when the egress proxy next asks, within 30 seconds. Nothing goes on by itself once the workspace is on again (POST /v1/workspaces/{id}/reenable): a paused session resumes only when a person resumes it, and its cut-off turn goes on only from its [Continue]. The answer is the counts of sessions, turns and posts stopped. A workspace stopped already answers 409 REVISION_CONFLICT. Owners of the workspace, signed in; API keys are refused. Writes an `emergency_stop_workspace` receipt with the reason, the counts and `cancelled_requests`. The current value is `workspace.settings.kill_switch` in GET /v1/auth/me.",
    auth: "session",
    body: workspaceEmergencyStopRequestSchema,
    requestExample: { reason: "A credential of the workspace may have leaked" },
    success: {
      status: 200,
      schema: workspaceEmergencyStopResponseSchema,
      description: "What the stop ended.",
      example: {
        workspace_id: "019a0000-0000-7000-8000-0000000000a1",
        stopped: { sessions: 4, turns: 5, posts: 1 },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  reenableWorkspace: {
    method: "post",
    path: "/v1/workspaces/{id}/reenable",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Turn an emergency-stopped workspace on again (owner)",
    description:
      "Turns the workspace's `kill_switch` setting off: it starts sessions and conversation turns again, its sessions take input, and the egress authorizer answers their calls. The `reason` is required (empty or blank answers 400). Sessions the stop paused stay paused: each goes on only when a person resumes it, and its cut-off turn only from its [Continue]. What the stop cancelled stays cancelled. A workspace no stop holds answers 200 with a null `receipt_id` and nothing written, so a second call changes nothing. Owners of the workspace, signed in; API keys are refused. Writes a `reenable_workspace` receipt with the reason and `emergency_stop_receipt_id`, the receipt of the stop it ended.",
    auth: "session",
    body: workspaceEmergencyStopRequestSchema,
    requestExample: { reason: "The credential was rotated" },
    success: {
      status: 200,
      schema: reenableWorkspaceResponseSchema,
      description:
        "The workspace, on again; `receipt_id` is null when it was not stopped.",
      example: {
        workspace_id: "019a0000-0000-7000-8000-0000000000a1",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
