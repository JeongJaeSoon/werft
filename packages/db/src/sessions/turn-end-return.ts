import {
  checkpointBlockReasonSchema,
  parseSessionId,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  checkpointReasonHoldsWork,
  holdSecondsFor,
  returnsSlotAtTurnEnd,
  SEAT_RULES,
  type SeatSettings,
  type SessionBudget,
  slotMayGoBack,
  startedWithNoOneWaiting,
  type WorkerFence,
} from "@werft-ai/platform";
import { and, eq, inArray, not, type SQL, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW_EPOCH_MS, dbNow, parseDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { heldByPlan } from "../scheduler/index.ts";
import {
  attempts,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import {
  type AttemptRow,
  fencedAttempt,
  leaseHeld,
  type SessionRow,
} from "./fence.ts";
import { awaitingLaunch, readLineFacts, workRanLong } from "./line-facts.ts";
import { turnQueueRead } from "./queue-keys.ts";
import { holdsExecutionSlot } from "./warm-launches.ts";

/**
 * Whether a session takes no new turn, whatever waits for it; the turn its
 * attempt already holds is still that attempt's to finish.
 */
export function newTurnHeld(
  session: Pick<
    SessionRow,
    | "admissionState"
    | "takeoverRequiredAt"
    | "sourceDeletedAt"
    | "checkpointPendingReason"
  >,
  overBudget: boolean,
): boolean {
  const pending = session.checkpointPendingReason;
  // Read first, whatever else holds the turn: a reason this build does not
  // know is an error, not a turn handed out.
  const pendingHoldsWork =
    pending !== null &&
    checkpointReasonHoldsWork(checkpointBlockReasonSchema.parse(pending));
  return (
    // Pausing (or any state but active) admits nothing new.
    session.admissionState !== "active" ||
    // A turn this attempt already holds is finished whatever it costs;
    // only a new one is refused.
    overBudget ||
    session.takeoverRequiredAt !== null ||
    // Nor one of a session a deleted source stopped: the turn this
    // attempt holds is interrupted, and the session drains to paused.
    session.sourceDeletedAt !== null ||
    // Nor a turn queued before the session stopped taking new ones (a
    // transcript past the limits, or a mirror failure that outranked
    // it): it would run on a session no checkpoint can carry.
    pendingHoldsWork
  );
}

/** Over `worker_launches`: its worker was asked to go, or says it is going. */
export function workerLeaving(): SQL {
  return sql`(${workerLaunches.drainRequestedAt} IS NOT NULL OR EXISTS (
      SELECT 1 FROM ${attempts}
      WHERE ${attempts.id} = ${workerLaunches.claimedAttemptId}
        AND ${attempts.state} = 'draining'
    ))`;
}

/** Over `worker_launches`: a poll told its worker of the handover asked. */
export function seatHandoverTold(): SQL {
  return sql`(${workerLaunches.handoverToldAt} >= ${workerLaunches.handoverRequestedAt})`;
}

/**
 * Over `worker_launches`: when the seat handover asked of it was last heard
 * of. The time a poll told its worker, which is never before the ask; until
 * then the ask's own, whatever an earlier ask left in the told time.
 */
export function seatHandoverHeardAt(): SQL {
  return sql`GREATEST(${workerLaunches.handoverRequestedAt}, ${workerLaunches.handoverToldAt})`;
}

/**
 * Over `worker_launches`: a seat handover asked of it still counts as its
 * slot coming back, last heard of within `SEAT_RULES.handoverUntoldMs`. Past
 * that a worker told is left to finish its capture, and is a handover under
 * way no longer.
 */
export function seatHandoverComing(): SQL {
  const counted = sql.raw(`${SEAT_RULES.handoverUntoldMs} * interval '1 ms'`);
  return sql`(${workerLaunches.handoverRequestedAt} IS NOT NULL
    AND ${seatHandoverHeardAt()} > clock_timestamp() - ${counted})`;
}

/**
 * A held slot on its way back, as a condition on `worker_launches`: its
 * worker was asked to go, says it is going, or was asked to hand its seat
 * over (`seatHandoverComing`), and no turn is open on its session. A
 * scheduler pass and a turn's end both count these, so neither frees a
 * second slot for a session one is already coming back for.
 */
export function slotOnItsWayBack(): SQL {
  return sql`(
    (${workerLeaving()} OR ${seatHandoverComing()})
    AND NOT EXISTS (
      SELECT 1 FROM ${turns}
      WHERE ${turns.sessionId} = ${workerLaunches.sessionId}
        AND ${inArray(turns.status, OPEN_TURN_STATUSES)}
    )
  )`;
}

/**
 * Serializes the turn ends that give a slot back, so two at once count
 * each other's slot as on its way and free one slot for one session in
 * line. Lock order: always after the session row a next-input holds, and
 * no row lock is taken under it. Only `handsSlotBack` takes it: a
 * scheduler pass, `requestIdleStop` and `requestDrain` lock a launch and
 * then its session, `reserveLaunch` its own advisory lock and then a
 * session, and none of them this one, so no order crosses it.
 */
export const TURN_END_RETURN_LOCK = "sessions:turn_end_return";

/**
 * Whether the attempt gives its slot back instead of taking the session's
 * next queued turn, under the session lock the caller's fence holds. It
 * does when `returnsSlotAtTurnEnd` says so of what is read here; the
 * attempt is then `draining`, which is all that is written: the launch row
 * is another lock order's. An attempt handed no turn yet is at no turn's
 * end and keeps its slot. The lock above is taken only on the way to
 * giving back, and the line is read only once someone waits in it and the
 * slot may go at all, so an ordinary turn's end costs one or two reads.
 */
export async function handsSlotBack(
  tx: Database,
  input: {
    fence: WorkerFence;
    session: SessionRow;
    attempt: Pick<
      AttemptRow,
      "executionId" | "executionGeneration" | "leaseExpiresAt"
    >;
    /** The queued turn the attempt would be handed. */
    turn: Pick<
      typeof turns.$inferSelect,
      | "queueOwner"
      | "queueSource"
      | "sentByPerson"
      | "requesterKind"
      | "requesterAuth"
    >;
    seats: SeatSettings | undefined;
    budget: SessionBudget;
  },
): Promise<boolean> {
  const { attempt, seats, session } = input;
  if (seats === undefined) return false;
  const holdMs = holdSecondsFor(seats) * 1_000;
  const mine = {
    sessionId: parseSessionId(session.id),
    owner:
      input.turn.queueOwner ??
      queueOwnerKeySchema.parse(`session:${session.id}`),
    source: input.turn.queueSource ?? queueSourceKeySchema.parse("chat"),
  };
  // A session held by its launch plan is in line but nothing can be launched
  // for it: handing the slot back would leave it idle for the held one.
  const inLine = and(
    awaitingLaunch(tx, input.budget),
    not(heldByPlan(sessions.id)),
  ) as SQL;
  const longWork = { turnSec: seats.longTurnSec };
  const judged = async (): Promise<boolean> => {
    const [someone] = await tx
      .select({ sessionId: unassignedSessions.sessionId })
      .from(unassignedSessions)
      .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
      .where(inLine)
      .limit(1);
    if (someone === undefined) return false;
    // Only a turn's end gives a slot back. A worker handed no turn yet
    // takes its first, however long its launch took: giving the slot back
    // before it sends the slot round the line with no turn run.
    const [handed] = await tx
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, session.id),
          eq(turns.attemptId, input.fence.attemptId),
        ),
      )
      .limit(1);
    if (handed === undefined) return false;
    const isMine = sql`${workerLaunches.executionId} = ${attempt.executionId}
      AND ${workerLaunches.generation} = ${attempt.executionGeneration}`;
    const [seat] = rowsOf<{
      held: number;
      coming_back: number;
      running: number;
      held_ms: number | null;
      now_ms: string;
      mine_long: boolean;
    }>(
      await tx.execute(sql`
        SELECT count(*)::int AS held,
          (count(*) FILTER (
            WHERE ${slotOnItsWayBack()} AND NOT (${isMine})
          ))::int AS coming_back,
          (count(*) FILTER (WHERE (
            SELECT ${turnQueueRead.owner} FROM ${turns}
            WHERE ${turns.sessionId} = ${workerLaunches.sessionId}
              AND ${inArray(turns.status, [...UNFINISHED_TURN_STATUSES])}
            ORDER BY ${turns.sequence}
            LIMIT 1
          ) = ${mine.owner}))::int AS running,
          (extract(epoch from (clock_timestamp() - max(
            ${workerLaunches.slotReservedAt}
          ) FILTER (WHERE ${isMine}))) * 1000)::float8 AS held_ms,
          ${DB_NOW_EPOCH_MS} AS now_ms,
          ${workRanLong(session.id, longWork)} AS mine_long
        FROM ${workerLaunches}
        WHERE ${holdsExecutionSlot()}
      `),
    );
    if (seat === undefined) return false;
    // A launch from before the reservation time was kept has held its slot
    // for no time anyone can tell: only its owner running many can give it
    // back.
    const heldMs = seat.held_ms ?? 0;
    const settings = {
      slotLimit: seats.slotLimit,
      ownerSharePercent: seats.ownerSharePercent,
      heldMs,
      holdMs,
    };
    if (!slotMayGoBack({ ...settings, running: seat.running })) return false;
    const free = Math.max(0, seats.slotLimit - seat.held);
    const line = await readLineFacts(tx, {
      // Past the free and returning slots one more session decides it, and
      // they may all be one owner's from one source.
      limit: free + seat.coming_back + 1,
      excluding: [],
      eligible: inLine,
      longWork,
    });
    return returnsSlotAtTurnEnd({
      ...settings,
      free,
      returning: seat.coming_back,
      owners: line.owners,
      waiting: line.waiting,
      // Long as the line will read the session once it waits there; a turn
      // a person sent next is short work all the same, and one a bot or a
      // wait started is long work.
      session: {
        ...mine,
        long:
          !input.turn.sentByPerson &&
          (seat.mine_long === true || startedWithNoOneWaiting(input.turn)),
      },
      now: parseDbNow(seat.now_ms),
      // A session with a turn no checkpoint covers would go to an operator,
      // not to its next worker.
      covered:
        session.checkpointPendingReason === null &&
        !contextGap(session, await contextCoverage(tx, session)),
    });
  };
  if (!(await judged())) return false;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${TURN_END_RETURN_LOCK}))`,
  );
  // Waiting for the lock may have outlasted the lease, and whoever held it
  // may have given the slot this one would have: both are judged again.
  const at = await dbNow(tx);
  if (!leaseHeld(attempt, at) || !(await judged())) return false;
  const written = await tx
    .update(attempts)
    .set({ state: "draining" })
    .where(fencedAttempt(input.fence, at))
    .returning({ id: attempts.id });
  return written.length === 1;
}
