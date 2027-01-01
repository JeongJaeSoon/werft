import {
  pauseSessionRequestSchema,
  receiptAcceptedResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { ACCEPTED_RECEIPT, CONFLICTS } from "../shared.ts";

export const pauseApi = defineApi({
  pauseSession: {
    method: "post",
    path: "/v1/sessions/{id}/pause",
    params: sessionIdParamsSchema,
    tag: "Session control",
    summary: "Drain the current turn, checkpoint, stop the execution",
    description:
      "Pauses an `active` session so it holds no worker: the running turn, if any, is drained, its checkpoint commits and the execution stops. Queued input is kept and runs after a resume. The session goes `pausing` and the receipt stays `accepted` until the execution is observed gone; then the session is `paused` and the receipt `succeeded` with result `{resulting_admission_state, checkpoint_revision, queued_turn_count}`. A session with no execution goes `paused` at once. A drain that takes over 60 seconds shows `attention.code: PAUSE_BLOCKED` with the reason; nothing is killed for it, and terminating is the caller's choice. The receipt fails if the pause cannot commit, a resume cancels it, or a terminate overtakes it. Each step is a `status` event with `admission_state` on the stream.",
    scope: "control",
    body: named("PauseSessionRequest", pauseSessionRequestSchema),
    requestExample: { expected_revision: 7, reason: "Done for the day" },
    success: {
      status: 202,
      schema: named("ReceiptAcceptedResponse", receiptAcceptedResponseSchema),
      description:
        "The pause is stored (`accepted`), or the session had no execution and is `paused` already (`succeeded`).",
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
        "RECOVERY_REQUIRED",
        "SESSION_CLOSING",
        "SESSION_CLOSED",
        "CHECKPOINT_UNAVAILABLE",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Checked before the admission state, so a stale revision answers this even on a session that is already paused.",
      UNSUPPORTED_CAPABILITY: "The session runs on a legacy pod binding.",
      CHECKPOINT_UNAVAILABLE:
        "No live worker can drain the turn and no committed checkpoint covers the last turn; terminate instead.",
    },
  },
});
