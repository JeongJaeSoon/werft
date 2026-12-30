import {
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import type { EgressPurpose } from "@werft-ai/platform";
import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { controlIntents, turns } from "../schema.ts";

/**
 * What the egress check reads of the turn an attempt was handed last (its
 * highest sequence): null before its first. `stopAccepted` is an interrupt
 * of it accepted at all, settled or not: one is accepted only while the turn
 * is open or has left work running, so it is a person's stop even when the
 * turn's worker went on to finalize it some other way, or could not stop that
 * work in time.
 */
export type LastHandedTurn = {
  status: string;
  terminalReason: string | null;
  stopAccepted: boolean;
  /** Its number in the session, the public `turn_id`. */
  sequence?: number;
} | null;

/**
 * The last turn `attemptId` was handed, as one scalar subquery: read in the
 * statement that reads the attempt's fence, so both come from one snapshot.
 * The attempt's own index walks its turns from the newest; the intent check
 * reads the index of interrupts by turn. With `startedBy`, the last one
 * started by then.
 */
export function lastHandedTurn(
  sessionId: AnyColumn | string,
  attemptId: AnyColumn | string,
  startedBy?: SQL,
): SQL<LastHandedTurn> {
  // Aliased: drizzle leaves a column unqualified in a one-table statement,
  // where `id` would then name the nearest table's.
  return sql<LastHandedTurn>`(
    SELECT json_build_object(
      'sequence', last_turn.sequence,
      'status', last_turn.status,
      'terminal_reason', last_turn.terminal_reason,
      'stop_accepted', EXISTS (
        SELECT 1 FROM ${controlIntents} stop
        WHERE stop.target_turn_id = last_turn.id
          AND stop.kind = 'interrupt'))
    FROM ${turns} last_turn
    WHERE last_turn.session_id = ${sessionId}
      AND last_turn.attempt_id = ${attemptId}
      ${startedBy === undefined ? sql`` : sql`AND last_turn.started_at <= ${startedBy}`}
    ORDER BY last_turn.sequence DESC
    LIMIT 1)`.mapWith(parseLastHandedTurn);
}

/**
 * Null only for no turn at all. A row read but not understood is no turn
 * known to be unstopped: it comes back with an empty status, which the
 * check refuses.
 */
export function parseLastHandedTurn(value: unknown): LastHandedTurn {
  if (value === null || value === undefined) return null;
  const row = typeof value === "string" ? JSON.parse(value) : value;
  const { sequence, status, terminal_reason, stop_accepted } = (
    typeof row === "object" && row !== null ? row : {}
  ) as Record<string, unknown>;
  return {
    status: typeof status === "string" ? status : "",
    terminalReason:
      typeof terminal_reason === "string" ? terminal_reason : null,
    stopAccepted: stop_accepted === true,
    ...(typeof sequence === "number" ? { sequence } : {}),
  };
}

/**
 * Whether a call of the attempt is refused because a person stopped the
 * turn it was handed last. The proxy's first ask and every regrant of an
 * open exchange come here alike, so an open stream is cut at its next
 * regrant. The object store route is left alone: the stopped turn's
 * checkpoint and transcript go out on it, from the worker process only.
 * A status this check does not know is refused: only one known not to be
 * a stop lets the call out.
 */
export function egressTurnStopped(
  purpose: EgressPurpose | "forward",
  turn: LastHandedTurn,
): boolean {
  if (purpose === "object_store" || turn === null) return false;
  if (turn.stopAccepted) return true;
  switch (turn.status) {
    case "interrupted":
    case "cancelled":
      return true;
    case "failed":
      return (
        turn.terminalReason === TURN_EMERGENCY_STOPPED_REASON ||
        turn.terminalReason === TURN_AGENT_DELETED_REASON ||
        turn.terminalReason === TURN_CONVERSATION_HIDDEN_REASON
      );
    case "queued":
    case "running":
    case "needs_input":
    case "completed":
    case "outcome_unknown":
      return false;
    default:
      return true;
  }
}

const turnOpen = (turn: LastHandedTurn): boolean =>
  turn !== null && OPEN_TURN_STATUSES.includes(turn.status);

/**
 * Whether a call of the attempt is refused: its last turn was stopped, the
 * session is, for good, with a source that was deleted, or the worker is to
 * save and go (`attempts.stop_asked_at`) and none of its turns is open. The
 * object store, which a save goes out on, is left open by the last two.
 * `forward` is a call to an address the workspace allows.
 */
export const egressStopped = (
  purpose: EgressPurpose | "forward",
  of: {
    lastTurn: LastHandedTurn;
    sourceDeletedAt: Date | null;
    stopAskedAt: Date | null;
  },
): boolean =>
  (purpose !== "object_store" &&
    (of.sourceDeletedAt !== null ||
      (of.stopAskedAt !== null && !turnOpen(of.lastTurn)))) ||
  egressTurnStopped(purpose, of.lastTurn);
