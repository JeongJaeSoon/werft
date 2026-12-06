import type { CapacityWait, ExecutionRef } from "@werft-ai/platform";
import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { executions, workerLaunches } from "../schema.ts";

/** How long the launch has waited for room, in ms on the database clock. */
export function waitedSinceCapacityWait() {
  return sql<number>`(extract(epoch from (${DB_NOW} - ${workerLaunches.capacityWaitSince})) * 1000)::float8`;
}

/**
 * `SchedulerStore.recordRoomWait`: the wait `recordCapacityWait` keeps, for a
 * launch the provider built nothing for. It holds no credential yet, so the
 * guard is that this generation is still the one meant to run.
 */
export async function recordRoomWait(
  db: Database,
  ref: ExecutionRef,
  message: string,
): Promise<CapacityWait | null> {
  return db.transaction(async (tx) => {
    const [launch] = await tx
      .select({
        message: workerLaunches.capacityWaitMessage,
        since: workerLaunches.capacityWaitSince,
      })
      .from(workerLaunches)
      .where(
        and(
          eq(workerLaunches.executionId, ref.executionId),
          eq(workerLaunches.generation, ref.generation),
        ),
      )
      .limit(1)
      .for("update");
    if (!launch) return null;
    const [row] = await tx
      .update(workerLaunches)
      .set({
        capacityWaitSince: sql`coalesce(${workerLaunches.capacityWaitSince}, ${DB_NOW})`,
        capacityWaitMessage: message,
      })
      .where(
        and(
          eq(workerLaunches.executionId, ref.executionId),
          eq(workerLaunches.generation, ref.generation),
          isNull(workerLaunches.claimedAttemptId),
          isNull(workerLaunches.slotReleasedAt),
          exists(
            tx
              .select({ one: sql`1` })
              .from(executions)
              .where(
                and(
                  eq(executions.id, ref.executionId),
                  eq(executions.generation, ref.generation),
                  eq(executions.desiredState, "running"),
                ),
              ),
          ),
        ),
      )
      .returning({
        since: workerLaunches.capacityWaitSince,
        waitedMs: waitedSinceCapacityWait(),
      });
    if (!row || row.since === null) return null;
    const began = launch.since === null;
    return {
      since: row.since,
      waitedMs: Math.max(0, Math.round(Number(row.waitedMs))),
      began,
      previousMessage: began ? null : launch.message,
    };
  });
}
