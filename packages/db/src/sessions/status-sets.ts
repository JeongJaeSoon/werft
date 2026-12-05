import {
  type AdmissionState,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";

/**
 * The terminals a worker reached by running the turn: each changed the
 * engine's conversation and possibly the workspace. `outcome_unknown` waits
 * on a recovery decision, and `cancelled` never ran.
 */
export const RAN_TURN_STATUSES: readonly string[] = [
  "completed",
  "failed",
  "interrupted",
] satisfies TurnStatus[];

/**
 * The endings a turn keeps. `outcome_unknown` is left out: an operator's
 * recovery decision rewrites it to completed or cancelled, and until then
 * the turn's input stays blocked.
 */
export const SETTLED_TURN_STATUSES = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
] as const satisfies readonly TurnStatus[];

/** Turns that may still run or wait on a decision: every status not settled. */
export const UNSETTLED_TURN_STATUSES = [
  ...UNFINISHED_TURN_STATUSES,
  "outcome_unknown",
] as const satisfies readonly TurnStatus[];

/** The admissions of a session that is closing or closed. */
export const CLOSING_ADMISSION_STATES = [
  "closing",
  "closed",
] as const satisfies readonly AdmissionState[];
