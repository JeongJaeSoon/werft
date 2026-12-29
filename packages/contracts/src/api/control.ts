import { z } from "zod";

import { CALLER_LIMIT_DIMENSION_VALUES } from "../access-control/agent-caller-limits.ts";
import { revisionSchema, turnIdSchema } from "../shared/index.ts";
import { receiptAcceptedResponseSchema } from "./receipt.ts";
import { admissionStateSchema, terminalTurnStatusSchema } from "./session.ts";

export const RECOVERY_DECISION_VALUES = [
  "abandon",
  "confirm_completed",
  "close",
  "start_fresh",
  "retry_restore",
] as const;

export const interruptSessionRequestSchema = z
  .object({ target_turn_id: turnIdSchema })
  .strict();
export const pauseSessionRequestSchema = z
  .object({
    expected_revision: revisionSchema,
    reason: z.string().min(1).optional(),
  })
  .strict();
export const terminateSessionRequestSchema = z
  .object({
    expected_revision: revisionSchema,
    reason: z.string().min(1).optional(),
    // The admission the caller decided on: a terminate closes a session
    // waiting on recovery, so one that got there unseen is refused.
    expected_admission_state: admissionStateSchema.optional(),
  })
  .strict();
export const closeSessionRequestSchema = pauseSessionRequestSchema;
export const resumeSessionRequestSchema = z
  .object({ expected_revision: revisionSchema })
  .strict();
const recoveryDecisionBase = {
  expected_revision: revisionSchema,
  reason: z.string().min(1),
};
export const recoveryDecisionRequestSchema = z.discriminatedUnion("decision", [
  z
    .object({
      ...recoveryDecisionBase,
      decision: z.literal("abandon"),
      target_turn_id: turnIdSchema,
    })
    .strict(),
  z
    .object({
      ...recoveryDecisionBase,
      decision: z.literal("confirm_completed"),
      target_turn_id: turnIdSchema,
      evidence_ref: z.string().min(1),
    })
    .strict(),
  z.object({ ...recoveryDecisionBase, decision: z.literal("close") }).strict(),
  // Continue a session whose context cannot be restored on a new
  // engine session that does not remember the turns before it. Nothing is
  // restored, the checkpoints so far are retired, and queued input runs. On
  // a session with no committed checkpoint, a turn whose outcome is unknown is
  // left behind, not run again; target_turn_id, when sent, must name it.
  z
    .object({
      ...recoveryDecisionBase,
      decision: z.literal("start_fresh"),
      target_turn_id: turnIdSchema.optional(),
    })
    .strict(),
  // Restore the same checkpoint again on a session its failed restores
  // stopped, once what made them fail is fixed. The
  // failure count starts over and queued input runs.
  z
    .object({ ...recoveryDecisionBase, decision: z.literal("retry_restore") })
    .strict(),
]);
export const restartSessionQuerySchema = z
  .object({
    discard_unsaved: z.enum(["true", "false"]).optional().meta({
      description:
        "`true` gives up work that could not be saved (`durability.checkpoint_pending_reason`): the next worker writes the workspace of the last checkpoint over the folder. Only where there is such a checkpoint; without one, or without this, the folder stays as it is. Tell whoever asks that what was done after the last save may be lost before you send it.",
    }),
  })
  .strict();
// What a restart did at once. The new context itself starts with the
// session's next worker, so nothing here waits on one.
export const restartSessionResponseSchema = z
  .object({
    interrupted: z.boolean().meta({
      description: "A turn was running and was asked to stop.",
    }),
    cancelled_turn_count: z.number().int().nonnegative().meta({
      description: "Queued input that will not be processed.",
    }),
    closed: z.boolean().meta({
      description:
        "The session was a task whose first turn had not started: it was closed instead, and there is nothing to restart.",
    }),
  })
  .strict();
export const controlAcceptedResponseSchema = receiptAcceptedResponseSchema;
/**
 * A turn a command would have carried on for its requester (a parked turn
 * going on) that a caller limit set since refuses them, as it would refuse an
 * input of theirs now. The command itself was taken.
 */
export const carriedTurnRefusalSchema = z
  .object({
    reason_code: z.literal("caller_limited"),
    dimension: z.enum(CALLER_LIMIT_DIMENSION_VALUES),
  })
  .strict();
export const resumeSessionResponseSchema = receiptAcceptedResponseSchema.extend(
  {
    refused: carriedTurnRefusalSchema.optional().meta({
      description:
        "Present when a caller limit set since the session parked refuses its parked turn's requester (`dimension`), as it would an input of theirs now: the resume took effect, the turn did not go on. Absent on a replay.",
    }),
  },
);
export const recoveryDecisionResponseSchema = receiptAcceptedResponseSchema;
// The 202 itself says that a kill undoes nothing the execution already did
// outside; the receipt repeats it once the kill is observed.
export const terminateSessionResponseSchema = receiptAcceptedResponseSchema
  .extend({ external_effects_reverted: z.literal(false) })
  .strict();
// What an interrupt receipt settles with: the terminal the target turn
// actually reached. `no_op` is true when that terminal was not the
// interrupt's doing — the turn had already ended when it was asked, or ended
// on its own first — and false for `interrupted` and for `outcome_unknown`
// reached while it was pending, where nobody can say.
export const interruptReceiptResultSchema = z.object({
  turn_id: turnIdSchema,
  terminal: terminalTurnStatusSchema,
  no_op: z.boolean(),
});
// The receipt result of a recovery decision. `resumable` is false whenever the
// session has no committed checkpoint at all.
export const recoveryDecisionResultSchema = z.object({
  resulting_admission_state: admissionStateSchema,
  checkpoint_revision: revisionSchema.nullable(),
  resumable: z.boolean(),
});
// What a pause settles with once its execution is observed gone: the
// checkpoint the session will be restored from, and the input still waiting
// for it. Queued input is never cancelled by a pause.
export const pauseReceiptResultSchema = z.object({
  resulting_admission_state: z.literal("paused"),
  checkpoint_revision: revisionSchema.nullable(),
  queued_turn_count: z.number().int().nonnegative(),
});
// What a close settles with once the session is closed. checkpoint_revision
// is null only for a session that never ran a turn, or a task its rules
// closed while it waited on a recovery decision with no usable restore point;
// cancelled_turn_count is
// the queued input the close cancelled.
export const closeReceiptResultSchema = z.object({
  resulting_admission_state: z.literal("closed"),
  checkpoint_revision: revisionSchema.nullable(),
  cancelled_turn_count: z.number().int().nonnegative(),
});
// What a resume commits. From `stopped` it is written at acceptance and the
// next worker restores this revision. From `paused` it is written once the
// new worker reports that it restored it. A resume that cancels a pause
// still draining writes the pointer as it stands, which may be none yet.
export const resumeReceiptResultSchema = z.object({
  resulting_admission_state: admissionStateSchema,
  checkpoint_revision: revisionSchema.nullable(),
  queued_turn_count: z.number().int().nonnegative(),
});

export type InterruptSessionRequest = z.infer<
  typeof interruptSessionRequestSchema
>;
export type PauseSessionRequest = z.infer<typeof pauseSessionRequestSchema>;
export type TerminateSessionRequest = z.infer<
  typeof terminateSessionRequestSchema
>;
export type CloseSessionRequest = z.infer<typeof closeSessionRequestSchema>;
export type ResumeSessionRequest = z.infer<typeof resumeSessionRequestSchema>;
export type RecoveryDecisionRequest = z.infer<
  typeof recoveryDecisionRequestSchema
>;
export type ControlAcceptedResponse = z.infer<
  typeof controlAcceptedResponseSchema
>;
export type RestartSessionResponse = z.infer<
  typeof restartSessionResponseSchema
>;
export type CarriedTurnRefusal = z.infer<typeof carriedTurnRefusalSchema>;
export type ResumeSessionResponse = z.infer<typeof resumeSessionResponseSchema>;
export type RecoveryDecisionResponse = z.infer<
  typeof recoveryDecisionResponseSchema
>;
export type TerminateSessionResponse = z.infer<
  typeof terminateSessionResponseSchema
>;
export type InterruptReceiptResult = z.infer<
  typeof interruptReceiptResultSchema
>;
export type RecoveryDecisionResult = z.infer<
  typeof recoveryDecisionResultSchema
>;
export type PauseReceiptResult = z.infer<typeof pauseReceiptResultSchema>;
export type CloseReceiptResult = z.infer<typeof closeReceiptResultSchema>;
export type ResumeReceiptResult = z.infer<typeof resumeReceiptResultSchema>;
