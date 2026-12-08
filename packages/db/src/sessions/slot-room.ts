import {
  type ExecutionBackend as ExecutionBackendKind,
  parseSessionId,
  TURN_SLOT_YIELDED_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import {
  type PersonWait,
  type PersonWaits,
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
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  executions,
  pendingRequests,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { requestBoundaryStop, withdrawBoundaryStop } from "./boundary-stop.ts";
import { turnQueueRead } from "./queue-keys.ts";
import { NOT_NOW_RETRY_MS } from "./timed-park.ts";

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

// An open request with a park time, of the session a launch row is joined
// to: one the pass that parks due requests would still park.
const parkableRequest = and(
  isNotNull(pendingRequests.parkAt),
  sql`${pendingRequests.expiresAt} > ${DB_NOW}`,
  isNull(pendingRequests.parkedAt),
  isNull(pendingRequests.resolvedAt),
  isNull(pendingRequests.settledAt),
);

/**
 * The scheduler store's part that asks running turns to give a slot up: a
 * long one to yield, one that waits on a person to park sooner.
 */
export function turnYieldStore(
  db: Database,
): Pick<
  SchedulerStore,
  | "runningTurns"
  | "requestTurnYield"
  | "withdrawTurnYield"
  | "personWaits"
  | "hastenPark"
> {
  return {
    async personWaits(backend: ExecutionBackendKind): Promise<PersonWaits> {
      const ofSession = (column: SQL) =>
        sql<string | null>`(
          SELECT min(${column}) FROM ${pendingRequests}
          WHERE ${pendingRequests.sessionId} = ${sessions.id}
            AND ${parkableRequest}
        )`;
      const rows = await db
        .select({
          executionId: workerLaunches.executionId,
          generation: workerLaunches.generation,
          sessionId: sessions.id,
          parking: sql<boolean>`${sessions.admissionState} = 'pausing'`,
          askedAt: ofSession(sql`${pendingRequests.createdAt}`),
          soon: sql<boolean>`${ofSession(sql`${pendingRequests.parkAt}`)} <= ${fromDbNow(NOT_NOW_RETRY_MS)}`,
        })
        .from(workerLaunches)
        .innerJoin(executions, eq(executions.id, workerLaunches.executionId))
        .innerJoin(
          sessions,
          eq(sessions.executionId, workerLaunches.executionId),
        )
        .where(
          and(
            isNull(workerLaunches.slotReleasedAt),
            eq(workerLaunches.backend, backend),
            isNotNull(workerLaunches.claimedAttemptId),
            eq(executions.desiredState, "running"),
            // A park the platform opened and its worker has not left for
            // yet, or a session nobody paused.
            or(
              and(
                eq(sessions.admissionState, "pausing"),
                eq(sessions.pauseReason, "awaiting_input"),
              ),
              and(
                eq(sessions.admissionState, "active"),
                isNull(sessions.pauseReason),
              ),
            ),
          ),
        );
      const later = rows
        .flatMap((row) =>
          row.parking || row.soon === true || row.askedAt === null
            ? []
            : [
                {
                  executionId: row.executionId,
                  generation: row.generation,
                  sessionId: parseSessionId(row.sessionId),
                  askedAt: new Date(row.askedAt),
                },
              ],
        )
        .sort(
          (a, b) =>
            a.askedAt.getTime() - b.askedAt.getTime() ||
            a.executionId.localeCompare(b.executionId),
        );
      return {
        parking: rows.filter((row) => row.parking || row.soon === true).length,
        later,
      };
    },

    async hastenPark(wait: PersonWait): Promise<boolean> {
      const moved = await db
        .update(pendingRequests)
        .set({ parkAt: DB_NOW })
        .where(
          and(
            eq(pendingRequests.sessionId, wait.sessionId),
            parkableRequest,
            sql`${pendingRequests.parkAt} > ${fromDbNow(NOT_NOW_RETRY_MS)}`,
          ),
        )
        .returning({ requestId: pendingRequests.requestId });
      return moved.length > 0;
    },

    async runningTurns(input: {
      backend: ExecutionBackendKind;
      afterSec: number;
    }): Promise<SlotTurn[]> {
      // By the database's clock against the turn's own start, as long work
      // is told.
      const ranSec = sql<number>`extract(epoch FROM ${DB_NOW} - ${turns.startedAt})`;
      // A turn carried on from another is in line from when it was carried;
      // its work was asked for when the first turn of the chain was.
      const requestedAt = sql<Date | string>`(
        WITH RECURSIVE chain(sequence, since, carried_from) AS (
          SELECT ${turns.sequence}, ${turnQueueRead.since},
            ${turns.requesterAuth} #>> '{carried_from,turn}'
          UNION ALL
          SELECT earlier.sequence,
            COALESCE(earlier.queue_since, earlier.created_at),
            earlier.requester_auth #>> '{carried_from,turn}'
          FROM chain
          JOIN ${turns} earlier
            ON earlier.session_id = ${turns.sessionId}
            AND earlier.sequence::text = chain.carried_from
            AND earlier.sequence < chain.sequence
        )
        SELECT since FROM chain ORDER BY sequence LIMIT 1)`;
      const yieldedRecently = sql<boolean>`EXISTS (
        SELECT 1 FROM ${turns} yielded
        WHERE yielded.session_id = ${turns.sessionId}
          AND yielded.terminal_reason = ${TURN_SLOT_YIELDED_REASON}
          AND yielded.ended_at > ${fromDbNow(-SEAT_RULES.yieldedRecentlyMs)})`;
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
          requestedAt,
          yieldedRecently,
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
          requestedAt: new Date(row.requestedAt),
          yieldedRecently: row.yieldedRecently === true,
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
