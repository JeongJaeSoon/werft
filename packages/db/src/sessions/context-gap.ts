import {
  BEFORE_INPUT_TURN_REASONS,
  CUT_OFF_TURN_REASONS,
  type SessionAttention,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  max,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  checkpoints,
  receipts,
  sessions,
  turns,
  unassignedSessions,
} from "../schema.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { openResumeReceipt } from "./resume-control.ts";
import { recordEvent, recordStatus } from "./session-events.ts";
import { RAN_TURN_STATUSES } from "./status-sets.ts";

type SessionRow = typeof sessions.$inferSelect;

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
const NOT_RUN_REASONS = [...CUT_OFF_TURN_REASONS, ...BEFORE_INPUT_TURN_REASONS];

/**
 * The facts a restore rests on: the last turn that ran, and the turn the
 * trusted pointer's checkpoint was taken at. A turn-less checkpoint records
 * no turn it came after, so it covers none; the inner join leaves it out.
 *
 * `revision` names another checkpoint to judge coverage on, still only when
 * the pointer is a restore point. A pause passes the base a fallback restore
 * left the session on, since that is what a resume would restore.
 * The gap check keeps the pointer: turns a fallback dropped were reported
 * by the fallback itself, so they are not a loss nobody was told about.
 */
export type ContextCoverage = {
  lastRanTurn: number | null;
  checkpointedTurn: number | null;
};

export async function contextCoverage(
  tx: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "checkpointRevision"
    | "checkpointPendingReason"
    | "contextResetCheckpointRevision"
  >,
  revision?: number | null,
): Promise<ContextCoverage> {
  const [ran] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        inArray(turns.status, RAN_TURN_STATUSES),
        isNotNull(turns.deliveryStartedAt),
        sql`coalesce(${turns.terminalReason}, '') NOT IN (${sql.join(
          NOT_RUN_REASONS.map((reason) => sql`${reason}`),
          sql`, `,
        )})`,
      ),
    );
  const lastRanTurn = ran?.sequence ?? null;
  if (!hasRestorePoint(session)) return { lastRanTurn, checkpointedTurn: null };
  const [pointer] = await tx
    .select({ sequence: turns.sequence })
    .from(checkpoints)
    .innerJoin(turns, eq(turns.id, checkpoints.turnId))
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, revision ?? session.checkpointRevision),
      ),
    )
    .limit(1);
  return { lastRanTurn, checkpointedTurn: pointer?.sequence ?? null };
}

/**
 * `column` is none of `values`, a null column included: one IS DISTINCT FROM
 * per value, joined by AND without parentheses, so it belongs in an AND chain.
 */
export function distinctFromEach(
  column: SQLWrapper,
  values: readonly string[],
): SQL {
  return sql.join(
    values.map((value) => sql`${column} IS DISTINCT FROM ${value}`),
    sql` AND `,
  );
}

/**
 * Whether a turn after `sequence` ran, the way contextCoverage counts one:
 * what a context reset there did not write off.
 */
export async function ranAfter(
  tx: Database,
  sessionId: string,
  sequence: number,
): Promise<boolean> {
  const [ran] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        gt(turns.sequence, sequence),
        inArray(turns.status, RAN_TURN_STATUSES),
        isNotNull(turns.deliveryStartedAt),
        distinctFromEach(turns.terminalReason, CUT_OFF_TURN_REASONS),
        sql`coalesce(${turns.terminalReason}, '') NOT IN (${sql.join(
          BEFORE_INPUT_TURN_REASONS.map((reason) => sql`${reason}`),
          sql`, `,
        )})`,
      ),
    )
    .limit(1);
  return ran !== undefined;
}

/**
 * Whether a new engine session would silently lose turns: a turn
 * ran that neither the trusted checkpoint covers nor a start_fresh decision
 * already wrote off. Turn sequences start at 1, so 0 stands for "none".
 */
export function contextGap(
  session: Pick<SessionRow, "contextResetTurnSequence">,
  coverage: ContextCoverage,
): boolean {
  if (coverage.lastRanTurn === null) return false;
  const covered = Math.max(
    coverage.checkpointedTurn ?? 0,
    session.contextResetTurnSequence ?? 0,
  );
  return coverage.lastRanTurn > covered;
}

/**
 * Takes a session whose next worker could only start without its context
 * out of dispatch and hands it to an operator, inside the caller's
 * transaction and under its session lock. Queued input and its accepted
 * receipts stay as they are: a start_fresh decision runs them, a close
 * cancels them.
 */
export async function raiseContextGap(
  tx: Database,
  input: {
    session: Pick<SessionRow, "id" | "checkpointRevision">;
    coverage: ContextCoverage;
    detectedAt: "claim" | "execution_gone";
    now: Date;
  },
) {
  const { session, coverage, now } = input;
  await tx
    .update(sessions)
    .set({
      admissionState: "recovery_required",
      status: "failed",
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  // A resume still waiting on its first ready ends here as well.
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: {
        code: "RECOVERY_REQUIRED",
        message:
          "The checkpoint does not cover the last turn that ran; an operator decides how to go on",
      },
      updatedAt: now,
    })
    .where(openResumeReceipt(session.id));
  await tx
    .delete(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, session.id));
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "failed",
    extra: {
      admission_state: "recovery_required",
      reason: "context_gap",
    },
    turnRowId: null,
    now,
  });
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: "context_gap_detected",
      last_ran_turn_id: turnIdOf(coverage.lastRanTurn),
      checkpointed_turn_id: turnIdOf(coverage.checkpointedTurn),
      checkpoint_revision:
        coverage.checkpointedTurn === null ? null : session.checkpointRevision,
      detected_at: input.detectedAt,
    },
    turnRowId: null,
    now,
  });
}

/**
 * Counts a gap raised by a transaction that committed: one rolled back
 * raised nothing.
 */
export function logContextGap(
  logger: Pick<StructuredLogger, "warn"> | undefined,
  detectedAt: "claim" | "execution_gone",
): void {
  logger?.warn("Session context gap raised", {
    detected_at: detectedAt,
    metric: "context_gaps_total",
    value: 1,
  });
}

/** CONTEXT_GAP for a session held back, or stopped, on a context gap. */
export async function contextGapAttention(
  db: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "admissionState"
    | "checkpointRevision"
    | "checkpointPendingReason"
    | "contextResetCheckpointRevision"
    | "contextResetTurnSequence"
  >,
): Promise<SessionAttention | null> {
  if (
    session.admissionState !== "recovery_required" &&
    session.admissionState !== "stopped"
  ) {
    return null;
  }
  const coverage = await contextCoverage(db, session);
  if (!contextGap(session, coverage)) return null;
  return {
    code: "CONTEXT_GAP",
    last_ran_turn_id: String(coverage.lastRanTurn),
    checkpointed_turn_id: turnIdOf(coverage.checkpointedTurn),
  };
}

function turnIdOf(sequence: number | null): string | null {
  return sequence === null ? null : String(sequence);
}
