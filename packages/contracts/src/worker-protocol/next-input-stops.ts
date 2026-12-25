import { z } from "zod";
import { WORKER_CHANGE_REASON } from "../api/neutral-event.ts";
import { timestampSchema } from "../shared/ids.ts";

/** What an answer to a poll for input asks its worker to stop, and when to. */
export const nextInputStops = {
  // Nothing more comes to this attempt: release and exit. `reason` says why
  // when it is not its own drain. Optional so older workers still parse it.
  draining: z.boolean().optional(),
  reason: z.enum(["BUDGET_EXCEEDED"]).optional(),
  // Stop the background work, capture, and go; stay when the capture fails. A
  // turn waits for the slot, unless `stop_background_for` says otherwise.
  stop_background: z.literal(true).optional(),
  // A value this worker does not know changes only the words of the stop.
  stop_background_for: z
    .literal(WORKER_CHANGE_REASON)
    .optional()
    .catch(undefined),
  // Capture once more and go even when that fails too, naming the turn on the
  // release (`unsaved`). A worker that does not know it stays, as before.
  leave_unsaved: z.literal(true).optional(),
  // Idle, it may stay till then: the session waits for something soon.
  hold_until: timestampSchema.optional(),
};
