import {
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_PERMISSION_REVOKED_REASON,
  TURN_SOURCE_DELETED_REASON,
} from "@werft-ai/contracts";
import type { ErrorCode } from "@werft-ai/contracts/errors";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { permissionGrants, turnContinuations, turns } from "../schema.ts";
import { settleCancelledTurns } from "./cancelled-turns.ts";
import { type CancelledTurnReason, cancelledFor } from "./turn-stops.ts";

/** The platform's own stop of a session's work, as its errors name it. */
export type StopBy =
  | "execution revocation"
  | "source deletion"
  | "emergency stop"
  | "agent deletion"
  | "hiding of its conversation"
  | "the end of the work another agent handed on";

type Cancellation = {
  terminalReason: CancelledTurnReason;
  error: { code: ErrorCode; message: string };
  /**
   * A turn that would have carried a park on never ran: its group opens again
   * with the answers it holds, for the next resume to carry on. Unset, they
   * go with the turn.
   */
  reopensPark?: true;
};

/** The reason a stop's turns are cancelled with, where it is not `terminated`. */
const STOP_REASONS: Partial<Record<StopBy, CancelledTurnReason>> = {
  "agent deletion": TURN_AGENT_DELETED_REASON,
  "hiding of its conversation": TURN_CONVERSATION_HIDDEN_REASON,
  "source deletion": TURN_SOURCE_DELETED_REASON,
};

/** How a stop of the platform's cancels what the session had waiting. */
export const stoppedBy = (by: StopBy): Cancellation => ({
  terminalReason: STOP_REASONS[by] ?? "terminated",
  error: {
    code: by === "source deletion" ? "SOURCE_DELETED" : "SESSION_STOPPED",
    message: `input cancelled by ${by} before it ran`,
  },
  reopensPark: true,
});

/** The same of the one turn whose requester may no longer use the agent. */
export const revokedTurn = (
  turnId: number,
): Cancellation & { turnId: number } => ({
  turnId,
  terminalReason: TURN_PERMISSION_REVOKED_REASON,
  error: {
    code: "FORBIDDEN",
    message: "input cancelled by permission revocation before it ran",
  },
  reopensPark: true,
});

/** The turn that was asked, and those that go on with it. */
export const askedAsTurn = (sequence: number) =>
  sql`coalesce(${turns.askedSequence}, ${turns.sequence}) = ${sequence}`;

/**
 * Queued input that will never run: its turns end as cancelled, its queue rows
 * go, and whoever submitted it learns so through the receipt. Every queued
 * turn of the session, unless narrowed.
 */
export async function cancelQueuedInput(
  tx: Database,
  input: Cancellation & {
    sessionId: string;
    now: Date;
    /** Only this turn. */
    turnId?: number;
    /**
     * A stop's cut: input only, no turn that carries on a parked one (the
     * platform's).
     */
    inputOnly?: boolean;
    /** Only the turns this user asked for. */
    requestedBy?: string;
    /** With `requestedBy`: leaves a turn that took another's post in too. */
    alone?: true;
    /** Only the turns this wait woke. */
    wokenBy?: string;
    /** Only this turn, and those that go on with it. */
    askedAs?: number;
  },
) {
  const cancelled = await tx
    .update(turns)
    .set({
      status: "cancelled",
      endedAt: input.now,
      terminalReason: cancelledFor(input.terminalReason),
    })
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        eq(turns.status, "queued"),
        input.turnId === undefined ? undefined : eq(turns.id, input.turnId),
        input.inputOnly
          ? sql`NOT EXISTS (SELECT 1 FROM ${turnContinuations} c WHERE c.turn_id = ${turns.id})`
          : undefined,
        input.requestedBy === undefined
          ? undefined
          : and(
              eq(turns.requesterKind, "user"),
              eq(turns.requesterId, input.requestedBy),
              input.alone &&
                sql`NOT EXISTS (SELECT 1 FROM conversation_inputs i
                  WHERE i.turn_id = ${turns.id} AND NOT
                    (i.requester_kind = 'user' AND i.requester_id = ${input.requestedBy}))`,
            ),
        input.wokenBy === undefined
          ? undefined
          : sql`${turns.requesterAuth} ->> 'method' = 'wait'
              AND ${turns.requesterAuth} ->> 'wait_id' = ${input.wokenBy}`,
        input.askedAs === undefined ? undefined : askedAsTurn(input.askedAs),
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  if (input.reopensPark && cancelled.length > 0) {
    const ids = cancelled.map((turn) => turn.id);
    await tx
      .delete(permissionGrants)
      .where(inArray(permissionGrants.turnId, ids));
    await tx
      .delete(turnContinuations)
      .where(inArray(turnContinuations.turnId, ids));
  }
  await settleCancelledTurns(tx, { ...input, cancelled });
  return cancelled;
}
