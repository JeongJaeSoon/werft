import type { CapacityWait, ExecutionRef } from "@werft-ai/platform";
import { and, eq, exists, isNotNull, isNull, sql } from "drizzle-orm";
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

/**
 * `SchedulerStore.returnSlotAfterRoomWait`. Locks the launch, then writes
 * the execution's kill, the order `confirmExecutionGone` takes them in. The
 * session is not touched: the exit that kill leads to returns the slot and
 * queues the session again from that moment.
 */
export async function returnSlotAfterRoomWait(
  db: Database,
  ref: ExecutionRef,
  waitedAtLeastMs: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const sameLaunch = and(
      eq(workerLaunches.executionId, ref.executionId),
      eq(workerLaunches.generation, ref.generation),
    );
    const [launch] = await tx
      .select({ waitedMs: waitedSinceCapacityWait() })
      .from(workerLaunches)
      .where(
        and(
          sameLaunch,
          isNull(workerLaunches.claimedAttemptId),
          isNotNull(workerLaunches.capacityWaitSince),
          isNull(workerLaunches.slotReleasedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!launch || Number(launch.waitedMs) < waitedAtLeastMs) return false;
    const killed = await tx
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(
        and(
          eq(executions.id, ref.executionId),
          eq(executions.generation, ref.generation),
          eq(executions.desiredState, "running"),
        ),
      )
      .returning({ id: executions.id });
    if (killed.length === 0) return false;
    // Shut the door: a resource that finds room while it is taken down must
    // not bind a session that is about to queue again.
    await tx
      .update(workerLaunches)
      .set({
        nonceHash: null,
        capacityWaitSince: null,
        capacityWaitMessage: null,
      })
      .where(sameLaunch);
    return true;
  });
}
