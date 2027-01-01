import {
  interruptSessionRequestSchema,
  receiptAcceptedResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { ACCEPTED_RECEIPT, CONFLICTS } from "../shared.ts";

export const interruptApi = defineApi({
  interruptSession: {
    method: "post",
    path: "/v1/sessions/{id}/interrupt",
    params: sessionIdParamsSchema,
    tag: "Session control",
    summary: "Interrupt the targeted turn only",
    description:
      "Asks the worker to stop turn `target_turn_id` while it runs; the session's admission state and its other turns are left alone. Whoever may send the session a message may ask it, though they may not control the session (`controllable` false on its detail). The event stream shows a `status` event with phase `interrupting` when the worker takes the request and `engine_stopped` when the engine has stopped the turn; the turn reads `interrupted` once its checkpoint commits. If the turn has not ended 60 seconds after acceptance, its execution is killed.\n\nThe session then rests until a person sends a message; one stopped with an API key goes on with the next message of the same key too. The stopped turn never runs again by itself, though its worker is lost or the server restarts. Input no person sent starts no turn of its own, whether it came before the interrupt or after: its turn ends `cancelled` (`terminal_reason: taken_along`) and its receipt `failed`, and its text goes to the agent as material with the next message. Work the session handed to other agents and still under way ends with it; an answer that had come back is kept as such input, and the model is told which work was not finished. What a person had queued goes on at once. An interrupt by someone who may not control the session stops that turn alone, and the session does not rest: only a wait that turn set, and the answer to work it handed on, stay until they, whoever asked for the turn, or someone who may control the session sends a message. A routine's runs are not held, and end no rest.\n\nAccepted while the turn runs: the receipt settles when the turn ends, with a result of `{turn_id, terminal, no_op}`. A new request for a turn that has already ended answers `receipt_status: succeeded` at once, and its receipt says `no_op: true` with the terminal the turn reached on its own: the interrupt did nothing. While work that turn left running goes on (`background_work` on the session's detail), the interrupt stops that work instead, on the same terms: its receipt is `accepted`, and settles with `no_op: false` once none of it runs, or as `unknown` when that was not seen in time; the session keeps its context. An interrupt accepted while the turn ran is `no_op: true` too when the turn got to another terminal first; when the turn's outcome is unknown, so is the receipt (`status: unknown`, `no_op: false`). A replayed Idempotency-Key answers the receipt's current status instead.",
    scope: "control",
    body: interruptSessionRequestSchema,
    requestExample: { target_turn_id: "2" },
    success: {
      status: 202,
      schema: named("ReceiptAcceptedResponse", receiptAcceptedResponseSchema),
      description:
        "The interrupt is stored (`accepted`), or the turn had already ended with nothing left running (`succeeded`, `no_op: true` on the receipt).",
      example: ACCEPTED_RECEIPT,
    },
    // 422: a turn running on the legacy pod binding, which no worker polls
    // control for.
    errors: [...CONFLICTS, 413, 422, 503],
    errorCodes: {
      409: ["IDEMPOTENCY_CONFLICT", "TURN_NOT_STARTED"],
    },
    errorNotes: {
      NOT_FOUND: "Also when `target_turn_id` names no turn of the session.",
      UNSUPPORTED_CAPABILITY:
        "The turn runs on a legacy pod binding, which no worker polls for control.",
      BACKEND_UNAVAILABLE:
        "Also for a parked turn while the session's workspace is being reclaimed: nothing is recorded, and the same request goes through once the reclaim settles; `Retry-After` is 10.",
    },
  },
});
