import { randomUUID } from "node:crypto";
import type {
  SessionBudget,
  WarmLaunchCounts,
  WarmLaunchStore,
} from "@werft-ai/platform";
import { parseExecutionResources } from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  executions,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { awaitingLaunch } from "./line-facts.ts";

/**
 * What the `generation` columns hold on a warm launch no session was given:
 * a filler, not a generation. A session's launches start at 1, so it never
 * meets one of theirs, and the CHECKs on both tables keep it so. Whether a
 * launch is unassigned is `unassignedWarm`'s to say, never this value.
 */
export const WARM_UNASSIGNED_GENERATION = 0;

const RUNNING = "running";
const TERMINATED = "terminated";

/** A warm launch no session was given. The one place that says so. */
export function unassignedWarm(): SQL {
  return sql`(${workerLaunches.warm} AND ${workerLaunches.sessionId} IS NULL)`;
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

/**
 * The scheduler store's part that keeps warm launches: reserves one, counts
 * them by where they stand, asks one to go. Nothing starts a resource for
 * one yet.
 */
export function warmLaunchStore(
  db: Database,
  options: { budget: () => Promise<SessionBudget> },
): WarmLaunchStore {
  return {
    async reserveWarm(input) {
      const budget = await options.budget();
      return db.transaction(async (tx) => {
        await lockLaunchReservations(tx);
        const [standing] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(workerLaunches)
          .where(and(isNull(workerLaunches.slotReleasedAt), unassignedWarm()));
        if ((standing?.count ?? 0) >= input.warmSeats) return null;
        const [held] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(workerLaunches)
          .where(holdsExecutionSlot());
        if ((held?.count ?? 0) >= input.slotLimit) return null;
        // A seat is not kept empty for a worker nobody waits on: a session
        // that could launch takes the slot a warm one would be started for.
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
        };
        await tx.insert(executions).values({
          backend: input.backend,
          createdAt: input.now,
          desiredState: RUNNING,
          generation: WARM_UNASSIGNED_GENERATION,
          id: launch.executionId,
          launchOperationId: launch.operationId,
          observedState: "pending",
        });
        await tx.insert(workerLaunches).values({
          backend: input.backend,
          createdAt: DB_NOW,
          executionId: launch.executionId,
          generation: WARM_UNASSIGNED_GENERATION,
          image: launch.image,
          resources: launch.resources,
          slotReservedAt: input.now,
          warm: true,
          ...(input.imageRuntime === undefined
            ? {}
            : {
                runtimeEngine: input.imageRuntime.engine,
                runtimeSdkVersion: input.imageRuntime.sdkVersion,
                runtimeCliVersion: input.imageRuntime.cliVersion,
                runtimeProfileScheme: input.imageRuntime.profileDigestScheme,
              }),
        });
        return launch;
      });
    },

    async warmLaunches(backend): Promise<WarmLaunchCounts> {
      const retiring = sql`${executions.desiredState} <> ${RUNNING}`;
      const polled = sql`${workerLaunches.warmFirstPolledAt} IS NOT NULL`;
      const issued = sql`${workerLaunches.nonceHash} IS NOT NULL`;
      const [row] = await db
        .select({
          reserved: sql<number>`count(*) FILTER (WHERE NOT ${retiring} AND NOT ${polled} AND NOT ${issued})::int`,
          starting: sql<number>`count(*) FILTER (WHERE NOT ${retiring} AND NOT ${polled} AND ${issued})::int`,
          ready: sql<number>`count(*) FILTER (WHERE NOT ${retiring} AND ${polled})::int`,
          retiring: sql<number>`count(*) FILTER (WHERE ${retiring})::int`,
        })
        .from(workerLaunches)
        .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
        .where(
          and(
            isNull(workerLaunches.slotReleasedAt),
            unassignedWarm(),
            eq(workerLaunches.backend, backend),
          ),
        );
      return {
        reserved: row?.reserved ?? 0,
        starting: row?.starting ?? 0,
        ready: row?.ready ?? 0,
        retiring: row?.retiring ?? 0,
      };
    },

    async retireWarm(executionId): Promise<boolean> {
      return db.transaction(async (tx) => {
        // The launch row first, as every path that moves a launch takes it:
        // whether a session was given is judged under its lock.
        const [launch] = await tx
          .select({ executionId: workerLaunches.executionId })
          .from(workerLaunches)
          .where(
            and(
              eq(workerLaunches.executionId, executionId),
              isNull(workerLaunches.slotReleasedAt),
              unassignedWarm(),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch) return false;
        const asked = await tx
          .update(executions)
          .set({ desiredState: TERMINATED })
          .where(
            and(
              eq(executions.id, executionId),
              eq(executions.desiredState, RUNNING),
            ),
          )
          .returning({ id: executions.id });
        return asked.length === 1;
      });
    },
  };
}
