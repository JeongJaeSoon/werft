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
  // a session with no committed checkpoint, a turn whose outcome is unknown
  // runs again as a new turn; target_turn_id, when sent, must name it.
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
export const controlAcceptedResponseSchema = receiptAcceptedResponseSchema;
/**
 * A turn a command would have carried on for its requester (a parked turn
 * going on, an input start_fresh runs again) that a caller limit set since
 * refuses them, as it would refuse an input of theirs now. The command itself
 * was taken.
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
        "Present when the session's parked turn did not go on: a caller limit (`GET /v1/agents/{id}/caller-limits`) set since it parked refuses its requester something the session loads (`dimension`), as it would refuse an input of theirs now. The resume still took effect; the turn's requests end `cancelled` and their answers' receipts fail with that refusal. Absent on a replay.",
    }),
  },
);
export const recoveryDecisionResponseSchema =
  receiptAcceptedResponseSchema.extend({
    refused: carriedTurnRefusalSchema.optional().meta({
      description:
        "Present when `start_fresh` did not run an unknown turn's input again: a caller limit (`GET /v1/agents/{id}/caller-limits`) set since refuses its requester something the session loads (`dimension`), as it would refuse that input now. The decision still took effect; the input's receipt fails with that refusal. Absent on a replay.",
    }),
  });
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
