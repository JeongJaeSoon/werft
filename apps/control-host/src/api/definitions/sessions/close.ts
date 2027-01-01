import {
  closeSessionRequestSchema,
  receiptAcceptedResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { ACCEPTED_RECEIPT, CONFLICTS } from "../shared.ts";

export const closeApi = defineApi({
  closeSession: {
    method: "post",
    path: "/v1/sessions/{id}/close",
    params: sessionIdParamsSchema,
    tag: "Session control",
    summary: "Finish the session: drain, checkpoint, close for good",
    description:
      "Ends a session whose work is done. Unlike terminate, nothing is killed: the running turn finishes, its checkpoint commits, and the session ends `closed`, which nothing reopens. Unlike a recovery close (`POST /v1/sessions/{id}/recovery-decisions`, `decision: close`), it is the owner's call on a healthy session, needs `sessions:control` rather than `sessions:recover`, and its receipt operation is `close` rather than `recovery_decision`. [The API guide](https://jeongjaesoon.github.io/werft/en/reference/api-guide/#ending-a-session-close-terminate-and-recovery-close) compares the three.\n\n- **`active` with a live worker:** the worker drains as for a pause and the session goes `closing`. The receipt stays `accepted` until the execution is observed gone; then the session is `closed` and the receipt `succeeded`, however the execution went: a turn it was lost in ends `outcome_unknown` and is not run again. A drain over 60 seconds shows `attention.code: CLOSE_BLOCKED` with the reason; nothing is killed for it. An open question or approval holds the close until it is answered or the turn interrupted. A terminate overtakes it (`CONTROL_SUPERSEDED`).\n- **`active` with no live worker, `paused`, or a `stopped` session that can be resumed:** closed in this request. With an execution still bound the receipt is `accepted` until it is observed gone; otherwise `succeeded` in the response.\n\nQueued input is cancelled in the transaction that closes the session (each input's receipt fails with `SESSION_CLOSED`). What the session pushed and its pull requests stay as they are. The receipt result is `{resulting_admission_state, checkpoint_revision, cancelled_turn_count}`. The stream carries a `status` event for `closing` and for `closed`, and a `system` event `{subtype: session_closed, closed_by: close, close_receipt_id, checkpoint_revision, cancelled_turn_count}`. A caller closing its own session from inside a turn must not wait on the receipt: the drain waits for that turn to end. After the close, messages and controls answer `409 SESSION_CLOSED`.",
    scope: "control",
    body: closeSessionRequestSchema,
    requestExample: { expected_revision: 7, reason: "Work is done" },
    success: {
      status: 202,
      schema: named("ReceiptAcceptedResponse", receiptAcceptedResponseSchema),
      description:
        "The close is stored (`accepted`), or the session had nothing to wait on and is `closed` already (`succeeded`).",
      example: ACCEPTED_RECEIPT,
    },
    // 422: a legacy pod binding, as for terminate.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: [
        "IDEMPOTENCY_CONFLICT",
        "REVISION_CONFLICT",
        "SESSION_PAUSED",
        "SESSION_RESUMING",
        "SESSION_STOPPED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "RECOVERY_REQUIRED",
        "CHECKPOINT_UNAVAILABLE",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Checked before the admission state, but after `closed`: a closed session answers `SESSION_CLOSED` whatever the revision.",
      SESSION_PAUSED: "The session is pausing; close it once it is paused.",
      SESSION_STOPPED:
        "The platform is stopping the session; close it once it is `stopped`.",
      RECOVERY_REQUIRED:
        "The session is `recovery_required`, or `stopped` and cannot be resumed; end it with a recovery close instead.",
      CHECKPOINT_UNAVAILABLE:
        "No live worker can drain and no trusted checkpoint covers the last turn that ran; terminate instead.",
      UNSUPPORTED_CAPABILITY: "The session runs on a legacy pod binding.",
    },
  },
});
