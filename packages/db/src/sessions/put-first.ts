import { TURN_EMERGENCY_STOPPED_REASON } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import type { PrependSkipReason } from "./prepend-skip-reasons.ts";

// A cut-off turn takes with it all it was handed: its own input and those put
// before that. So a turn is handed the whole row of them, and not the last
// alone, however often the platform lost the worker in between.

/** What a turn keeps of the cut-off turn before it (`recordCutOff`). */
export type Prepended = {
  prependedTurn: number | null;
  prependSkipReason: PrependSkipReason | null;
};

export type CutOffBehind = {
  sequence: number;
  skipped: PrependSkipReason | null;
  traced: boolean;
};

/**
 * The cut-off turns behind a turn that keeps `from`, newest first, each
 * `skipped` as it was kept, and `traced`: it left a trace, or one after it that
 * was handed its input did. One whose input is told has no `skipped`, or left
 * a trace; a run of its input again (`retry`, `continuation`) is only passed
 * through, as the run says it. What went before an emergency stop is none of
 * them: a person goes on from that. Who is counted for them is the same walk
 * (`countedSequences`).
 */
export async function readCutOffBehind(
  tx: Database,
  sessionId: string,
  from: Prepended,
): Promise<CutOffBehind[]> {
  if (from.prependedTurn === null) return [];
  return rowsOf<CutOffBehind>(
    await tx.execute(sql`
      WITH RECURSIVE behind (sequence, skipped, traced) AS (
        SELECT ${from.prependedTurn}::integer, ${from.prependSkipReason}::text,
          ${from.prependSkipReason}::text IS NOT DISTINCT FROM 'left_trace'
        UNION ALL
        SELECT cut.prepended_turn, cut.prepend_skip_reason, behind.traced
          OR cut.prepend_skip_reason IS NOT DISTINCT FROM 'left_trace'
        FROM behind JOIN turns cut ON cut.session_id = ${sessionId}::uuid
          AND cut.sequence = behind.sequence
          AND cut.prepended_turn < cut.sequence
        WHERE behind.skipped IS DISTINCT FROM ${TURN_EMERGENCY_STOPPED_REASON})
      SELECT behind.sequence, behind.skipped, behind.traced FROM behind
      ORDER BY behind.sequence DESC`),
  );
}
