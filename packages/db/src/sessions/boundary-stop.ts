import {
  type BOUNDARY_STOP_TURN_REASONS,
  type BoundaryStopReason,
  carriedFromSchema,
  TURN_RAN_LONG_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import type { ExecutionRef, WorkerFence } from "@werft-ai/platform";
import { and, desc, eq, isNotNull, isNull, lt, max, sql } from "drizzle-orm";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  events,
  executions,
  pendingRequests,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import { enqueueWithin } from "./enqueue.ts";
import { eventWithNeutralFields } from "./event-payload.ts";
import { fencedAttempt, type SessionRow } from "./fence.ts";
import {
  type ContinuationSources,
  carriedAuth,
  carryPushIntents,
} from "./parked-group.ts";
import { carriedTurnQueue } from "./queue-keys.ts";
import { recordEvent } from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";
import { turnStopAccepted } from "./turn-interrupts.ts";

export const TURN_YIELDED = "turn_yielded";
export const TURN_YIELD_RESUMED = "turn_yield_resumed";
export const TURN_RAN_LONG = "turn_ran_long";
export const TURN_WORKER_DRAINED = "turn_worker_drained";
export const TURN_DRAIN_HELD = "turn_drain_held";
/** Continuations in a row a drain may cut before any tool finished. */
const DRAIN_CONTINUATIONS_WITHOUT_PROGRESS = 3;
const CARRIED_BY_BOUNDARY_STOP = "boundary_stop";

const KEPT_AND_MAYBE_GONE =
  "Nothing is wrong. " +
  "The conversation, the commits and the files git does not ignore were " +
  "kept. Files git ignores (installed dependencies such as node_modules, " +
  "build caches), files outside the workspace and every process that was " +
  "running, a server started with nohup or & included, may be gone: check " +
  "before relying on them, and install, build or start again what is " +
  "missing. Continue from where you stopped.";

/**
 * What the turn that carries a stopped turn on is told. The engine was cut
 * before a tool it had asked for, so it reads this and asks again. A
 * checkpoint holds the conversation and what git does not ignore, and no
 * process: it names what may be missing. One text for both ends of the
 * stop, so it says "may": a turn carried on in the same worker lost nothing.
 */
export const BOUNDARY_STOP_CONTINUATION_MESSAGE = `This work was paused so that other work could run. ${KEPT_AND_MAYBE_GONE}`;

/**
 * The same for a turn that stopped because it ran long. Its worker carries
 * it on, so "may" holds here too: only a worker that left since (a drain, a
 * slot given back at the turn's end) lost what the checkpoint does not hold.
 */
export const LONG_RUN_CONTINUATION_MESSAGE = `This work ran for a long time, so it was paused between two steps and now goes on. ${KEPT_AND_MAYBE_GONE}`;

/**
 * The same for a turn whose worker was told to stop. Another worker carries
 * it on from the checkpoint, so what the checkpoint does not hold is gone.
 */
export const DRAIN_CONTINUATION_MESSAGE = `This work was paused between two steps because the machine it ran on was shutting down, and now goes on in another one. ${KEPT_AND_MAYBE_GONE}`;

/**
 * `requested`: the ask is written. `moved_on`: the launch, its worker or the
 * turn is no longer what was judged (released, draining, ended, asked or
 * declined already). `awaiting_input`: the turn waits on a person, whose
 * answer a park keeps. `uncovered`: a turn before it has no checkpoint, so a
 * worker gone with it would leave the session to an operator.
 */
export type BoundaryStopOutcome =
  | "requested"
  | "moved_on"
  | "awaiting_input"
  | "uncovered";

/**
 * Asks the turn running on `ref` to stop before its next tool. The launch
 * row first and then its session, as `requestDrain` and `requestIdleStop`
 * lock them, and the turn is judged again under both: a next-input, a
 * finalize or a poll of its worker holds the session lock, so either it ran
 * first and is seen here, or it reads the ask. Nothing is written but the
 * turn's own columns.
 */
export function requestBoundaryStop(
  db: Database,
  input: { ref: ExecutionRef; turnRowId: number; reason: BoundaryStopReason },
): Promise<BoundaryStopOutcome> {
  const { ref } = input;
  return db.transaction(async (tx) => {
    const [launch] = await tx
      .select({ claimedAttemptId: workerLaunches.claimedAttemptId })
      .from(workerLaunches)
      .where(
        and(
          eq(workerLaunches.executionId, ref.executionId),
          eq(workerLaunches.generation, ref.generation),
          isNotNull(workerLaunches.claimedAttemptId),
          isNull(workerLaunches.drainRequestedAt),
          isNull(workerLaunches.slotReleasedAt),
        ),
      )
      .limit(1)
      .for("update");
    if (!launch || launch.claimedAttemptId === null) return "moved_on";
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
      .select()
      .from(sessions)
      .where(eq(sessions.executionId, ref.executionId))
      .limit(1)
      .for("update");
    if (!session || session.admissionState !== "active") return "moved_on";
    const [turn] = await tx
      .select({ id: turns.id })
      .from(turns)
      .innerJoin(attempts, eq(attempts.id, turns.attemptId))
      .where(
        and(
          eq(turns.id, input.turnRowId),
          eq(turns.sessionId, session.id),
          eq(turns.attemptId, launch.claimedAttemptId),
          eq(turns.status, "running"),
          isNull(turns.boundaryStopRequestedAt),
          eq(attempts.state, "running"),
        ),
      )
      .limit(1);
    if (!turn) return "moved_on";
    const [waiting] = await tx
      .select({ requestId: pendingRequests.requestId })
      .from(pendingRequests)
      .where(
        and(
          eq(pendingRequests.turnId, turn.id),
          isNull(pendingRequests.settledAt),
          isNull(pendingRequests.parkedAt),
        ),
      )
      .limit(1);
    if (waiting) return "awaiting_input";
    if (
      session.checkpointPendingReason !== null ||
      contextGap(session, await contextCoverage(tx, session))
    ) {
      return "uncovered";
    }
    await tx
      .update(turns)
      .set({
        boundaryStopRequestedAt: DB_NOW,
        boundaryStopReason: input.reason,
      })
      .where(eq(turns.id, turn.id));
    return "requested";
  });
}

/**
 * Takes an ask for `reason` back while its turn still runs and its worker
 * has not declined it. One statement on the turn's own row: a finalize that
 * ended the turn first leaves nothing to take back, and one that comes after
 * ends a turn nothing was asked of. A worker that already cut for the ask
 * still ends its turn as stopped, and the turn is carried on all the same.
 */
export async function withdrawBoundaryStop(
  db: Database,
  turnRowId: number,
  reason: BoundaryStopReason,
): Promise<boolean> {
  const taken = await db
    .update(turns)
    .set({ boundaryStopRequestedAt: null, boundaryStopReason: null })
    .where(
      and(
        eq(turns.id, turnRowId),
        eq(turns.status, "running"),
        eq(turns.boundaryStopReason, reason),
        isNull(turns.boundaryStopDeclinedAt),
      ),
    )
    .returning({ id: turns.id });
  return taken.length > 0;
}

/**
 * The ask this attempt's running turn still owes an answer to: handed out
 * on every poll until the turn ends or its worker declines, as an interrupt
 * is, so a poll lost on the way loses nothing.
 */
export async function openBoundaryStopFor(
  tx: Database,
  input: Pick<WorkerFence, "sessionId" | "attemptId">,
) {
  const [row] = await openBoundaryStopQuery(tx, input);
  if (!row || row.requestedAt === null || row.reason === null) return null;
  return { ...row, requestedAt: row.requestedAt, reason: row.reason };
}

/** openBoundaryStopFor's read, unrun: a lock-free poll asks it under EXISTS. */
export function openBoundaryStopQuery(
  tx: Database,
  input: Pick<WorkerFence, "sessionId" | "attemptId">,
) {
  return tx
    .select({
      turnRowId: turns.id,
      turnSequence: turns.sequence,
      requestedAt: turns.boundaryStopRequestedAt,
      reason: turns.boundaryStopReason,
    })
    .from(turns)
    .where(openBoundaryStopWhere(input))
    .limit(1);
}

/** openBoundaryStopFor's conditions on turns. */
export function openBoundaryStopWhere(
  input: Pick<WorkerFence, "sessionId" | "attemptId">,
) {
  return and(
    eq(turns.sessionId, input.sessionId),
    eq(turns.attemptId, input.attemptId),
    eq(turns.status, "running"),
    isNotNull(turns.boundaryStopRequestedAt),
    isNull(turns.boundaryStopDeclinedAt),
  );
}

/**
 * The worker will not stop the turn there, or cannot read the ask at all:
 * the turn runs on and is not asked again. Under the session lock the
 * caller's fence holds.
 */
export async function declineBoundaryStop(
  tx: Database,
  turnRowId: number,
): Promise<void> {
  await tx
    .update(turns)
    .set({ boundaryStopDeclinedAt: DB_NOW })
    .where(
      and(
        eq(turns.id, turnRowId),
        isNotNull(turns.boundaryStopRequestedAt),
        isNull(turns.boundaryStopDeclinedAt),
      ),
    );
}

type BoundaryEndReason =
  | (typeof BOUNDARY_STOP_TURN_REASONS)[BoundaryStopReason]
  | typeof TURN_RAN_LONG_REASON
  | typeof TURN_WORKER_DRAINED_REASON;

/**
 * What each way of ending at a boundary does: what the turn that carries on
 * is told, the record left on the stream, and whether the worker stays to
 * take it. A new reason is a row here.
 */
const BOUNDARY_ENDS: Record<
  BoundaryEndReason,
  { message: string; record: string; workerStays?: true }
> = {
  [TURN_SLOT_YIELDED_REASON]: {
    message: BOUNDARY_STOP_CONTINUATION_MESSAGE,
    record: TURN_YIELDED,
  },
  [TURN_RAN_LONG_REASON]: {
    message: LONG_RUN_CONTINUATION_MESSAGE,
    record: TURN_RAN_LONG,
    workerStays: true,
  },
  [TURN_WORKER_DRAINED_REASON]: {
    message: DRAIN_CONTINUATION_MESSAGE,
    record: TURN_WORKER_DRAINED,
  },
};

/** Whether `reason` is the terminal reason of a turn a boundary stop ended. */
export function endedAtBoundary(
  reason: string | null,
): reason is BoundaryEndReason {
  return reason !== null && Object.hasOwn(BOUNDARY_ENDS, reason);
}

/**
 * Whether a turn ended for `reason` is accepted with no checkpoint: its
 * worker keeps the engine to carry it on. One told to stop leaves, so unsaved
 * it is refused and ends as the turn of a worker that went away.
 */
export function carriedOnUnsaved(reason: string | null): boolean {
  return endedAtBoundary(reason) && reason !== TURN_WORKER_DRAINED_REASON;
}

/**
 * A turn stopped at a boundary goes on by itself: a queued turn of the same
 * requester, owner and source, in line from now, told to continue, after
 * whatever its session already had queued. With the stopped turn's
 * checkpoint committed its worker is `draining` and goes, its slot with it,
 * and the session waits its place again; without one the same worker takes
 * the turn that carries on, and the slot stays. A turn that ran long asked
 * for no slot: its worker stays either way, and the slot goes back only as
 * any turn's end gives one back. The launch row is another lock order's and
 * is not written. Under the session lock of the finalize that ended the turn.
 */
async function carryStoppedTurnOn(
  tx: Database,
  input: {
    fence: WorkerFence;
    session: SessionRow;
    turnRowId: number;
    checkpointed: boolean;
    sources: ContinuationSources;
    at: Date;
  },
): Promise<void> {
  const { session } = input;
  const [stopped] = await tx
    .select({
      sequence: turns.sequence,
      terminalReason: turns.terminalReason,
      actorId: turns.actorId,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
      channel: turns.channel,
      callerChannel: turns.callerChannel,
      queueOwner: turns.queueOwner,
      queueSource: turns.queueSource,
    })
    .from(turns)
    .where(eq(turns.id, input.turnRowId));
  if (!stopped) throw new Error("The stopped turn is gone");
  if (!endedAtBoundary(stopped.terminalReason)) {
    throw new Error("The stopped turn did not end at a boundary");
  }
  const { message, record, workerStays } =
    BOUNDARY_ENDS[stopped.terminalReason];
  const [queuedAhead] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, session.id), eq(turns.status, "queued")))
    .limit(1);
  const [last] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(eq(turns.sessionId, session.id));
  const sequence = (last?.sequence ?? stopped.sequence) + 1;
  const [turn] = await tx
    .insert(turns)
    .values({
      sessionId: session.id,
      sequence,
      message,
      status: "queued",
      createdAt: sql`clock_timestamp()`,
      actorId: stopped.actorId,
      requesterKind: stopped.requesterKind,
      requesterId: stopped.requesterId,
      channel: stopped.channel,
      callerChannel: stopped.callerChannel,
      requesterAuth: carriedAuth(stopped.requesterAuth, {
        turn: String(stopped.sequence),
        reason: CARRIED_BY_BOUNDARY_STOP,
      }),
      sources: await input.sources.continuedSources(tx, session.id),
      ...(await carriedTurnQueue(tx, session.id, stopped)),
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("Failed to insert the turn that carries on");
  // A turn already queued runs first, and the checkpoint the pushes would be
  // pinned at then holds work they never asked for.
  await carryPushIntents(tx, input.sources.notices, {
    parkedTurnRowId: input.turnRowId,
    continuationRowId: turn.id,
    intervened: queuedAhead !== undefined,
  });
  await enqueueWithin(tx, {
    sessionId: session.id,
    turnId: turn.id,
    payload: { message },
  });
  if (input.checkpointed && !workerStays) {
    await tx
      .update(attempts)
      .set({ state: "draining" })
      .where(fencedAttempt(input.fence, input.at));
  }
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: record,
      continued_by: String(sequence),
    },
    turnRowId: input.turnRowId,
    now: input.at,
  });
}

/**
 * What becomes of a turn its finalize ended interrupted. One stopped at a
 * boundary is carried on by itself, unless a person also stopped it (their
 * stop stands) or drains keep cutting it before anything finishes: then it is
 * held for a person. Null for any other end. Under the session lock of the
 * finalize.
 */
export async function endTurnAtBoundary(
  tx: Database,
  input: {
    fence: WorkerFence;
    session: SessionRow;
    turn: { id: number; sequence: number };
    reason: string | null;
    checkpointed: boolean;
    sources: ContinuationSources;
    notices: Pick<SessionThreadNotices, "enqueueDrainHeldNotice">;
  },
): Promise<"carried" | "held" | null> {
  const { fence, turn } = input;
  if (!endedAtBoundary(input.reason)) return null;
  if (await turnStopAccepted(tx, turn.id)) return null;
  const at = await dbNow(tx);
  if (
    input.reason === TURN_WORKER_DRAINED_REASON &&
    (await drainStalled(tx, fence.sessionId, turn.id))
  ) {
    await holdDrainedTurn(tx, {
      fence,
      turnRowId: turn.id,
      turnSequence: turn.sequence,
      notices: input.notices,
      at,
    });
    return "held";
  }
  await carryStoppedTurnOn(tx, {
    fence,
    session: input.session,
    turnRowId: turn.id,
    checkpointed: input.checkpointed,
    sources: input.sources,
    at,
  });
  return "carried";
}

/**
 * Whether the turn a drain just cut is the third continuation in a row in
 * which no tool finished: carried on again it would likely go the same way,
 * so its session waits for a person. In a row is by the order turns ran: a
 * person's turn between a cut and its continuation, or a retried one, ends
 * the run. Read from the turns and their events, so it holds whichever server
 * asks. A call the cut refused is stored as `not_run`; one that ran and
 * failed is progress.
 */
async function drainStalled(
  tx: Database,
  sessionId: string,
  turnRowId: number,
): Promise<boolean> {
  const columns = {
    id: turns.id,
    requesterAuth: turns.requesterAuth,
    startedAt: turns.startedAt,
  };
  let [turn] = await tx
    .select(columns)
    .from(turns)
    .where(eq(turns.id, turnRowId));
  for (let n = 0; n < DRAIN_CONTINUATIONS_WITHOUT_PROGRESS; n += 1) {
    const from = carriedFromSchema.safeParse(
      (turn?.requesterAuth as { carried_from?: unknown } | null)?.carried_from,
    );
    if (!turn || !from.success) return false;
    if (from.data.reason !== CARRIED_BY_BOUNDARY_STOP) return false;
    const [finished] = await tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.sessionId, sessionId),
          eq(events.turnId, turn.id),
          eq(events.type, "tool_result"),
          sql`(${eventWithNeutralFields(sql`${events}`)})->'tool_result'->>'not_run' IS DISTINCT FROM 'true'`,
        ),
      )
      .limit(1);
    if (finished || !turn.startedAt) return false;
    const [before] = await tx
      .select({
        ...columns,
        sequence: turns.sequence,
        terminalReason: turns.terminalReason,
      })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, sessionId),
          lt(turns.startedAt, turn.startedAt),
        ),
      )
      .orderBy(desc(turns.startedAt))
      .limit(1);
    if (before?.sequence !== Number(from.data.turn)) return false;
    if (before.terminalReason !== TURN_WORKER_DRAINED_REASON) return false;
    turn = before;
  }
  return true;
}

/**
 * Ends a turn `drainStalled` judged: nothing is queued, its worker goes, and
 * the stream and the session's thread say why.
 */
async function holdDrainedTurn(
  tx: Database,
  input: {
    fence: WorkerFence;
    turnRowId: number;
    turnSequence: number;
    notices: Pick<SessionThreadNotices, "enqueueDrainHeldNotice">;
    at: Date;
  },
): Promise<void> {
  const { sessionId } = input.fence;
  await tx
    .update(attempts)
    .set({ state: "draining" })
    .where(fencedAttempt(input.fence, input.at));
  await recordEvent(tx, {
    sessionId,
    type: "system",
    payload: { type: "system", subtype: TURN_DRAIN_HELD },
    turnRowId: input.turnRowId,
    now: input.at,
  });
  await input.notices.enqueueDrainHeldNotice(tx, {
    sessionId,
    turnSequence: input.turnSequence,
  });
}

/**
 * The `turn_yield_resumed` record of a turn that starts to carry a yielded
 * turn on. Nothing for any other turn. Under the session lock of the
 * next-input that starts it.
 */
export async function recordYieldResumed(
  tx: Database,
  sessionId: string,
  turn: { id: number; requesterAuth: unknown },
  now: Date,
): Promise<void> {
  const from = carriedFromSchema.safeParse(
    (turn.requesterAuth as { carried_from?: unknown } | null)?.carried_from,
  );
  if (!from.success || from.data.reason !== CARRIED_BY_BOUNDARY_STOP) return;
  const [stopped] = await tx
    .select({ terminalReason: turns.terminalReason })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.sequence, Number(from.data.turn)),
      ),
    );
  if (stopped?.terminalReason !== TURN_SLOT_YIELDED_REASON) return;
  await recordEvent(tx, {
    sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: TURN_YIELD_RESUMED,
      yielded_turn: from.data.turn,
    },
    turnRowId: turn.id,
    now,
  });
}
