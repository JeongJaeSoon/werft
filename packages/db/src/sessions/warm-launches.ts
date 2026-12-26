import { randomUUID } from "node:crypto";
import type { WorkerRuntime } from "@werft-ai/contracts";
import type { StandingWarmLaunch, WarmLaunchStore } from "@werft-ai/platform";
import {
  parseExecutionResources,
  WARM_BOOT_GENERATION,
} from "@werft-ai/platform";
import { WIRE_VALUES } from "@werft-ai/system";
import { and, asc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { executions, workerLaunches } from "../schema.ts";
import { restartsContext } from "./context-restart.ts";
import { launchRuntimeColumns } from "./launch-binding.ts";

/** A warm launch no session was given. The one place that says so. */
function unassignedWarm(): SQL {
  return sql`(${workerLaunches.warm} AND ${workerLaunches.sessionId} IS NULL)`;
}

/**
 * One a session may be given now: wanted, with a credential its worker can
 * still claim by, and not waiting for a node with room, where the session
 * would wait with it.
 */
export function giveableWarm(): SQL {
  return sql`(${unassignedWarm()} AND ${workerLaunches.nonceHash} IS NOT NULL
    AND ${workerLaunches.nonceExpiresAt} > ${DB_NOW}
    AND ${workerLaunches.capacityWaitSince} IS NULL
    AND EXISTS (SELECT 1 FROM ${executions}
      WHERE ${executions.id} = ${workerLaunches.executionId}
        AND ${executions.desiredState} = 'running'))`;
}

/**
 * Makes a warm launch, whose row the caller holds locked, the session's.
 * False when it was asked to go since the caller read it: a retirement writes
 * the execution's row, which the lock on the launch's does not read again.
 */
export async function assignWarm(
  tx: Database,
  executionId: string,
  launch: Required<
    Pick<
      typeof workerLaunches.$inferInsert,
      "generation" | "planId" | "queueOwner" | "queueSource" | "slotReservedAt"
    >
  > & { sessionId: string },
): Promise<boolean> {
  const { generation, sessionId } = launch;
  const given = await tx
    .update(executions)
    .set({ generation, sessionId })
    .where(
      and(
        eq(executions.id, executionId),
        eq(executions.desiredState, "running"),
      ),
    )
    .returning({ id: executions.id });
  if (given.length === 0) return false;
  await tx
    .update(workerLaunches)
    .set({ ...launch, createdAt: DB_NOW })
    .where(eq(workerLaunches.executionId, executionId));
  return true;
}

/**
 * Whether a restart was asked for since the session was given this launch,
 * when it is a warm one: the restart keeps the session's own volume, which its
 * worker does not have. That worker is then asked to go.
 */
export async function sentAwayByRestart(
  tx: Database,
  launch: Pick<typeof workerLaunches.$inferSelect, "executionId" | "warm">,
  session: Parameters<typeof restartsContext>[0],
): Promise<boolean> {
  if (!launch.warm || !restartsContext(session)) return false;
  await tx
    .update(executions)
    .set({ desiredState: "terminated" })
    .where(eq(executions.id, launch.executionId));
  return true;
}

/**
 * The execution slots' ledger: a launch that has not given its slot back,
 * but for a warm launch no session was given, which holds a launch row and a
 * node's room, not a seat of the installation's slot limit.
 */
export function holdsExecutionSlot(): SQL {
  return and(
    isNull(workerLaunches.slotReleasedAt),
    sql`NOT ${unassignedWarm()}`,
  ) as SQL;
}

/**
 * The slots held, the warm launches standing and the ones a session may be
 * given, counted in one read: a pass with no warm seats asks nothing more
 * than it did for the slots alone.
 */
export async function countSeats(db: Database): Promise<{
  activeExecutionCount: number;
  warm: number;
  warmStanding: number;
}> {
  const [counts] = await db
    .select({
      activeExecutionCount: sql<number>`(count(*) FILTER (WHERE ${holdsExecutionSlot()}))::int`,
      warm: sql<number>`(count(*) FILTER (WHERE ${giveableWarm()}))::int`,
      warmStanding: sql<number>`(count(*) FILTER (WHERE ${unassignedWarm()}))::int`,
    })
    .from(workerLaunches)
    .where(isNull(workerLaunches.slotReleasedAt));
  return counts ?? { activeExecutionCount: 0, warm: 0, warmStanding: 0 };
}

export type WarmSeatState = "starting" | "ready" | "failed";

/**
 * The warm launches a session may still be given, by how far they came: ready
 * once its worker asked for a session, failed while the next start is held
 * back. One being taken down is in none.
 */
export async function readWarmSeats(
  db: Database,
): Promise<Record<WarmSeatState, number>> {
  const failed = sql`${workerLaunches.launchRetryAt} IS NOT NULL`;
  const asked = sql`${workerLaunches.warmFirstPolledAt} IS NOT NULL`;
  const [counts] = await db
    .select({
      starting: sql<number>`(count(*) FILTER (WHERE NOT ${failed} AND NOT ${asked}))::int`,
      ready: sql<number>`(count(*) FILTER (WHERE NOT ${failed} AND ${asked}))::int`,
      failed: sql<number>`(count(*) FILTER (WHERE ${failed}))::int`,
    })
    .from(workerLaunches)
    .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
    .where(
      and(
        isNull(workerLaunches.slotReleasedAt),
        unassignedWarm(),
        eq(executions.desiredState, "running"),
      ),
    );
  return counts ?? { starting: 0, ready: 0, failed: 0 };
}

/**
 * Serializes every reservation, a session's and a warm one's, so a check of
 * the free slots cannot be raced by another scheduler pass.
 */
export async function lockLaunchReservations(tx: Database): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('executions:reserve_launch'))`,
  );
}

const countOf = async (tx: Database, condition: SQL): Promise<number> => {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(workerLaunches)
    .where(condition);
  return row?.count ?? 0;
};

/** The part that keeps warm launches while no session is given. */
export function warmLaunchStore(
  db: Database,
): Omit<WarmLaunchStore, "giveWarm"> {
  return {
    async reserveWarm(input) {
      return db.transaction(async (tx) => {
        await lockLaunchReservations(tx);
        if ((await countOf(tx, unassignedWarm())) >= input.warmSeats) {
          return null;
        }
        if ((await countOf(tx, holdsExecutionSlot())) >= input.slotLimit) {
          return null;
        }
        const launch = {
          executionId: `${WIRE_VALUES.executionId.prefix}${randomUUID()}`,
          operationId: randomUUID(),
          image: input.image,
          resources: parseExecutionResources(input.resources),
          runtime: input.runtime,
        };
        await tx.insert(executions).values({
          backend: input.backend,
          createdAt: input.now,
          desiredState: "running",
          generation: WARM_BOOT_GENERATION,
          id: launch.executionId,
          launchOperationId: launch.operationId,
          observedState: "pending",
        });
        await tx.insert(workerLaunches).values({
          backend: input.backend,
          createdAt: DB_NOW,
          executionId: launch.executionId,
          generation: WARM_BOOT_GENERATION,
          image: launch.image,
          resources: launch.resources,
          runtime: launch.runtime,
          slotReservedAt: input.now,
          warm: true,
          ...launchRuntimeColumns(input.imageRuntime),
        });
        return launch;
      });
    },

    async standingWarm(backend) {
      const rows = await db
        .select({
          asked: sql<boolean>`${executions.desiredState} = 'terminated'`,
          claimable: sql<boolean>`COALESCE(${workerLaunches.nonceHash} IS NOT NULL AND ${workerLaunches.nonceExpiresAt} > ${DB_NOW}, false)`,
          executionId: workerLaunches.executionId,
          failed: sql<
            StandingWarmLaunch["failed"]
          >`CASE WHEN ${workerLaunches.launchRetryAt} > ${DB_NOW} THEN 'waiting' WHEN ${workerLaunches.launchRetryAt} IS NOT NULL THEN 'over' END`,
          image: workerLaunches.image,
          operationId: executions.launchOperationId,
          resources: workerLaunches.resources,
          runtime: workerLaunches.runtime,
          waitsForRoom: sql<boolean>`${workerLaunches.capacityWaitSince} IS NOT NULL`,
        })
        .from(workerLaunches)
        .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
        .where(and(unassignedWarm(), eq(workerLaunches.backend, backend)))
        .orderBy(
          asc(workerLaunches.slotReservedAt),
          asc(workerLaunches.executionId),
        );
      // `reserveWarm`, the one writer of these rows, fills all four.
      return rows.map((row) => ({
        ...row,
        image: row.image as string,
        operationId: row.operationId as string,
        resources: parseExecutionResources(row.resources),
        runtime: row.runtime as WorkerRuntime,
      }));
    },

    async retireWarm(executionId) {
      return db.transaction(async (tx) => {
        // The launch row first, as every path that moves a launch takes it:
        // whether a session was given is judged under its lock.
        const [launch] = await tx
          .select({ executionId: workerLaunches.executionId })
          .from(workerLaunches)
          .where(
            and(eq(workerLaunches.executionId, executionId), unassignedWarm()),
          )
          .for("update");
        if (!launch) return false;
        const asked = await tx
          .update(executions)
          .set({ desiredState: "terminated" })
          .where(
            and(
              eq(executions.id, executionId),
              eq(executions.desiredState, "running"),
            ),
          )
          .returning({ id: executions.id });
        return asked.length === 1;
      });
    },
  };
}

/**
 * Deletes a warm launch that went with no session given, under the launch
 * row's lock. Nothing refers to it yet, and one is started anew each time a
 * bootstrap credential runs out, so kept rows would only pile up.
 */
export async function deleteUnassignedWarm(
  tx: Database,
  executionId: string,
): Promise<void> {
  await tx
    .delete(workerLaunches)
    .where(eq(workerLaunches.executionId, executionId));
  await tx.delete(executions).where(eq(executions.id, executionId));
}
