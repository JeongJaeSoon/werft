import { type TurnStatus, UNFINISHED_TURN_STATUSES } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";

export { CLOSING_ADMISSION_STATES } from "@werft-ai/contracts";

/**
 * How a turn ends that a start_fresh decision left behind unanswered. Kept in
 * this file, which imports none of the package's, for lists built on load.
 */
export const START_FRESH_REASON = "operator_start_fresh";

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

/**
 * Whether `turn`, whose outcome nobody knew, was left at that as its session
 * went on from its last save (`sessions.unsaved_turn_sequence`): it keeps its
 * status and waits for no one's decision. Read only of an unknown turn.
 */
export const leftUnknown = (turn: '"turns"' | "t" | "wt" | "ot") => {
  const at = sql.raw(turn);
  return sql`coalesce(${at}.sequence <= (SELECT lu.unsaved_turn_sequence
    FROM sessions lu WHERE lu.id = ${at}.session_id), false)`;
};
