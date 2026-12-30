import {
  BEFORE_INPUT_TURN_REASONS,
  CUT_OFF_TURN_REASONS,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { inArray, isNotNull, sql } from "drizzle-orm";
import { turns } from "../schema.ts";

export { CLOSING_ADMISSION_STATES } from "@werft-ai/contracts";

/**
 * How a turn ends that a start_fresh decision left behind unanswered. Kept in
 * this file, which imports the schema alone, for lists built on load.
 */
export const START_FRESH_REASON = "operator_start_fresh";

export const notBeforeInput = sql`coalesce(${turns.terminalReason}, '') NOT IN (${sql.join(
  BEFORE_INPUT_TURN_REASONS.map((reason) => sql`${reason}`),
  sql`, `,
)})`;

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

// Coverage counts the turns that ran (`RAN_TURN_STATUSES`): each changed the
// engine's conversation and possibly the workspace. `outcome_unknown` keeps
// the session in recovery on its own account. `cancelled` is input that never
// ran, or a turn an operator abandoned: resuming from the checkpoint before
// it is what abandon decides, recorded in its audit, not a silent loss —
// counting it would leave start_fresh as the only way past an abandon, since
// no checkpoint ever covers a turn whose outcome was unknown. A turn counts
// only once it was delivered: one the scheduler failed for want of a launch
// never reached an engine. Nor does a cut-off turn (`CUT_OFF_TURN_REASONS`:
// its worker's lost lease, its worker gone, or an emergency stop): the session
// goes on from the checkpoint before it by design, and its notice tells the
// people there so.
// Nor does one that ended before its input reached the engine.
export const turnRan = [
  inArray(turns.status, RAN_TURN_STATUSES),
  isNotNull(turns.deliveryStartedAt),
  sql`coalesce(${turns.terminalReason}, '') NOT IN (${sql.join(
    [...CUT_OFF_TURN_REASONS, ...BEFORE_INPUT_TURN_REASONS].map(
      (reason) => sql`${reason}`,
    ),
    sql`, `,
  )})`,
];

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
