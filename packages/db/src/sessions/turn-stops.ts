import {
  type PlatformInterruptReason,
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";

/**
 * Whose work a turn that was taken back says is stopped: the `session`'s, as
 * a person stopped it; the session's too where a wait `woke` the turn, and
 * nothing where a person sent it; its `own` wait's alone; or `none`, as it
 * says nothing the session's own row does not.
 */
type Stops = "session" | "woken" | "own" | "none";

/**
 * Every reason a turn is cancelled with, and those the platform interrupts a
 * running one for. Only what a person did to the session's work stops it: a
 * new reason says here which it is before a turn can end with it.
 */
export const TAKEN_BACK_TURN_STOPS = {
  stop_requested: "session",
  operator_abandoned: "woken",
  // One person's right or wait went, not the session's work.
  permission_revoked: "own",
  requester_disabled: "none",
  own_input_stopped: "none",
  wait_turned_off: "none",
  // The turn that runs its input again says how that went.
  operator_start_fresh: "none",
  // The session is not active after, until a person resumes it, or for good.
  terminated: "none",
  closed: "none",
  agent_deleted: "none",
  source_deleted: "none",
} as const satisfies Record<PlatformInterruptReason, Stops> &
  Record<string, Stops>;

export type CancelledTurnReason = keyof typeof TAKEN_BACK_TURN_STOPS;

/** What a turn is set to as it is cancelled. The one place that says so. */
export const cancelledTurn = (
  terminalReason: CancelledTurnReason,
  endedAt: Date,
) => ({ status: "cancelled" as const, terminalReason, endedAt });

const reasonIn = (stops: Stops, ...more: string[]) =>
  sql`coalesce(t.terminal_reason, '') IN (${sqlLiterals([
    ...Object.entries(TAKEN_BACK_TURN_STOPS)
      .filter(([, value]) => value === stops)
      .map(([reason]) => reason),
    ...more,
  ])})`;

/**
 * Whether the turn `t`, cut off or taken back, stops the wait with the given
 * id. An interrupted turn keeps the engine's word for it, so it does unless
 * the platform alone asked: that leaves no actor on the interrupt's receipt,
 * which also tells a turn that never reached the engine from one a person
 * stopped as early.
 */
export const turnStopsWait = (waitId: SQL) => sql`CASE t.status
  WHEN 'cancelled' THEN ${reasonIn("session")}
    OR (${reasonIn("woken")} AND t.requester_auth ->> 'method' = 'wait')
    OR (${reasonIn("own")} AND t.requester_auth ->> 'wait_id' = ${waitId}::text)
  WHEN 'interrupted' THEN NOT ${reasonIn("none")}
    AND (NOT ${reasonIn("own", TURN_INTERRUPTED_BEFORE_INPUT_REASON)}
      OR t.requester_auth ->> 'wait_id' = ${waitId}::text
      OR NOT coalesce((
        SELECT bool_and(r.actor IS NULL) FROM control_intents c
        JOIN receipts r ON r.id = c.receipt_id
        WHERE c.target_turn_id = t.id AND c.kind = 'interrupt'), false))
  ELSE true END`;
