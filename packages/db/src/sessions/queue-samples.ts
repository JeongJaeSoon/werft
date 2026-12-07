import type {
  ExecutionQueueHistoryRecord,
  SessionBudget,
} from "@werft-ai/platform";
import { asc, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { executionQueueSamples, workerLaunches } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { lineCounts } from "./line-waits.ts";

/** How long a minute's sample is kept: the span the operations graph draws. */
export const QUEUE_SAMPLE_KEEP_HOURS = 24;

/**
 * Samples past their keep that one pass deletes. A backlog (the scheduler
 * stopped for a while, then came back) goes over several passes rather than
 * in one statement.
 */
export const QUEUE_SAMPLE_DELETE_BATCH = 500;

/**
 * This minute's sample, unless a pass already wrote one, then the oldest
 * samples past their keep. The line is counted as `GET /v1/limits` counts
 * it, so the graph and the waiting figure agree.
 */
export async function recordQueueSample(
  db: Database,
  budget: SessionBudget,
  slotLimit: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(executionQueueSamples)
      .values({
        minute: sql`date_trunc('minute', now())`,
        sessionsInLine: lineCounts(tx, budget).sessionsInLine,
        executionSlotsUsed: sql`(SELECT count(*)::int FROM ${workerLaunches}
          WHERE ${isNull(workerLaunches.slotReleasedAt)})`,
        executionSlotLimit: slotLimit,
      })
      .onConflictDoNothing({ target: executionQueueSamples.minute });
    await tx.delete(executionQueueSamples).where(
      inArray(
        executionQueueSamples.minute,
        tx
          .select({ minute: executionQueueSamples.minute })
          .from(executionQueueSamples)
          .where(
            lt(
              executionQueueSamples.minute,
              sql`now() - make_interval(hours => ${QUEUE_SAMPLE_KEEP_HOURS})`,
            ),
          )
          .orderBy(asc(executionQueueSamples.minute))
          .limit(QUEUE_SAMPLE_DELETE_BATCH),
      ),
    );
  });
}

/**
 * Every minute of the kept span up to the current one, oldest first; a
 * minute no pass wrote is null in each series, never filled in.
 */
export async function queueHistory(
  db: Database,
): Promise<ExecutionQueueHistoryRecord> {
  const rows = rowsOf<{
    minute: Date | string;
    sessions_in_line: number | null;
    execution_slots_used: number | null;
    execution_slot_limit: number | null;
  }>(
    await db.execute(sql`
      SELECT m.minute, s.sessions_in_line, s.execution_slots_used,
        s.execution_slot_limit
      FROM generate_series(
          date_trunc('minute', now())
            - make_interval(mins => ${QUEUE_SAMPLE_KEEP_HOURS * 60 - 1}),
          date_trunc('minute', now()),
          interval '1 minute'
        ) AS m(minute)
        LEFT JOIN ${executionQueueSamples} s ON s.minute = m.minute
      ORDER BY m.minute
    `),
  );
  const [first] = rows;
  if (first === undefined) throw new Error("The queue history read no row");
  const numberOrNull = (value: number | null) =>
    value === null ? null : Number(value);
  return {
    from: new Date(first.minute),
    sessionsInLine: rows.map((row) => numberOrNull(row.sessions_in_line)),
    executionSlotsUsed: rows.map((row) =>
      numberOrNull(row.execution_slots_used),
    ),
    executionSlotLimit: rows.map((row) =>
      numberOrNull(row.execution_slot_limit),
    ),
  };
}
