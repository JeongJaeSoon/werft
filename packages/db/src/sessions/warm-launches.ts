import { randomUUID } from "node:crypto";
import type { SessionBudget, WarmLaunchStore } from "@werft-ai/platform";
import {
  parseExecutionResources,
  WARM_BOOT_GENERATION,
} from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  executions,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { launchRuntimeColumns } from "./launch-binding.ts";
import { awaitingLaunch } from "./line-facts.ts";

/** A warm launch no session was given. The one place that says so. */
function unassignedWarm(): SQL {
  return sql`(${workerLaunches.warm} AND ${workerLaunches.sessionId} IS NULL)`;
}

/**
 * One a session may be given now: wanted, and with a credential its worker
 * can still claim by.
 */
export function giveableWarm(): SQL {
  return sql`(${unassignedWarm()} AND ${workerLaunches.nonceHash} IS NOT NULL
    AND ${workerLaunches.nonceExpiresAt} > ${DB_NOW}
    AND EXISTS (SELECT 1 FROM ${executions}
      WHERE ${executions.id} = ${workerLaunches.executionId}
        AND ${executions.desiredState} = 'running'))`;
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
  budgetNow: () => Promise<SessionBudget>,
): Omit<WarmLaunchStore, "giveWarm"> {
  return {
    async reserveWarm(input) {
      const budget = await budgetNow();
      return db.transaction(async (tx) => {
        await lockLaunchReservations(tx);
        if ((await countOf(tx, unassignedWarm())) >= input.warmSeats) {
          return null;
        }
        if ((await countOf(tx, holdsExecutionSlot())) >= input.slotLimit) {
          return null;
        }
        // A session that could launch takes the node's room first.
        const [waiting] = await tx
          .select({ one: sql`1` })
          .from(unassignedSessions)
          .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
          .where(awaitingLaunch(tx, budget))
          .limit(1);
        if (waiting) return null;
        const launch = {
          executionId: `exec-${randomUUID()}`,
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
