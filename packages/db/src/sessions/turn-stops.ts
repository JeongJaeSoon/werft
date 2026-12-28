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
  request_denied: "session",
  code_channel_archived: "session",
  operator_abandoned: "woken",
  // One person's right or wait went, not the session's work.
  permission_revoked: "own",
  requester_disabled: "none",
  own_input_stopped: "none",
  wait_turned_off: "none",
  // The turn that took it along says how it goes (taken-along.ts).
  taken_along: "none",
  // A person chose to go on without it: the turns after say how that goes.
  operator_start_fresh: "none",
  // The session is not active after, until a person resumes it, or for good.
  terminated: "none",
  closed: "none",
  agent_deleted: "none",
  // Its waits are taken back with it.
  conversation_hidden: "none",
  source_deleted: "none",
} as const satisfies Record<PlatformInterruptReason, Stops> &
  Record<string, Stops>;

export type CancelledTurnReason = keyof typeof TAKEN_BACK_TURN_STOPS;

/** The reason every write that cancels a turn takes it from: one decided. */
export const cancelledFor = (reason: CancelledTurnReason) => reason;

const reasonIn = (stops: Stops) =>
  sql`coalesce(t.terminal_reason, '') IN (${sqlLiterals(
    Object.entries(TAKEN_BACK_TURN_STOPS)
      .filter(([, value]) => value === stops)
      .map(([reason]) => reason),
  )})`;

/**
 * Whether the turn `t`, cut off or taken back, stops the wait with the given
 * id. An interrupted turn keeps the engine's word for it, so it does unless
 * the platform alone asked. The platform asks only where nothing has yet, so
 * a second interrupt is a person's. No actor on the one there is says it is
 * the platform's, of a turn that ended before the engine had it.
 */
export const turnStopsWait = (waitId: SQL) => sql`CASE t.status
  WHEN 'cancelled' THEN ${reasonIn("session")}
    OR (${reasonIn("woken")} AND t.requester_auth ->> 'method' = 'wait')
    OR (${reasonIn("own")} AND t.requester_auth ->> 'wait_id' = ${waitId}::text)
  WHEN 'interrupted' THEN (
      SELECT count(*) > 1 FROM control_intents c
      WHERE c.target_turn_id = t.id AND c.kind = 'interrupt')
    OR NOT (${reasonIn("none")}
      OR (t.requester_auth ->> 'wait_id' IS DISTINCT FROM ${waitId}::text
        AND (${reasonIn("own")}
          OR (coalesce(t.terminal_reason, '') = ${TURN_INTERRUPTED_BEFORE_INPUT_REASON}
            AND EXISTS (
              SELECT 1 FROM control_intents c
              JOIN receipts r ON r.id = c.receipt_id
              WHERE c.target_turn_id = t.id AND c.kind = 'interrupt'
                AND r.actor IS NULL)))))
  ELSE true END`;
