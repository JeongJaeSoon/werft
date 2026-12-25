import type { StoppedBeforeAnswerReason } from "@werft-ai/contracts";
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { INPUT_RECEIPT_OPERATIONS } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  checkpoints,
  queueMessages,
  receipts,
  type sessions,
  turns,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { ranAfter } from "./context-gap.ts";
import { cutTurnAfterRetrySince } from "./cut-turn-retry-since.ts";
import { cutTurnTrace } from "./cut-turn-trace.ts";

type SessionRow = typeof sessions.$inferSelect;

/** How a turn ends that a start_fresh decision left behind unanswered. */
export const START_FRESH_REASON = "operator_start_fresh";

/**
 * A session that never committed a checkpoint, or whose checkpoints a
 * start_fresh retired with nothing but unknown turns run since: no context
 * is there to lose, so an unknown turn is not the operator's to settle
 * first. forgetLostCheckpoints retires the pointer as well but writes no turn
 * off; the turns that ran on the lost checkpoint keep such a session with the
 * operator.
 */
export async function noCommittedCheckpoint(
  tx: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "checkpointRevision"
    | "contextResetCheckpointRevision"
    | "contextResetTurnSequence"
  >,
): Promise<boolean> {
  if (session.checkpointRevision === null) return true;
  if (
    session.contextResetCheckpointRevision === null ||
    session.checkpointRevision > session.contextResetCheckpointRevision
  ) {
    return false;
  }
  const after = session.contextResetTurnSequence ?? 0;
  // A start_fresh writes off every turn its retired checkpoint covers.
  const [covered] = await tx
    .select({ sequence: turns.sequence })
    .from(checkpoints)
    .innerJoin(turns, eq(turns.id, checkpoints.turnId))
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, session.checkpointRevision),
        gt(turns.sequence, after),
      ),
    )
    .limit(1);
  return covered === undefined && !(await ranAfter(tx, session.id, after));
}

export type StoppedBeforeAnswer = {
  /** The turn whose request is left behind: the last one handed over, or the
   *  first in line when none ever was. */
  turn: typeof turns.$inferSelect;
  reason: StoppedBeforeAnswerReason;
  /** Whether a turn of this context may have done something outside. */
  outsideUnknown: boolean;
};

/**
 * What a session that waits on a person stopped at, when nothing it could go
 * on from was saved and its last turn gave no answer; null for any other.
 * Such a session goes on with the next message, in a new context.
 */
export async function stoppedBeforeAnswer(
  tx: Database,
  session: SessionRow,
): Promise<StoppedBeforeAnswer | null> {
  if (
    (session.admissionState !== "recovery_required" &&
      session.admissionState !== "stopped") ||
    // A checkpoint of this context, whatever became of the turns after it.
    (session.checkpointRevision !== null &&
      (session.contextResetCheckpointRevision === null ||
        session.checkpointRevision > session.contextResetCheckpointRevision))
  ) {
    return null;
  }
  const open = await tx
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        gt(turns.sequence, session.contextResetTurnSequence ?? 0),
        inArray(turns.status, [
          "queued",
          "completed",
          "failed",
          "interrupted",
          "outcome_unknown",
        ]),
      ),
    )
    .orderBy(asc(turns.sequence));
  const delivered = open.filter(
    (turn) => turn.status !== "queued" && turn.deliveryStartedAt !== null,
  );
  const last = delivered.at(-1);
  if (last?.status === "completed") return null;
  const turn = last ?? open.find((row) => row.status === "queued");
  if (turn === undefined) return null;
  // The operator settles that one first: work a lost checkpoint held.
  if (
    delivered.some(({ status }) => status === "outcome_unknown") &&
    !(await noCommittedCheckpoint(tx, session))
  ) {
    return null;
  }
  let outsideUnknown = false;
  for (const { id, sequence, status } of delivered) {
    if (status === "completed") continue;
    outsideUnknown ||=
      !(await cutTurnAfterRetrySince(tx, id)) ||
      (await cutTurnTrace(tx, {
        ownerId: session.ownerId,
        sessionId: session.id,
        turnSequence: sequence,
      })) !== null;
  }
  return {
    turn,
    reason:
      last === undefined
        ? "not_started"
        : last.status === "failed" && last.outcomeUnknown !== true
          ? "failed"
          : last.status === "interrupted"
            ? "interrupted"
            : "outcome_unknown",
    outsideUnknown,
  };
}

type TurnDecision = {
  decision: string;
  evidence_ref: string | null;
  reason: string;
  /** A start_fresh's, read by the first delivery and answer after it. */
  outside_unknown?: boolean;
};

// What the turn keeps once an operator settles it. The worker's finalize
// identity (finalize_key/finalize_hash) goes: a late finalize replay must
// meet a conflict, not a status the worker vocabulary cannot parse. The
// SDK result and usage, if the worker got that far, stay.
export function settledResultJson(
  existing: unknown,
  decision: TurnDecision,
): Record<string, unknown> {
  const {
    finalize_key: _key,
    finalize_hash: _hash,
    ...kept
  } = existing && typeof existing === "object" && !Array.isArray(existing)
    ? (existing as Record<string, unknown>)
    : {};
  return { ...kept, operator_decision: decision };
}

/**
 * Ends the turns a start_fresh leaves behind: none is run again, and what one
 * did outside is not undone. An unknown turn, and the first in line of a
 * session no worker ever took, end cancelled and their receipts fail; one
 * that had failed keeps its end. Returns the last sequence left behind.
 */
export async function leaveBehind(
  tx: Database,
  sessionId: string,
  {
    unknown,
    stopped,
  }: { unknown: readonly number[]; stopped: StoppedBeforeAnswer | null },
  reason: string,
  now: Date,
): Promise<number> {
  const ended = [
    ...unknown,
    ...(stopped?.turn.status === "queued" ? [stopped.turn.sequence] : []),
  ];
  if (ended.length > 0) {
    const cancelled = await tx
      .update(turns)
      .set({
        status: "cancelled",
        terminalReason: START_FRESH_REASON,
        endedAt: now,
      })
      .where(
        and(eq(turns.sessionId, sessionId), inArray(turns.sequence, ended)),
      )
      .returning({ id: turns.id });
    await wakeSlack(tx, "turn_ended");
    await tx.delete(queueMessages).where(
      inArray(
        queueMessages.turnId,
        cancelled.map((turn) => turn.id),
      ),
    );
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: {
          code: "CONTROL_SUPERSEDED",
          message:
            "the session went on in a new context before this input was answered; it is not run again, and effects it had outside are not reverted",
        },
        updatedAt: now,
      })
      .where(
        and(
          inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
          inArray(receipts.status, ["accepted", "unknown"]),
          sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
          inArray(sql`${receipts.targetRef}->>'turn_id'`, ended.map(String)),
        ),
      );
  }
  if (stopped === null) return Math.max(0, ...ended);
  const { turn, outsideUnknown } = stopped;
  const left: TurnDecision = {
    decision: "start_fresh",
    evidence_ref: null,
    reason,
    outside_unknown: outsideUnknown,
  };
  await tx
    .update(turns)
    .set({
      resultJson: ended.includes(turn.sequence)
        ? settledResultJson(turn.resultJson, left)
        : { ...(turn.resultJson as object | null), operator_decision: left },
    })
    .where(eq(turns.id, turn.id));
  return Math.max(turn.sequence, ...ended);
}

/**
 * What the turn `sequence` starts over from: the turn left behind at the
 * session's last context reset, while no turn since has completed. Null for
 * any other turn. The same on every delivery of it.
 */
export async function startsOverFrom(
  tx: Database,
  sessionId: string,
  sequence: number,
): Promise<{ sequence: number; outsideUnknown: boolean } | null> {
  const [row] = rowsOf<{ sequence: number; outside_unknown: boolean }>(
    await tx.execute(
      sql`SELECT * FROM (${startedOver(sql`${sessionId}::uuid`, sql`${sequence}`)}) o`,
    ),
  );
  return row === undefined
    ? null
    : { sequence: row.sequence, outsideUnknown: row.outside_unknown };
}

const startedOver = (sessionId: unknown, sequence: unknown) => sql`
  SELECT gone.sequence,
    coalesce((gone.result_json #>> '{operator_decision,outside_unknown}')::boolean, false) AS outside_unknown
  FROM sessions reset
  JOIN turns gone ON gone.session_id = reset.id
    AND gone.sequence <= reset.context_reset_turn_sequence
    AND gone.result_json #>> '{operator_decision,outside_unknown}' IS NOT NULL
  WHERE reset.id = ${sessionId}
    AND ${sequence} > reset.context_reset_turn_sequence
    AND NOT EXISTS (
      SELECT 1 FROM turns answered
      WHERE answered.session_id = reset.id
        AND answered.status = 'completed'
        AND answered.sequence > gone.sequence
        AND answered.sequence < ${sequence}
    )
  ORDER BY gone.sequence DESC
  LIMIT 1`;

/** `outsideUnknown` of startsOverFrom for the outer statement's `turns` row;
 * null for a turn that starts nothing over. */
export const startedOverOfTurn = sql<
  boolean | null
>`(SELECT o.outside_unknown FROM (${startedOver(turns.sessionId, turns.sequence)}) o)`;
