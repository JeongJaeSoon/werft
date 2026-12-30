import { z } from "zod";
import { WORKER_CHANGE_REASON } from "../api/neutral-event.ts";
import { timestampSchema, turnIdSchema } from "../shared/ids.ts";
import { checkpointBlockReasonSchema } from "./checkpoint-block-reason.ts";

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
  // With `stop_background`: a person stopped that work. A field of its own, as
  // a worker older than it refuses a new `stop_background_for`; that one drops
  // this and stops as for a seat handover.
  stopped_by_person: z.literal(true).optional(),
  // Capture once more and go even when that fails too, naming the turn on the
  // release (`unsaved`). A worker that does not know it stays, as before.
  leave_unsaved: z.literal(true).optional(),
  // Idle, it may stay till then: the session waits for something soon.
  hold_until: timestampSchema.optional(),
};

/**
 * In the release of a worker told to `leave_unsaved`: the last turn that
 * ran, which no checkpoint covers, and why. The session then goes on from
 * its last checkpoint instead of waiting for a recovery decision.
 */
export const unsavedTurnSchema = z
  .object({ turn_id: turnIdSchema, reason: checkpointBlockReasonSchema })
  .strict();
