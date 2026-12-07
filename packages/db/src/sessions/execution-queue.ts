import type { ExecutionQueueFlowRecord } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { turnQueueRead } from "./queue-keys.ts";
import { queueHistory } from "./queue-samples.ts";
import { UNSETTLED_TURN_STATUSES } from "./status-sets.ts";

/**
 * The execution queue over the `windowSec` before the database's now, read
 * in one statement. A turn ended in the window counts once a worker took it:
 * an input cancelled while queued never ran. The wait runs from when the
 * turn joined the line, as the scheduler orders it, to when a worker took
 * it; each turn is taken once, so its wait is read once.
 *
 * `started_at` has no index of its own. A turn taken in the window either
 * ended since (`ended_at >= started_at`) or has not settled, so the two
 * partial indexes on those answer it. A settled turn whose `ended_at` is
 * NULL is left out: every path that settles a turn writes it.
 *
 * The scheduler's per-minute samples come with it, read after.
 */
export async function executionQueueFlow(
  db: Database,
  windowSec: number,
): Promise<ExecutionQueueFlowRecord> {
  const since = sql`now() - make_interval(secs => ${windowSec})`;
  const waitMs = sql`extract(epoch FROM ${turns.startedAt} - ${turnQueueRead.since}) * 1000`;
  const [row] = rowsOf<{
    read_at: Date | string;
    ended_turns: number;
    claim_wait_p95_ms: number | null;
  }>(
    await db.execute(sql`
    SELECT now() AS read_at,
      (SELECT count(*)::int FROM ${turns}
        WHERE ${turns.endedAt} >= ${since}
          AND ${turns.startedAt} IS NOT NULL) AS ended_turns,
      (SELECT round(percentile_cont(0.95)
          WITHIN GROUP (ORDER BY greatest(${waitMs}, 0)))::float8
        FROM ${turns}
        WHERE ${turns.startedAt} >= ${since}
          AND (${turns.endedAt} >= ${since}
            OR ${turns.status} IN (${sqlLiterals(UNSETTLED_TURN_STATUSES)}))
      ) AS claim_wait_p95_ms
  `),
  );
  if (row === undefined) throw new Error("The queue flow read no row");
  return {
    readAt: new Date(row.read_at),
    endedTurns: Number(row.ended_turns),
    claimWaitP95Ms:
      row.claim_wait_p95_ms === null ? null : Number(row.claim_wait_p95_ms),
    history: await queueHistory(db),
  };
}
