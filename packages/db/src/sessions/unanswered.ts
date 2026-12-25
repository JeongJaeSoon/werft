import { and, sql } from "drizzle-orm";
import { turnRan } from "./context-gap.ts";
import {
  type Expression,
  expression,
  type SessionAlias,
} from "./session-fragments.ts";

/** The columns of a session its context is judged by. */
export type SessionContext = Readonly<
  Record<"id" | "checkpoint" | "retired" | "resetTurn", Expression>
>;

/** Those of the outer statement's sessions row. */
export const contextOfRow = (
  session: SessionAlias,
  id: Expression,
): SessionContext => ({
  id,
  checkpoint: expression(sql`${session}.checkpoint_revision`),
  retired: expression(sql`${session}.context_reset_checkpoint_revision`),
  resetTurn: expression(
    sql`coalesce(${session}.context_reset_turn_sequence, 0)`,
  ),
});

/** Those of a row the caller read. */
export const contextOf = (session: {
  id: string;
  checkpointRevision: number | null;
  contextResetCheckpointRevision: number | null;
  contextResetTurnSequence: number | null;
}): SessionContext => ({
  id: expression(sql`${session.id}::uuid`),
  checkpoint: expression(sql`${session.checkpointRevision}::integer`),
  retired: expression(sql`${session.contextResetCheckpointRevision}::integer`),
  resetTurn: expression(sql`${session.contextResetTurnSequence ?? 0}::integer`),
});

/**
 * Whether the session never committed a checkpoint, or a start_fresh retired
 * its checkpoints with nothing but unknown turns run since: no context is
 * there to lose, so an unknown turn is not the operator's to settle first.
 * forgetLostCheckpoints retires the pointer as well but writes no turn off;
 * the turns that ran on the lost checkpoint keep such a session with the
 * operator. A start_fresh writes off every turn its retired checkpoint covers.
 */
export const nothingSaved = (of: SessionContext) => sql`(
  ${of.checkpoint} IS NULL OR (${of.checkpoint} <= ${of.retired}
    AND NOT EXISTS (SELECT 1 FROM checkpoints cp JOIN turns ct ON ct.id = cp.turn_id
      WHERE cp.session_id = ${of.id} AND cp.revision = ${of.checkpoint}
        AND ct.sequence > ${of.resetTurn})
    AND NOT EXISTS (SELECT 1 FROM turns WHERE turns.session_id = ${of.id}
      AND turns.sequence > ${of.resetTurn} AND ${and(...turnRan)})))`;

/**
 * Whether the session stopped before an answer the next message starts it
 * over from: this context holds no checkpoint, the last turn handed over gave
 * no answer, and no unknown turn is the operator's to settle first. False or
 * null for any other, one with no turn at all among them.
 */
export const unanswered = (of: SessionContext) => sql`(
  (${of.checkpoint} IS NULL OR ${of.checkpoint} <= ${of.retired})
  AND (SELECT dt.status FROM turns dt
    WHERE dt.session_id = ${of.id} AND dt.sequence > ${of.resetTurn}
      AND (dt.status = 'queued' OR (dt.delivery_started_at IS NOT NULL
        AND dt.status IN ('completed', 'failed', 'interrupted', 'outcome_unknown')))
    ORDER BY dt.status = 'queued', dt.sequence DESC LIMIT 1) <> 'completed'
  AND (NOT EXISTS (SELECT 1 FROM turns ut WHERE ut.session_id = ${of.id}
      AND ut.sequence > ${of.resetTurn} AND ut.status = 'outcome_unknown')
    OR ${nothingSaved(of)}))`;
