import {
  checkpointBlockReasonSchema,
  type ExecutionBackend as ExecutionBackendKind,
  parseSessionId,
  TURN_SLOT_YIELDED_REASON,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type BackgroundWaits,
  type DrainState,
  type ExecutionRef,
  LEAVES_UNSAVED,
  type PersonWait,
  type PersonWaits,
  type ReplacementDrainFacts,
  replacementWaits,
  type SchedulerStore,
  SEAT_RULES,
  type SeatHandoverOutcome,
  type SlotTurn,
  UNSAVED_RULES,
} from "@werft-ai/platform";
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import { DB_NOW, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  executions,
  pendingRequests,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { requestBoundaryStop, withdrawBoundaryStop } from "./boundary-stop.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import { DRAINING_STATES } from "./drain.ts";
import type { AttemptRow } from "./fence.ts";
import {
  personWaitsOnTurn,
  routineAsksForSeat,
  turnQueueRead,
} from "./queue-keys.ts";
import { NOT_NOW_RETRY_MS } from "./timed-park.ts";
import {
  seatHandoverComing,
  seatHandoverHeardAt,
  seatHandoverTold,
  slotOnItsWayBack,
  workerLeaving,
} from "./turn-end-return.ts";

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

const BACKGROUND_WRITER = checkpointBlockReasonSchema.enum.background_writer;

/**
 * Over a launch row joined to the session bound to it: an active session,
 * past its startup, that owes a checkpoint only because the attempt bound
 * here left background work running. Another reason (a publish that failed,
 * a workspace too large) would fail the capture a handover asks for too.
 */
function backgroundWork(): SQL {
  return sql`(${sessions.admissionState} = 'active'
    AND ${sessions.restoreAttemptId} IS DISTINCT FROM ${workerLaunches.claimedAttemptId}
    AND ${sessions.checkpointPendingReason} = ${BACKGROUND_WRITER}
    AND ${sessions.checkpointPendingAttemptId} = ${workerLaunches.claimedAttemptId})`;
}

/**
 * Over a launch row joined to the session bound to it: its worker may go
 * without what it cannot save, at once for a person who waits for its seat.
 * The session's thread was told `UNSAVED_RULES.toldMs` ago and its last turn
 * ended `UNSAVED_RULES.waitedMs` ago, and another session saved since the
 * thread was told: with nothing saved anywhere the store itself is in
 * trouble, and every worker would lose its work to it. `unsaved_told_at` is
 * set only once a save has failed, for a reason that holds no work back
 * (unsaved-leave.ts), so a save from before the store went down is no sign
 * that it is up.
 */
export function mayLeaveUnsaved(): SQL {
  return sql`COALESCE(${sessions.admissionState} = 'active'
    AND ${sessions.restoreAttemptId} IS DISTINCT FROM ${workerLaunches.claimedAttemptId}
    AND ${sessions.unsavedToldAt} <= ${fromDbNow(-UNSAVED_RULES.toldMs)}
    AND ${idleSince()} <= ${fromDbNow(-UNSAVED_RULES.waitedMs)}
    AND EXISTS (
      SELECT 1 FROM ${workerLaunches} other
      JOIN ${executions} ran ON ran.id = other.execution_id
      JOIN ${sessions} saved ON saved.id = ran.session_id
      WHERE (other.slot_released_at IS NULL OR other.slot_released_at > ${sessions.unsavedToldAt})
        AND saved.id <> ${sessions.id}
        AND saved.checkpoint_committed_at > ${sessions.unsavedToldAt}
    ), false)`;
}

/** Told to go so (`mayLeaveUnsaved`) once it could, and still here. */
function stayedUnsaved(): SQL {
  return sql`COALESCE(${workerLaunches.handoverToldAt} >= GREATEST(
    ${idleSince()} + ${UNSAVED_RULES.waitedMs}::double precision * interval '1 ms',
    ${sessions.unsavedToldAt} + ${UNSAVED_RULES.toldMs}::double precision * interval '1 ms'
  ), false)`;
}

/** A turn of the session a launch row is joined to is open or queued. */
function turnUnfinished(): SQL {
  return sql`EXISTS (
      SELECT 1 FROM ${turns}
      WHERE ${turns.sessionId} = ${sessions.id}
        AND ${inArray(turns.status, UNFINISHED_TURN_STATUSES)}
    )`;
}

/** Told of a handover since its last turn ended, and still here. */
export function stayedSinceLastTurn(): SQL {
  return sql`COALESCE(${workerLaunches.handoverToldAt} >= ${idleSince()}, false)`;
}

export const idleForSec = () =>
  sql<number>`extract(epoch FROM ${DB_NOW} - ${idleSince()})`;

/**
 * Whether the trusted checkpoint of a session leaves a turn it ran
 * uncovered: its worker gone now would leave the session to an operator,
 * not to its next input. Read under the session lock the caller holds.
 */
export async function sessionUncovered(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return !row || contextGap(row, await contextCoverage(tx, row));
}

/**
 * What a replacement drain answers when it leaves the worker of a launch
 * unasked (`replacementWaits`), under the launch and session locks that
 * drain holds; null when it is to ask. Unasked, nothing is written: the
 * request alone makes an idle worker stop its background work and capture
 * once. How long it has been idle is on the database's clock, from
 * `idleSince`. One that a pause or a close waits for while background work
 * holds its save is asked at once: that stop and capture is what they wait for,
 * and a worker of an older release makes neither by itself.
 */
export async function replacementLeavesUnasked(
  tx: Database,
  launch: { executionId: string },
  session: { id: string } | undefined,
  facts: Pick<ReplacementDrainFacts, "asked" | "busy" | "waitMs">,
): Promise<DrainState | null> {
  // Nothing is read of a worker no answer would leave alone.
  if (
    session === undefined ||
    !replacementWaits({ ...facts, uncovered: true, idleForMs: 0 })
  ) {
    return null;
  }
  const uncovered = await sessionUncovered(tx, session.id);
  const [row] = await tx
    .select({
      idleForSec: idleForSec(),
      held: sql<boolean>`${inArray(sessions.admissionState, DRAINING_STATES)}
        AND ${sessions.checkpointPendingReason} IS NOT DISTINCT FROM 'background_writer'`,
    })
    .from(workerLaunches)
    .innerJoin(sessions, eq(sessions.executionId, workerLaunches.executionId))
    .where(eq(workerLaunches.executionId, launch.executionId))
    .limit(1);
  if (row?.held) return null;
  const waits = replacementWaits({
    ...facts,
    uncovered,
    idleForMs: Math.round(Number(row?.idleForSec ?? 0) * 1_000),
  });
  return waits
    ? { awaitsCheckpoint: true, busy: false, overdue: false, requestedForMs: 0 }
    : null;
}

/**
 * The scheduler store's part that hands an idle worker's seat to a waiting
 * person: the workers whose session left background work running, those that
 * may go without what they cannot save (none unless `leaves`), and the ask
 * to do so.
 */
export function seatHandoverStore(
  db: Database,
  leaves: boolean = LEAVES_UNSAVED,
): Pick<
  SchedulerStore,
  | "backgroundWaits"
  | "seatAskerInLine"
  | "requestSeatHandover"
  | "withdrawSeatHandover"
> {
  const ofLaunch = (ref: ExecutionRef) =>
    and(
      eq(workerLaunches.executionId, ref.executionId),
      eq(workerLaunches.generation, ref.generation),
      isNull(workerLaunches.slotReleasedAt),
    );
  const goesUnsaved = () => (leaves ? mayLeaveUnsaved() : sql`false`);
  return {
    async backgroundWaits(backend): Promise<BackgroundWaits> {
      const rows = await db
        .select({
          executionId: workerLaunches.executionId,
          generation: workerLaunches.generation,
          sessionId: sessions.id,
          background: sql<boolean>`${backgroundWork()}`,
          busy: sql<boolean>`${turnUnfinished()}`,
          stayed: sql<boolean>`${stayedSinceLastTurn()}`,
          unsaved: sql<boolean>`${goesUnsaved()}`,
          stayedUnsaved: sql<boolean>`${stayedUnsaved()}`,
          idleForSec: idleForSec(),
          asked: sql<boolean>`${workerLaunches.handoverRequestedAt} IS NOT NULL`,
          told: sql<boolean>`COALESCE(${seatHandoverTold()}, false)`,
          heardForSec: sql<number>`extract(epoch FROM ${DB_NOW} - ${seatHandoverHeardAt()})`,
          coming: sql<boolean>`${seatHandoverComing()}`,
          leaving: sql<boolean>`${workerLeaving()}`,
          onItsWay: sql<boolean>`${slotOnItsWayBack()}`,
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
          ),
        );
      const ms = (seconds: number) => Math.round(Number(seconds) * 1_000);
      const worker = (row: (typeof rows)[number]) => ({
        executionId: row.executionId,
        generation: row.generation,
        sessionId: parseSessionId(row.sessionId),
      });
      // A worker told of the handover and on its way out brings a waiting
      // person's slot, as one still stopping its work does
      // (`seatsHandedOver`): it stays an ask, and is no slot the line shares.
      // Told longer ago than a handover counts, it goes as any worker does.
      const handing = (row: (typeof rows)[number]) =>
        row.asked && row.told === true && row.coming === true;
      // Background work not stopped yet is stopped first: its capture may
      // still save everything.
      const stops = (row: (typeof rows)[number]) =>
        row.background && !row.stayed;
      return {
        workers: rows
          .filter(
            (row) =>
              (row.background || row.unsaved) && !row.asked && !row.leaving,
          )
          .map((row) => {
            const unsaved = row.unsaved && !stops(row);
            return {
              ...worker(row),
              idleForMs: ms(row.idleForSec),
              busy: row.busy === true,
              stayed: unsaved ? row.stayedUnsaved : row.stayed,
              unsaved,
            };
          }),
        asked: rows
          .filter((row) => row.asked && (!row.leaving || handing(row)))
          .map((row) => ({
            ...worker(row),
            told: row.told === true,
            heardForMs: ms(row.heardForSec),
          })),
        stopping: rows.filter(
          (row) => row.leaving && row.onItsWay && !handing(row),
        ).length,
      };
    },

    async seatAskerInLine(): Promise<boolean> {
      const [row] = await db
        .select({ found: sql<number>`1` })
        .from(turns)
        .innerJoin(
          unassignedSessions,
          eq(unassignedSessions.sessionId, turns.sessionId),
        )
        .where(
          and(
            eq(turns.status, "queued"),
            or(personWaitsOnTurn, routineAsksForSeat()),
            // Reserved a slot and not claimed yet: no longer in line.
            sql`NOT EXISTS (
              SELECT 1 FROM ${workerLaunches}
              WHERE ${workerLaunches.sessionId} = ${turns.sessionId}
                AND ${workerLaunches.slotReleasedAt} IS NULL)`,
          ),
        )
        .limit(1);
      return row !== undefined;
    },

    async requestSeatHandover(ref, idleSec): Promise<SeatHandoverOutcome> {
      return db.transaction(async (tx) => {
        // Launch, then session, as `requestIdleStop`: a next-input either
        // hands its turn out before the session lock is taken here, and the
        // worker is judged busy, or reads the ask and takes it back for the
        // turn it hands out.
        const [launch] = await tx
          .select({ executionId: workerLaunches.executionId })
          .from(workerLaunches)
          .where(
            and(
              ofLaunch(ref),
              isNotNull(workerLaunches.claimedAttemptId),
              isNull(workerLaunches.drainRequestedAt),
              isNull(workerLaunches.handoverRequestedAt),
            ),
          )
          .limit(1)
          .for("update");
        if (!launch) return "moved_on";
        const [execution] = await tx
          .select({ desiredState: executions.desiredState })
          .from(executions)
          .where(
            and(
              eq(executions.id, ref.executionId),
              eq(executions.generation, ref.generation),
            ),
          )
          .limit(1);
        if (execution?.desiredState !== "running") return "moved_on";
        const [session] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.executionId, ref.executionId))
          .limit(1)
          .for("update");
        if (session === undefined) return "moved_on";
        const [waits] = await tx
          .select({
            waits: sql<boolean>`NOT ${turnUnfinished()} AND ((
                ${backgroundWork()}
                AND NOT ${stayedSinceLastTurn()}
                AND ${idleForSec()} >= ${idleSec}::double precision
              ) OR (${goesUnsaved()} AND NOT ${stayedUnsaved()}))`,
          })
          .from(workerLaunches)
          .innerJoin(
            sessions,
            eq(sessions.executionId, workerLaunches.executionId),
          )
          .where(eq(workerLaunches.executionId, ref.executionId))
          .limit(1);
        if (waits?.waits !== true) return "not_waiting";
        await tx
          .update(workerLaunches)
          .set({ handoverRequestedAt: DB_NOW })
          .where(eq(workerLaunches.executionId, ref.executionId));
        // The idle worker's waiting poll reads it now.
        await notifyAfterCommit(tx, "session_events", session.id);
        return "requested";
      });
    },

    async withdrawSeatHandover(ref): Promise<boolean> {
      // One statement on the launch row: a poll that tells the worker holds
      // that row, and once it has, nothing here matches.
      const taken = await db
        .update(workerLaunches)
        .set({ handoverRequestedAt: null })
        .where(
          and(
            ofLaunch(ref),
            isNotNull(workerLaunches.handoverRequestedAt),
            sql`NOT COALESCE(${seatHandoverTold()}, false)`,
          ),
        )
        .returning({ executionId: workerLaunches.executionId });
      return taken.length > 0;
    },
  };
}

/**
 * The slots a seat handover gave back within `SEAT_RULES.yieldEntrustMs`:
 * launches told of the ask that left while it stood. A worker that stayed
 * and went later had its ask taken back, and is none of them. `handedOverLeft`
 * are those no session took since: each launch reserved after one, a warm
 * worker given to a session too, takes the oldest.
 */
export async function seatsHandedOver(
  db: Database,
): Promise<{ handedOver: number; handedOverLeft: number }> {
  const back = (
    await db
      .select({ at: workerLaunches.slotReleasedAt })
      .from(workerLaunches)
      .where(
        and(
          isNotNull(workerLaunches.handoverToldAt),
          seatHandoverTold(),
          sql`${workerLaunches.slotReleasedAt} > ${fromDbNow(-SEAT_RULES.yieldEntrustMs)}`,
        ),
      )
      .orderBy(workerLaunches.slotReleasedAt)
  ).flatMap(({ at }) => at ?? []);
  const [first] = back;
  if (first === undefined) return { handedOver: 0, handedOverLeft: 0 };
  const taken = await db
    .select({ at: workerLaunches.createdAt })
    .from(workerLaunches)
    .where(
      and(
        gt(workerLaunches.createdAt, first),
        isNotNull(workerLaunches.sessionId),
        // True of each of them, and what the table has indexes for.
        or(
          isNull(workerLaunches.slotReleasedAt),
          gt(workerLaunches.slotReleasedAt, first),
        ),
      ),
    )
    .orderBy(workerLaunches.createdAt);
  const open = [...back];
  for (const { at } of taken) {
    const [oldest] = open;
    if (oldest !== undefined && oldest < at) open.shift();
  }
  return { handedOver: back.length, handedOverLeft: open.length };
}

/** What a next-input answer carries when its poll tells of a handover. */
const STOP_BACKGROUND = { stopBackground: true } as const;
/** And when its poll could not read the ask: the launch row was held. */
const HANDOVER_UNREAD = { handoverUnread: true } as const;

/** What the scheduler asked of the launch an attempt is bound to. */
export async function launchAsks(
  tx: Database,
  attempt: Pick<AttemptRow, "executionId" | "executionGeneration">,
): Promise<{ drain: boolean; handover: boolean }> {
  const [launch] = await tx
    .select({
      drainRequestedAt: workerLaunches.drainRequestedAt,
      handoverRequestedAt: workerLaunches.handoverRequestedAt,
    })
    .from(workerLaunches)
    .where(
      and(
        eq(workerLaunches.executionId, attempt.executionId),
        eq(workerLaunches.generation, attempt.executionGeneration),
      ),
    )
    .limit(1);
  return {
    drain: launch?.drainRequestedAt != null,
    handover: launch?.handoverRequestedAt != null,
  };
}

/**
 * Over `worker_launches`, for the poll that waits: the launch was asked to
 * drain, or a seat handover asked of it has not been told yet.
 */
export function launchAskUnread(): SQL {
  return sql`(${workerLaunches.drainRequestedAt} IS NOT NULL OR (
      ${workerLaunches.handoverRequestedAt} IS NOT NULL
      AND NOT COALESCE(${seatHandoverTold()}, false)
    ))`;
}

/**
 * What a next-input poll does about the seat handover asked of its launch,
 * under the session lock its fence holds, as what its answer carries beside
 * no input; null leaves the poll to hand out what it would. Told
 * (`stopBackground`): no turn of the session is open or queued, the worker
 * was not told yet and the ask still counts as its slot coming, so this
 * poll tells it and the time is written. Otherwise the ask is over and is
 * taken back: a turn came first, and the session talks again; the worker
 * was told and polls again, so it stayed (its capture failed, it stops for
 * no one, or it dropped the answer); or no poll came within
 * `SEAT_RULES.handoverUntoldMs`, and the scheduler asked another worker for
 * the person since. Unread (`handoverUnread`): the launch row is another
 * transaction's right now, so this read hands out nothing and the poll
 * reads again at its next wake. The launch row is locked without waiting:
 * the scheduler locks it before the session, so waiting for it under the
 * session lock could never end. Each read that found it held is logged at
 * debug with how many did since the process started.
 */
export function seatHandoverPolls(logger?: Pick<StructuredLogger, "debug">) {
  let missed = 0;
  return async (
    tx: Database,
    attempt: Pick<
      AttemptRow,
      "executionId" | "executionGeneration" | "id" | "sessionId"
    >,
  ): Promise<typeof STOP_BACKGROUND | typeof HANDOVER_UNREAD | null> => {
    const ofLaunch = and(
      eq(workerLaunches.executionId, attempt.executionId),
      eq(workerLaunches.generation, attempt.executionGeneration),
    );
    const [launch] = await tx
      .select({
        asked: sql<boolean>`${workerLaunches.handoverRequestedAt} IS NOT NULL`,
        told: sql<boolean>`COALESCE(${seatHandoverTold()}, false)`,
        coming: sql<boolean>`${seatHandoverComing()}`,
      })
      .from(workerLaunches)
      .where(ofLaunch)
      .limit(1)
      .for("update", { skipLocked: true });
    if (launch === undefined) {
      missed += 1;
      logger?.debug("Seat handover not read; its launch row is held", {
        session_id: attempt.sessionId,
        attempt_id: attempt.id,
        execution_id: attempt.executionId,
        missed,
      });
      return HANDOVER_UNREAD;
    }
    if (!launch.asked) return null;
    const [turn] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, attempt.sessionId),
          inArray(turns.status, UNFINISHED_TURN_STATUSES),
        ),
      )
      .limit(1);
    if (launch.told || !launch.coming || turn !== undefined) {
      await tx
        .update(workerLaunches)
        .set({ handoverRequestedAt: null })
        .where(ofLaunch);
      return null;
    }
    await tx
      .update(workerLaunches)
      .set({ handoverToldAt: DB_NOW })
      .where(ofLaunch);
    return STOP_BACKGROUND;
  };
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
