import { eq, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { CARRIED_BY_BOUNDARY_STOP } from "./boundary-stop.ts";
import { settleCancelledTurns } from "./cancelled-turns.ts";
import { settleStatus } from "./session-events.ts";
import { cancelledFor } from "./turn-stops.ts";

export type GoingOn = {
  id: number;
  sequence: number;
  askedSequence: number | null;
  status: string;
  attemptId: string | null;
  /** A person's answer took it on, not the platform alone. */
  answered: boolean;
};

/**
 * The turn that goes on by itself with the work of the ended turn `sequence`,
 * waiting or at work; null for none. The platform cut that turn for an answer,
 * a slot or a worker that left, or lost it, and the work may have been cut
 * again since. A person's own [Continue] is a word of theirs, and none.
 */
export async function goingOnFrom(
  tx: Database,
  at: { sessionId: string; sequence: number },
): Promise<GoingOn | null> {
  const [row] = rowsOf<{
    id: string;
    sequence: number;
    asked_sequence: number | null;
    status: string;
    attempt_id: string | null;
    answered: boolean;
  }>(
    await tx.execute(sql`
      WITH RECURSIVE run (sequence) AS (
        SELECT ${at.sequence}::int
        UNION
        SELECT later.sequence FROM run
        JOIN turns later ON later.session_id = ${at.sessionId}::uuid
          AND later.sequence > run.sequence
          AND run.sequence::text = CASE
            WHEN later.prepend_skip_reason = 'retry'
              THEN later.prepended_turn::text
            WHEN later.requester_auth #>> '{carried_from,reason}'
                IN ('continuation', ${CARRIED_BY_BOUNDARY_STOP})
              AND later.requester_auth #>> '{carried_from,session_id}' IS NULL
              THEN later.requester_auth #>> '{carried_from,turn}' END)
      SELECT t.id, t.sequence, t.asked_sequence, t.status, t.attempt_id,
        EXISTS (SELECT 1 FROM turn_continuations c WHERE c.turn_id = t.id)
          AS answered
      FROM run JOIN turns t ON t.session_id = ${at.sessionId}::uuid
        AND t.sequence = run.sequence
      WHERE t.sequence <> ${at.sequence}::int
        AND t.status IN (${sqlLiterals(["queued", ...OPEN_TURN_STATUSES])})
      ORDER BY t.sequence DESC LIMIT 1`),
  );
  return row === undefined
    ? null
    : {
        id: Number(row.id),
        sequence: row.sequence,
        askedSequence: row.asked_sequence,
        status: row.status,
        attemptId: row.attempt_id,
        answered: row.answered,
      };
}

/** Takes that turn back before it ran: the stop was of the work it goes on with. */
export async function cancelGoingOn(
  tx: Database,
  input: { sessionId: string; turn: GoingOn; now: Date },
): Promise<void> {
  const { sessionId, turn, now } = input;
  await tx
    .update(turns)
    .set({
      status: "cancelled",
      endedAt: now,
      terminalReason: cancelledFor("stop_requested"),
    })
    .where(eq(turns.id, turn.id));
  await settleCancelledTurns(tx, {
    sessionId,
    cancelled: [turn],
    now,
    error: {
      code: "CONTROL_SUPERSEDED",
      message: "the turn it goes on from was stopped before it ran",
    },
  });
  await settleStatus(tx, { sessionId, now });
}
