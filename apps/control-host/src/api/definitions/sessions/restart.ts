import {
  restartSessionQuerySchema,
  restartSessionResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const restartApi = defineApi({
  restartSession: {
    method: "post",
    path: "/v1/sessions/{id}/restart",
    params: sessionIdParamsSchema,
    tag: "Session control",
    summary: "Start a new context on the same session",
    description:
      "Stops the session's work and has its next turn start with no memory of the conversation so far. The workspace stays as it is, uncommitted files included, and so do the session's thread, title, sharing and budget. Nothing is run again: send the next input when you want work done. First the queued input is cancelled (each input's receipt fails with `CONTROL_SUPERSEDED`) and the running turn, if any, is asked to stop, as an interrupt does; open questions and approvals of a parked turn are cancelled. What the session waited for ends with it (`end_reason` `restarted`): GET /v1/sessions/{id}/restarts lists it, to be armed again one by one. Then the session is marked: its worker leaves once the turn has ended and its last checkpoint is committed, and the next worker starts a new engine session without restoring the conversation. It keeps the checkout it finds on the workspace volume, and where the volume is gone it brings back the workspace of the last checkpoint, its untracked files included. So does work that could not be saved (`durability.checkpoint_pending_reason`), unless `discard_unsaved=true` gives it up: then the workspace of the last checkpoint is written over the checkout, where there is one that can be read. A turn cut off before the restart can no longer be continued. The session's admission state does not change: a `paused` session stays paused and starts the new context when it is resumed. A request with an Idempotency-Key already used for a restart of this session answers what the first one did and marks nothing again. Unlike a recovery decision's `start_fresh`, this is the call of whoever may control the session, on a session that takes work.",
    scope: "control",
    query: restartSessionQuerySchema,
    success: {
      status: 200,
      schema: restartSessionResponseSchema,
      description:
        "The work was stopped and the session marked. `closed: true` means the session was a task whose first turn had not started and was closed instead.",
      example: { interrupted: true, cancelled_turn_count: 2, closed: false },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: {
      409: ["SESSION_CLOSED", "RECOVERY_REQUIRED", "IDEMPOTENCY_CONFLICT"],
    },
    errorNotes: {
      RECOVERY_REQUIRED:
        "The session waits on a recovery decision, or is stopped with no checkpoint to resume from: `POST /v1/sessions/{id}/recovery-decisions` with `start_fresh` is the way on.",
      IDEMPOTENCY_CONFLICT:
        "Here: the key was used for a stop of this session, not a restart. Nothing was stopped or marked; send the restart under a new key.",
    },
  },
});
