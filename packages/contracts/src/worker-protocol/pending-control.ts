import { z } from "zod";
import {
  requestIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";
import { BOUNDARY_STOP_REASON_VALUES } from "./turn-reasons.ts";

// `park` is a pause the platform asked for because the turn's requests went
// unanswered: unlike `pause` it does not wait for the turn to end. The worker
// cancels the open callbacks, interrupts the turn, finalizes it interrupted
// with TURN_INPUT_WAIT_PARKED_REASON and its checkpoint, and releases with
// `pause_control_id: control_id`; or it declines (parkDeclinedRequest) before
// it touches the turn. Only a server that parks sends it, and a worker older
// than the kind refuses the whole response, so workers deploy first.
// `boundary_stop` asks the turn it names to stop before its next tool, for
// `reason`: the open model request is finished, never cut, and a turn that
// ends first is left as it ended. Sent only to a worker that announced it.
export const controlIntentSchema = z.object({
  control_id: z.string().min(1),
  kind: z.enum(["interrupt", "pause", "park", "boundary_stop"]),
  target_turn_id: turnIdSchema.nullable(),
  issued_at: timestampSchema,
  reason: z.enum(BOUNDARY_STOP_REASON_VALUES).optional(),
});

// An open request the platform cancelled while its turn runs on: the worker
// denies the callback with `message`. Handed out again until the worker
// settles it; a worker that does not read it holds the callback until it
// expires.
export const cancelledRequestSchema = z.object({
  request_id: requestIdSchema,
  message: z.string(),
});
