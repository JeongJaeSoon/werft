import {
  type ExecutionBackend as ExecutionBackendKind,
  parseSessionId,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import {
  type LongWorkTimes,
  type SchedulerStore,
  SEAT_RULES,
  type SlotTurn,
} from "@werft-ai/platform";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  executions,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { requestBoundaryStop, withdrawBoundaryStop } from "./boundary-stop.ts";
import { sessionRanLong } from "./line-facts.ts";
import { turnQueueRead } from "./queue-keys.ts";

/**
 * Over a launch row joined to the session bound to it: the worker is idle.
 * An active session, past its startup (a worker that has not polled yet is
 * still restoring), whose last checkpoint committed, with no turn open —
 * one awaiting a person's answer is open — or queued.
 */
export function idleWorkerCondition(): SQL {
  return sql`${sessions.admissionState} = 'active'
    AND ${sessions.restoreAttemptId} IS DISTINCT FROM ${workerLaunches.claimedAttemptId}
    AND ${sessions.checkpointPendingReason} IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM ${turns}
      WHERE ${turns.sessionId} = ${sessions.id}
        AND ${inArray(turns.status, UNFINISHED_TURN_STATUSES)}
    )`;
}

/** The later of its launch's reservation and the session's last turn end. */
export function idleSince(): SQL<string> {
  return sql<string>`GREATEST(${workerLaunches.slotReservedAt}, (
    SELECT max(${turns.endedAt}) FROM ${turns}
    WHERE ${turns.sessionId} = ${sessions.id}
  ))`;
}

/** The scheduler store's part that asks running turns to give a slot up. */
export function turnYieldStore(
  db: Database,
): Pick<
  SchedulerStore,
  "runningTurns" | "requestTurnYield" | "withdrawTurnYield"
> {
  return {
    async runningTurns(input: {
      backend: ExecutionBackendKind;
      afterSec: number;
      longWork?: LongWorkTimes;
    }): Promise<SlotTurn[]> {
      const times = input.longWork ?? {
        turnSec: SEAT_RULES.longTurnSec,
        sessionSec: SEAT_RULES.longSessionSec,
      };
      // By the database's clock against the turn's own start, as long work
      // is told.
      const ranSec = sql<number>`extract(epoch FROM ${DB_NOW} - ${turns.startedAt})`;
      const rows = await db
        .select({
          executionId: workerLaunches.executionId,
          generation: workerLaunches.generation,
          sessionId: workerLaunches.sessionId,
          turnRowId: turns.id,
          owner: sql<QueueOwnerKey>`${turnQueueRead.owner}`,
          source: sql<QueueSourceKey>`${turnQueueRead.source}`,
          ranSec,
          asked: sql<boolean>`${turns.boundaryStopReason} = 'yield'`,
          long: sql<boolean>`(${turns.startedAt}
            <= ${DB_NOW} - ${times.turnSec}::double precision * interval '1 second'
            OR ${sessionRanLong(workerLaunches.sessionId, times)})`,
        })
        .from(workerLaunches)
        .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
        .innerJoin(attempts, eq(attempts.id, workerLaunches.claimedAttemptId))
        .innerJoin(
          turns,
          and(eq(turns.attemptId, attempts.id), eq(turns.status, "running")),
        )
        .where(
          and(
            isNull(workerLaunches.slotReleasedAt),
            isNull(workerLaunches.drainRequestedAt),
            eq(workerLaunches.backend, input.backend),
            eq(executions.desiredState, "running"),
            eq(attempts.state, "running"),
            isNotNull(turns.startedAt),
            isNull(turns.boundaryStopDeclinedAt),
            // Asked for another reason, it is no candidate and not ours to
            // take back.
            or(
              eq(turns.boundaryStopReason, "yield"),
              and(
                isNull(turns.boundaryStopRequestedAt),
                sql`${ranSec} >= ${input.afterSec}::double precision`,
              ),
            ),
          ),
        );
      return rows
        .flatMap((row) =>
          row.sessionId === null ? [] : [{ ...row, sessionId: row.sessionId }],
        )
        .map((row) => ({
          executionId: row.executionId,
          generation: row.generation,
          sessionId: parseSessionId(row.sessionId),
          turnRowId: row.turnRowId,
          owner: row.owner,
          source: row.source,
          ranMs: Math.round(Number(row.ranSec) * 1_000),
          asked: row.asked === true,
          long: row.long === true,
        }));
    },

    requestTurnYield: (turn) =>
      requestBoundaryStop(db, {
        ref: { executionId: turn.executionId, generation: turn.generation },
        turnRowId: turn.turnRowId,
        reason: "yield",
      }),

    withdrawTurnYield: (turn) =>
      withdrawBoundaryStop(db, turn.turnRowId, "yield"),
  };
}
