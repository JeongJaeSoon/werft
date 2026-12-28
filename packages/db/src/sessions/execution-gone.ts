import {
  CLOSING_ADMISSION_STATES,
  ENDED_ATTEMPT_STATES,
  KILL_RECEIPT_OPERATIONS,
  receiptActorSchema,
  TURN_WORKER_GONE_REASON,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type ConfirmExecutionGoneInput,
  type ConfirmExecutionGoneResult,
  launchNonceFingerprint,
  publicStatus,
  storedPendingReasonHoldsWork,
  WORKER_LEASE_LOST_END_REASON,
  WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/platform";
import {
  and,
  count,
  eq,
  inArray,
  isNull,
  min,
  notInArray,
  sql,
} from "drizzle-orm";
import {
  INPUT_RECEIPT_OPERATIONS,
  OPEN_TURN_STATUSES,
} from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  executions,
  idempotencyKeys,
  queueMessages,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerCredentials,
  workerLaunches,
} from "../schema.ts";
import { queueAchievementJudgment } from "./achievement-judgments.ts";
import {
  finishClose,
  recordDrainedTaskClose,
  retainedIfUnsaved,
} from "./close-control.ts";
import { closedSession } from "./closed-session.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import { earliestUnknownTurn } from "./control-locks.ts";
import type { ControlResultEvent } from "./control-observability.ts";
import {
  closeIfTerminated,
  terminateReceiptResult,
} from "./control-unit-of-work.ts";
import {
  type CutTurnPassedOver,
  type CutTurnRequesterParticipation,
  type CutTurnRetry,
  type CutTurnSession,
  retryCutTurn,
} from "./cut-turn-retry.ts";
import { sessionRests } from "./denial-rest.ts";
import { CLOSE, openDrainReceipt, PAUSE } from "./drain.ts";
import type { SessionRow } from "./fence.ts";
import type { OutsideStop, OutsideStopParticipation } from "./outside-stop.ts";
import {
  abandonUndeliveredParked,
  type ContinuationSources,
  closeParkedGroup,
} from "./parked-group.ts";
import {
  openPauseReceipt,
  pauseBlocker,
  pauseReceiptResult,
} from "./pause-control.ts";
import {
  abandonUndeliveredAnswers,
  closeWorkerRequests,
  recordLostInputWait,
} from "./pending-requests.ts";
import { awaitingInputAt } from "./pending-status.ts";
import { closeUnknownInputs, goOnOrRaiseGap } from "./recovery-control.ts";
import {
  recordStartupFailure,
  unsupportedFeaturesEndReason,
} from "./restore-failures.ts";
import {
  failResume,
  RESUME_LAUNCH_LIMIT,
  resumeLaunchesSpent,
} from "./resume-control.ts";
import { savedPointOf } from "./saved-point.ts";
import { wakeScheduler } from "./scheduler-wake.ts";
import { recordStatus, STATUS_OF_TURNS } from "./session-events.ts";
import {
  refuseWithoutSources,
  type SessionSourceParticipation,
} from "./source-participation.ts";
import {
  openTurnInterruptAsked,
  settleTurnInterrupts,
} from "./turn-interrupts.ts";

/*
 * The steps confirmExecutionGoneAtomic takes, in one transaction and in the
 * order it calls them. Each step expects the locks the steps before it took:
 * the launch row, then the session row, then the execution's attempts.
 */

/**
 * How a turn whose worker went away ends: its terminal reason, and the words
 * its receipt and the session's status event carry. The error code stays
 * WORKER_OWNERSHIP_LOST whatever the reason.
 */
export type LostWorkerTurnEnd = { reason: string; message: string };

/** A worker that gave its lease up by itself. */
export const WORKER_OWNERSHIP_LOST_END: LostWorkerTurnEnd = {
  reason: WORKER_OWNERSHIP_LOST_REASON,
  message:
    "the worker lost its lease before the turn was finalized; the session goes on from its last checkpoint",
};

/** A worker that went away with no word, where no person asked for the stop. */
export const WORKER_GONE_END: LostWorkerTurnEnd = {
  reason: TURN_WORKER_GONE_REASON,
  message:
    "the worker went away before the turn was finalized; the session goes on from its last checkpoint",
};

type Settled = { settled: ConfirmExecutionGoneResult };
type ExitTurn = { id: number; sequence: number };

export async function revokeCredentials(
  tx: Database,
  attemptId: string,
  now: Date,
) {
  await tx
    .update(workerCredentials)
    .set({ revokedAt: now })
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        isNull(workerCredentials.revokedAt),
      ),
    );
}

/**
 * Locks the launch row, then judges whether the exit is this caller's to
 * settle: a resource of an incarnation the caller never saw, or a launch the
 * scheduler is rebuilding, is answered here and nothing else is touched.
 */
export async function lockLaunchForExit(
  tx: Database,
  input: ConfirmExecutionGoneInput,
): Promise<
  | Settled
  | {
      launch:
        | {
            claimedAttemptId: string | null;
            replacementReason: string | null;
            sessionId: string | null;
            warm: boolean;
          }
        | undefined;
    }
> {
  const { executionId, incarnation } = input;
  const [launch] = await tx
    .select({
      claimedAttemptId: workerLaunches.claimedAttemptId,
      nonceHash: workerLaunches.nonceHash,
      replacementReason: workerLaunches.replacementReason,
      sessionId: workerLaunches.sessionId,
      warm: workerLaunches.warm,
    })
    .from(workerLaunches)
    .where(eq(workerLaunches.executionId, executionId))
    .limit(1)
    .for("update");
  if (
    incarnation !== undefined &&
    (!launch ||
      (launch.nonceHash ? launchNonceFingerprint(launch.nonceHash) : null) !==
        incarnation.nonceFingerprint ||
      (incarnation.claimed !== undefined &&
        (launch.claimedAttemptId !== null) !== incarnation.claimed))
  ) {
    // Judged under the row lock a create's credential issue and a
    // claim both take, so the caller's resource either is still the
    // launch's incarnation here or has been succeeded by one it never
    // saw — whose binding is not the caller's to end.
    return {
      settled: {
        sessionReleased: false,
        slotReleased: false,
        superseded: true,
      },
    };
  }
  if (
    launch &&
    launch.replacementReason !== null &&
    launch.claimedAttemptId === null
  ) {
    // The scheduler has committed to rebuilding this launch from its
    // intent and may be between the teardown and the create right
    // now. Its resource being gone is that plan in progress, not an
    // exit: releasing here would hand the session a new launch under
    // a new generation, which is exactly what the record exists to
    // prevent. A claimed launch is never rebuilt, so it stays
    // confirmable whatever the column says; so does one asked to go,
    // which is killed rather than rebuilt — a replacement recorded
    // after the terminate would otherwise hold its slot forever.
    const [execution] = await tx
      .select({ desiredState: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, executionId))
      .limit(1);
    if (execution?.desiredState !== "terminated") {
      return {
        settled: {
          deferred: true,
          sessionReleased: false,
          slotReleased: false,
        },
      };
    }
  }
  return { launch };
}

/**
 * Locks the session bound to the execution, then its attempts through the
 * ownership judgment. A worker that said it lost its lease is judged only
 * once that lease has run out too: until then nothing is settled.
 */
export async function lockSessionForExit(
  tx: Database,
  input: ConfirmExecutionGoneInput,
): Promise<
  Settled | { found: SessionRow | undefined; ownership: "lost" | "no" }
> {
  const { executionId } = input;
  const [found] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.executionId, executionId))
    .limit(1)
    .for("update");
  // Before the slot and the binding go back.
  const ownership = await ownershipLoss(tx, {
    executionId,
    sessionId: found?.id ?? null,
    said: input.endReason === WORKER_LEASE_LOST_END_REASON,
  });
  if (ownership === "waiting") {
    return {
      settled: {
        leasePending: true,
        sessionReleased: false,
        slotReleased: false,
      },
    };
  }
  return {
    found: found && (await closeIfTerminated(tx, found, input.now)),
    ownership,
  };
}

/**
 * Whether the worker of an execution seen gone gave its lease up by itself.
 * `lost` takes both halves: the scheduler saw it exit as a worker that lost
 * its lease (`said`, or the mark an earlier look left on the attempt), and
 * every lease the execution held has run out on the database clock, so the
 * server no longer counts it the owner either. `waiting`: it said so, but a
 * lease is still live under an open turn that nothing asked to kill; the mark
 * is left for the look that comes after the lease runs out. `no`: judged as
 * any other vanished worker.
 */
async function ownershipLoss(
  tx: Database,
  input: { executionId: string; sessionId: string | null; said: boolean },
): Promise<"lost" | "waiting" | "no"> {
  const held = await tx
    .select({
      endReason: attempts.endReason,
      leaseExpiresAt: attempts.leaseExpiresAt,
    })
    .from(attempts)
    .where(eq(attempts.executionId, input.executionId))
    .for("update");
  if (
    held.length === 0 ||
    !(
      input.said ||
      held.some((attempt) => attempt.endReason === WORKER_LEASE_LOST_END_REASON)
    )
  ) {
    return "no";
  }
  const at = await dbNow(tx);
  if (
    held.every((attempt) => attempt.leaseExpiresAt.getTime() < at.getTime())
  ) {
    return "lost";
  }
  if (input.sessionId === null) return "no";
  const [open] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .limit(1);
  // Nothing to judge: the exit settles now, as an idle worker's does.
  if (!open) return "no";
  // Nor is a kill asked of the execution held up: the stop or the fence
  // that asked for it settles now, as before.
  const [execution] = await tx
    .select({ desiredState: executions.desiredState })
    .from(executions)
    .where(eq(executions.id, input.executionId))
    .limit(1);
  if (execution?.desiredState === "terminated") return "no";
  await tx
    .update(attempts)
    .set({ endReason: WORKER_LEASE_LOST_END_REASON })
    .where(
      and(
        eq(attempts.executionId, input.executionId),
        notInArray(attempts.state, ENDED_ATTEMPT_STATES),
        isNull(attempts.endReason),
      ),
    );
  return "waiting";
}

/** One slot returns per launch, however many times the exit is seen. */
export async function releaseLaunchSlot(
  tx: Database,
  executionId: string,
  now: Date,
): Promise<boolean> {
  const slot = await tx
    .update(workerLaunches)
    .set({ slotReleasedAt: now })
    .where(
      and(
        eq(workerLaunches.executionId, executionId),
        isNull(workerLaunches.slotReleasedAt),
      ),
    )
    .returning({ executionId: workerLaunches.executionId });
  return slot.length === 1;
}

/** Returns when the execution was observed, never earlier than before. */
export async function observeExecutionTerminated(
  tx: Database,
  executionId: string,
  now: Date,
): Promise<{ observedAt: Date | null } | undefined> {
  const [observed] = await tx
    .update(executions)
    .set({
      observedState: "terminated",
      desiredState: "terminated",
      observedAt: sql`GREATEST(${executions.observedAt}, ${now})`,
    })
    .where(eq(executions.id, executionId))
    .returning({ observedAt: executions.observedAt });
  return observed;
}

/** Every attempt of the execution still open is lost, its credentials revoked. */
export async function endOpenAttempts(
  tx: Database,
  input: { executionId: string; endReason: string | undefined; now: Date },
): Promise<void> {
  const { executionId, now } = input;
  const open = await tx
    .update(attempts)
    .set({
      state: "lost",
      endedAt: now,
      // The mark an earlier look left says more than this one can.
      endReason: sql`COALESCE(${attempts.endReason}, ${input.endReason ?? "execution_gone"})`,
    })
    .where(
      and(
        eq(attempts.executionId, executionId),
        notInArray(attempts.state, ENDED_ATTEMPT_STATES),
      ),
    )
    .returning({ id: attempts.id });
  for (const attempt of open) {
    await revokeCredentials(tx, attempt.id, now);
  }
}

/** The session lock prevents new dispatch while this generation is fenced. */
export async function retireOffboardedAttempt(
  tx: Database,
  executionId: string,
  now: Date,
): Promise<void> {
  await endOpenAttempts(tx, {
    executionId,
    endReason: "requester_disabled",
    now,
  });
  await tx
    .update(executions)
    .set({ desiredState: "terminated" })
    .where(eq(executions.id, executionId));
  await wakeScheduler(tx, "released");
}

type LostTurnsInput = {
  sessionId: string;
  now: Date;
  controlResults: ControlResultEvent[];
};

/**
 * Whether a person asked for the stop this exit is the end of: the session
 * is being terminated or closed, its execution was revoked, or an interrupt
 * of an open turn still waits. Nobody can say what such a turn did, so it is
 * left unknown. Not read from the execution's desired state, which the lease
 * sweep writes as a person's terminate does.
 */
async function personAskedForStop(
  tx: Database,
  session: Pick<SessionRow, "id" | "admissionState" | "executionRevokedAt">,
): Promise<boolean> {
  return (
    session.admissionState === "stopping" ||
    session.admissionState === "closing" ||
    session.admissionState === "closed" ||
    session.executionRevokedAt !== null ||
    (await openTurnInterruptAsked(tx, session.id))
  );
}

/**
 * Which exits fail their open turns rather than leave them unknown, and how
 * those turns end: a worker that gave its lease up by itself, once that
 * lease has run out (`ownership` "lost"), and any other worker that went
 * away where no person asked for the stop. Each such turn's input may run
 * again by itself (retryCutTurn). A session a person ended has no next run,
 * so its turn is left unknown however the worker went.
 */
export async function failLostWorkerTurns(
  tx: Database,
  input: Omit<LostTurnsInput, "sessionId"> & {
    session: CutTurnSession;
    ownership: "lost" | "no";
    requesters: CutTurnRequesterParticipation;
  },
): Promise<{
  turns: ExitTurn[];
  end: LostWorkerTurnEnd | null;
  retry: CutTurnRetry | null;
  passedOver: { turnSequence: number; reason: CutTurnPassedOver }[];
}> {
  const { ownership, session, requesters, ...rest } = input;
  const end =
    ownership === "lost" &&
    !CLOSING_ADMISSION_STATES.includes(session.admissionState)
      ? WORKER_OWNERSHIP_LOST_END
      : (await personAskedForStop(tx, session))
        ? null
        : WORKER_GONE_END;
  if (end === null) return { turns: [], end, retry: null, passedOver: [] };
  const turns = await endLostWorkerTurns(tx, {
    ...rest,
    sessionId: session.id,
    end,
  });
  let retry: CutTurnRetry | null = null;
  const passedOver: { turnSequence: number; reason: CutTurnPassedOver }[] = [];
  for (const turn of turns) {
    const judged = await retryCutTurn(tx, {
      session,
      turnRowId: turn.id,
      requesters,
    });
    retry = judged.retry ?? retry;
    if (judged.passedOver !== null) {
      passedOver.push({
        turnSequence: turn.sequence,
        reason: judged.passedOver,
      });
    }
  }
  return { turns, end, retry, passedOver };
}

/**
 * Refuses the exit path, before any statement, without the surface's part in
 * sources or the routines' parts: judging a cut-off turn's requester, and a
 * run's tokens for the heavy token use pause.
 */
export function refuseExitWithoutSources(
  sources: Partial<SessionSourceParticipation> & {
    place?: unknown;
    routineOn?: unknown;
    routineRunTokensDue?: unknown;
  },
): void {
  refuseWithoutSources(sources, [
    "lockedDeletedSource",
    "directSourceEditedSince",
    "inputReadable",
    "continuedSources",
  ]);
  // Without it a turn's memory access could not be judged on its place.
  if (typeof sources.place !== "function") {
    throw new Error("the session runtime needs its surface's part in sources");
  }
  // Without it a cut-off turn of a routine's could run after the routine stopped.
  // Without the second a run past its routine's maximum would never pause.
  if (
    typeof sources.routineOn !== "function" ||
    typeof sources.routineRunTokensDue !== "function"
  ) {
    throw new Error("the session runtime needs the routines' part in sources");
  }
}

/**
 * One line per cut-off turn failLostWorkerTurns did not run again, to count
 * them by reason; once its transaction has committed.
 */
export function logCutTurnsPassedOver(
  logger: Pick<StructuredLogger, "info"> | undefined,
  passedOver:
    | {
        sessionId: string;
        turns: readonly { turnSequence: number; reason: CutTurnPassedOver }[];
      }
    | undefined,
): void {
  if (passedOver === undefined) return;
  for (const turn of passedOver.turns) {
    logger?.info("Cut-off turn not run again", {
      event: "turn.cut_retry_passed_over",
      session_id: passedOver.sessionId,
      turn_id: String(turn.turnSequence),
      reason: turn.reason,
    });
  }
}

/**
 * A worker that went away wrote nothing after it: its turn failed, ending
 * as `end` says, and the session goes on from its last checkpoint. Only a
 * turn that left no trace of reaching outside runs again by itself
 * (retryCutTurn); what any other did after that checkpoint is for a person
 * to check.
 */
export async function endLostWorkerTurns(
  tx: Database,
  input: LostTurnsInput & { end: LostWorkerTurnEnd },
): Promise<ExitTurn[]> {
  const { sessionId, now, end } = input;
  const lostTurns = await tx
    .update(turns)
    .set({
      status: "failed",
      endedAt: now,
      terminalReason: end.reason,
      errorCode: "WORKER_OWNERSHIP_LOST",
    })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  for (const turn of lostTurns) {
    input.controlResults.push(
      ...(await settleTurnInterrupts(tx, {
        sessionId,
        turnRowId: turn.id,
        turnSequence: turn.sequence,
        terminal: "failed",
        terminalReason: end.reason,
        at: now,
      })),
    );
  }
  if (lostTurns.length > 0) {
    // A terminal head would block delivery of what is queued behind it.
    await tx.delete(queueMessages).where(
      inArray(
        queueMessages.turnId,
        lostTurns.map((turn) => turn.id),
      ),
    );
    // `result` stays the acceptance response (receiptSchema.result).
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: { code: "WORKER_OWNERSHIP_LOST", message: end.message },
        updatedAt: now,
      })
      .where(
        and(
          inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
          eq(receipts.status, "accepted"),
          sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
          inArray(
            sql`${receipts.targetRef}->>'turn_id'`,
            lostTurns.map((turn) => String(turn.sequence)),
          ),
        ),
      );
  }
  return lostTurns;
}

/**
 * Any other turn that was handed to the execution and never finalized has
 * no knowable result now that the execution is gone. Saying nothing would
 * leave it looking like work in progress, so it is recorded as unknown here
 * and its input stays on the queue until an operator decides. The judgement
 * lives in the same transaction that removes the binding.
 */
export async function markUnresolvedTurns(
  tx: Database,
  input: {
    sessionId: string;
    now: Date;
    controlResults: ControlResultEvent[];
  },
): Promise<ExitTurn[]> {
  const { sessionId, now } = input;
  const unresolved = await tx
    .update(turns)
    .set({
      status: "outcome_unknown",
      outcomeUnknown: true,
      endedAt: now,
      terminalReason: "execution_gone",
    })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  for (const turn of unresolved) {
    input.controlResults.push(
      ...(await settleTurnInterrupts(tx, {
        sessionId,
        turnRowId: turn.id,
        turnSequence: turn.sequence,
        terminal: "outcome_unknown",
        terminalReason: "execution_gone",
        at: now,
      })),
    );
  }
  return unresolved;
}

/**
 * Requests the gone worker raised can never be answered by it; left open
 * they would keep the session reporting pending input forever. A parked one
 * was never the worker's to answer: it stays open.
 */
export async function closeGoneWorkerRequests(
  tx: Database,
  sessionId: string,
  now: Date,
): Promise<void> {
  const closed = await closeWorkerRequests(tx, sessionId, now);
  await abandonUndeliveredAnswers(tx, sessionId, now);
  await abandonUndeliveredParked(tx, sessionId, now);
  await recordLostInputWait(tx, { sessionId, closed, now });
}

/** The input receipt of each turn left unknown goes unknown with it. */
export async function markUnresolvedReceipts(
  tx: Database,
  input: { sessionId: string; unresolved: readonly ExitTurn[]; now: Date },
): Promise<void> {
  const { sessionId, now } = input;
  for (const turn of input.unresolved) {
    // `result` stays the acceptance response (receiptSchema.result).
    await tx
      .update(receipts)
      .set({
        status: "unknown",
        error: {
          code: "RECOVERY_REQUIRED",
          message: "execution ended before the turn was finalized",
        },
        updatedAt: now,
      })
      .where(
        and(
          inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
          eq(receipts.status, "accepted"),
          sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
          sql`${receipts.targetRef}->>'turn_id' = ${String(turn.sequence)}`,
        ),
      );
  }
}

export type ExitSettlement = Awaited<ReturnType<typeof judgeExitSettlement>>;

/**
 * Where the exit leaves the session, judged from what the steps before it
 * left: it reads, and writes nothing.
 */
export async function judgeExitSettlement(
  tx: Database,
  input: {
    session: SessionRow;
    launch: { claimedAttemptId: string | null } | undefined;
    unresolved: readonly ExitTurn[];
    lost: {
      turns: readonly ExitTurn[];
      end: LostWorkerTurnEnd | null;
      retry?: CutTurnRetry | null;
    };
  },
) {
  const { session, launch, unresolved } = input;
  const { turns: lostTurns, end: lostEnd } = input.lost;
  const lostRetry = input.lost.retry ?? null;
  // A session whose execution was revoked lands in `stopped`. A turn the
  // kill left unresolved still holds it for a recovery decision, as after
  // any other exit, but its status says stopped: the operator asked for the
  // stop, the session did not fail. A session a person already closed stays
  // closed, and one they were closing closes here whatever its worker left:
  // the unknown turn is recorded above, but nothing reopens the session.
  const stopping = session.admissionState === "stopping";
  const unresolvedStatus = stopping ? "stopped" : "failed";
  const closed = session.admissionState === "closed";
  const closedNow = session.admissionState === "closing";
  // A pause completes only here, on the observed absence, and only onto
  // a checkpoint that covers every turn that ran. One that cannot has
  // lost the only attempt that could still have committed it
  // the pause fails and the session is active again, as after any lost
  // worker, so a new one restores the last trusted checkpoint for the
  // queued input — unless that checkpoint leaves a turn behind, which
  // the context check below hands to an operator. A blocking pending reason (a dropped mirror batch, or
  // one this build does not know) cannot be carried on from, so that
  // one goes to an operator instead, as a cancel would.
  const pausing = session.admissionState === "pausing";
  const pauseBlockedBy =
    pausing && unresolved.length === 0
      ? await pauseBlocker(tx, session)
      : undefined;
  const paused = pauseBlockedBy === null;
  const pauseFailed = pauseBlockedBy !== undefined && pauseBlockedBy !== null;
  // Nor does a session a deleted source stopped go back to active: it
  // would sit there with nothing able to run or close it cleanly, so
  // it waits for an operator's close.
  const pauseFailedInto =
    storedPendingReasonHoldsWork(session.checkpointPendingReason) ||
    session.sourceDeletedAt !== null
      ? "recovery_required"
      : "active";
  // A worker that claimed a resuming session and ended before it
  // reported ready did not prove the checkpoint restores, nor that it
  // cannot: the session stays resuming and is signalled again until
  // RESUME_LAUNCH_LIMIT claimed launches have died that way, then an
  // operator decides. A launch that never claimed spends nothing. An
  // engine that lacks a feature the settings need fails it at once:
  // every launch would refuse the same way.
  const resumeClaimed =
    session.admissionState === "resuming"
      ? (launch?.claimedAttemptId ?? null)
      : null;
  const resumeUnsupported =
    resumeClaimed === null
      ? null
      : await unsupportedFeaturesEndReason(tx, resumeClaimed);
  const resumeFailed =
    resumeClaimed !== null &&
    (resumeUnsupported !== null ||
      (await resumeLaunchesSpent(tx, session.id)) >= RESUME_LAUNCH_LIMIT);
  // A session left taking work would hand its next input to a worker
  // that cannot restore the turns it ran. Judged here, where
  // the loss becomes certain, so it shows before anyone sends another
  // message; the claim gate stays the one that cannot be bypassed. A
  // failed pause lands here too: the pointer it could not advance is
  // exactly the one that leaves the last turn uncovered.
  const activeNow =
    session.admissionState === "active" ||
    (pauseFailed && pauseFailedInto === "active");
  const coverage =
    !closed && unresolved.length === 0 && activeNow
      ? await contextCoverage(tx, session)
      : null;
  // Not under a restart a person asked for: the turns this worker left
  // uncovered are the context given up, which the next claim writes off.
  const contextLost =
    coverage !== null &&
    session.contextRestartRequestedAt === null &&
    contextGap(session, coverage);
  // With a save to go on from it stays taking work, from there.
  const goesOnFromSave =
    contextLost &&
    (await savedPointOf(tx, {
      ...session,
      executionId: null,
      admissionState: "active",
    })) !== null;
  // The worker claimed and ended before it was ready for input: its
  // restore never reported ready, or it never asked for input
  // . Without counting it the session goes straight back in
  // line and the next worker fails the same way, one generation after
  // another. A resume counts its own launches; a pause, terminate,
  // close or revocation has taken the session out of `active`.
  const failedStartup =
    session.admissionState === "active" &&
    unresolved.length === 0 &&
    !contextLost &&
    launch?.claimedAttemptId != null &&
    session.restoreAttemptId === launch.claimedAttemptId
      ? launch.claimedAttemptId
      : null;
  // Where a lost turn leaves a session nothing below moves: taking
  // input with nothing running, as after an idle worker's end. Never
  // `failed`: the session did not fail, and no launch is counted.
  const [waiting] =
    lostTurns.length === 0 || closed
      ? []
      : await tx
          .select({ queued: count() })
          .from(turns)
          .where(
            and(eq(turns.sessionId, session.id), eq(turns.status, "queued")),
          );
  const lostInto =
    waiting === undefined
      ? null
      : waiting.queued > 0 && !(await sessionRests(tx, session.id))
        ? ("queued" as const)
        : ("idle" as const);
  return {
    unresolvedCount: unresolved.length,
    lostCount: lostTurns.length,
    cutTurn: lostTurns.at(-1)?.sequence ?? null,
    stopping,
    unresolvedStatus,
    closed,
    pausing,
    pauseBlockedBy,
    paused,
    closedNow,
    // The volume of a session closed over work no checkpoint holds.
    retained: closedNow ? await retainedIfUnsaved(tx, session) : null,
    pauseFailed,
    pauseFailedInto,
    resumeUnsupported,
    resumeFailed,
    activeNow,
    coverage,
    contextLost,
    goesOnFromSave,
    failedStartup,
    lostInto,
    lostEnd,
    lostRetry,
  } as const;
}

/**
 * The binding goes, the epoch moves, and the admission the judgment named.
 * Returns the status the session is left at.
 */
export async function writeExitSession(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  now: Date,
): Promise<SessionRow["status"]> {
  const {
    lostInto,
    closed,
    unresolvedCount,
    unresolvedStatus,
    stopping,
    paused,
    closedNow,
    pauseFailed,
    pauseFailedInto,
  } = settlement;
  const [written] = await tx
    .update(sessions)
    .set({
      podId: null,
      executionId: null,
      leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
      restoreAttemptId: null,
      updatedAt: now,
      ...(lostInto === null ? {} : { status: lostInto, lastTurnAt: now }),
      ...(closed
        ? {}
        : closedNow
          ? {
              ...closedSession(unresolvedCount > 0 ? "cut_drain" : "drain"),
              ...settlement.retained,
            }
          : unresolvedCount > 0
            ? {
                status: unresolvedStatus,
                admissionState: "recovery_required" as const,
              }
            : stopping
              ? {
                  status: "stopped" as const,
                  admissionState: "stopped" as const,
                }
              : paused
                ? { admissionState: "paused" as const }
                : pauseFailed
                  ? pauseFailedInto === "active"
                    ? {
                        admissionState: "active" as const,
                        status: STATUS_OF_TURNS,
                      }
                    : {
                        status: "failed" as const,
                        admissionState: "recovery_required" as const,
                      }
                  : {}),
    })
    .where(eq(sessions.id, session.id))
    .returning({ status: sessions.status });
  if (!written) throw new Error(`Session ${session.id} is gone`);
  return written.status;
}

/**
 * What the run's end leaves to judge or count: the achievement judgment of
 * a run that ended with nothing unknown, a startup that never got ready, a
 * resume that has spent its launches. Returns the startup's outcome.
 */
export async function settleRunEnd(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  now: Date,
) {
  const { unresolvedCount, stopping, paused, closedNow, closed } = settlement;
  // The run ended with nothing left unknown: idle between turns,
  // paused or closed. A pause or close of a session with no run has
  // nothing running to stop, and its last run already queued this.
  if (
    unresolvedCount === 0 &&
    !stopping &&
    (paused ||
      closedNow ||
      closed ||
      (session.admissionState === "active" && session.status === "idle"))
  ) {
    await queueAchievementJudgment(tx, session.id, { trigger: "idle" });
  }
  const startupOutcome =
    settlement.failedStartup === null
      ? null
      : await recordStartupFailure(tx, {
          session,
          attemptId: settlement.failedStartup,
          now,
        });
  if (settlement.resumeFailed && unresolvedCount === 0) {
    await failResume(tx, {
      sessionId: session.id,
      error: {
        code: "RECOVERY_REQUIRED",
        message:
          settlement.resumeUnsupported ??
          `${RESUME_LAUNCH_LIMIT} executions restoring the checkpoint ended before any reported ready`,
      },
      now,
    });
  }
  return startupOutcome;
}

/** The person a stored receipt actor names, if any. */
const receiptUserOf = (actor: unknown) =>
  receiptActorSchema.safeParse(actor).data?.actor_user_id ?? null;

/** The open pause receipt settles with the drain it waited on. */
export async function settlePauseReceipt(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  input: { observedAt: Date; told: OutsideStopParticipation },
): Promise<void> {
  const { observedAt } = input;
  const { pauseBlockedBy, pauseFailedInto } = settlement;
  // A person's pause is told once it is known how it came out. Of one that
  // waits for a person, a turn it cut has its own line, and a deleted source
  // leaves the thread nothing.
  const told: OutsideStop["kind"] | null = settlement.paused
    ? "paused"
    : !settlement.pauseFailed
      ? null
      : pauseFailedInto === "active" &&
          (!settlement.contextLost || settlement.goesOnFromSave)
        ? "pause_failed"
        : settlement.cutTurn === null && session.sourceDeletedAt === null
          ? "pause_blocked"
          : null;
  if (told !== null) {
    const [asked] = await tx
      .select({ id: receipts.id, actor: receipts.actor })
      .from(receipts)
      // A caller's pause has its key; the platform's own has none.
      .innerJoin(
        idempotencyKeys,
        and(
          eq(idempotencyKeys.principal, session.ownerId),
          eq(idempotencyKeys.operation, PAUSE),
          eq(idempotencyKeys.resource, session.id),
          eq(idempotencyKeys.receiptId, receipts.id),
        ),
      )
      .where(openPauseReceipt(session.id))
      .limit(1);
    if (asked) {
      await input.told.stoppedOutside(tx, {
        sessionId: session.id,
        kind: told,
        ...(told === "pause_failed" ? { cutTurn: settlement.cutTurn } : {}),
        actorUserId: receiptUserOf(asked.actor),
        key: asked.id,
      });
    }
  }
  if (settlement.paused) {
    await tx
      .update(receipts)
      .set({
        status: "succeeded",
        error: null,
        result: await pauseReceiptResult(tx, session),
        updatedAt: observedAt,
      })
      .where(openPauseReceipt(session.id));
  } else if (settlement.pauseFailed) {
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: {
          code:
            pauseFailedInto === "active"
              ? "CHECKPOINT_UNAVAILABLE"
              : "RECOVERY_REQUIRED",
          message: `the execution ended before the pause could commit (${pauseBlockedBy})`,
        },
        updatedAt: observedAt,
      })
      .where(openPauseReceipt(session.id));
  }
}

/**
 * Every admission this exit settles is a status change the event stream has
 * to carry, or a client following it stays at stopping, pausing or wherever
 * the unknown turn left it. Written in the transaction that settles the kill
 * and pause receipts, so the stream never reports stopped under an open
 * terminate. A lost turn under an admission this exit does not settle: the
 * stream says why the turn ended and that the session stays.
 */
export async function recordExitStatus(
  tx: Database,
  session: SessionRow,
  /** With the status writeExitSession left the session at. */
  settlement: ExitSettlement & { status: SessionRow["status"] },
  observedAt: Date,
): Promise<void> {
  const {
    closed,
    unresolvedCount,
    unresolvedStatus,
    stopping,
    paused,
    closedNow,
    pauseFailed,
    pauseFailedInto,
    pauseBlockedBy,
    lostInto,
    lostEnd,
    lostRetry,
  } = settlement;
  // Closed already, it says so again: the turn that still read as running has
  // ended now, and a client shows the session as ended from here.
  const settledInto =
    closed || closedNow
      ? "closed"
      : unresolvedCount > 0
        ? "recovery_required"
        : stopping
          ? "stopped"
          : paused
            ? "paused"
            : pauseFailed
              ? pauseFailedInto
              : null;
  if (settledInto !== null) {
    await recordStatus(tx, {
      sessionId: session.id,
      phase:
        settledInto === "recovery_required"
          ? // A failed pause has no unresolved turn and is not stopping.
            unresolvedCount > 0
            ? unresolvedStatus
            : "failed"
          : settledInto === "stopped" || settledInto === "closed"
            ? "stopped"
            : // A park settles paused with its requests still open.
              publicStatus(
                settlement.status,
                await awaitingInputAt(tx, session.id, await dbNow(tx)),
              ),
      extra: {
        admission_state: settledInto,
        ...(pauseFailed ? { pause_failed: pauseBlockedBy } : {}),
      },
      turnRowId: null,
      now: observedAt,
    });
  }
  if (lostInto !== null && lostEnd !== null && settledInto === null) {
    await recordStatus(tx, {
      sessionId: session.id,
      phase: lostInto,
      extra: {
        admission_state: session.admissionState,
        code: "WORKER_OWNERSHIP_LOST",
        // Which of the two ends it was: the code is the same for both.
        terminal_reason: lostEnd.reason,
        message: lostEnd.message,
        failed_turn_count: settlement.lostCount,
        // Whether its input runs again by itself, or ran its last time.
        ...(lostRetry === null ? {} : { retry: lostRetry }),
      },
      turnRowId: null,
      now: observedAt,
    });
  }
}

/**
 * Answers that came while the park was still draining could not carry it
 * on then; with the asker gone, the session can.
 */
export async function carryParkedAnswers(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
  sources: ContinuationSources,
): Promise<void> {
  if (
    settlement.closed ||
    settlement.closedNow ||
    settlement.unresolvedCount > 0
  ) {
    return;
  }
  const [settled] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, session.id))
    .limit(1);
  if (settled) {
    await closeParkedGroup(
      tx,
      settled,
      { by: "execution_gone", at: observedAt },
      sources,
    );
  }
}

/**
 * A close that drained finishes here; a close with nothing to drain closed
 * the session at once and waited only on this absence.
 */
export async function settleCloseReceipts(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  input: {
    observedAt: Date;
    controlResults: ControlResultEvent[];
    told: OutsideStopParticipation;
  },
): Promise<void> {
  const { observedAt, controlResults } = input;
  if (settlement.closedNow) {
    const [open] = await tx
      .select({
        id: receipts.id,
        acceptedAt: receipts.createdAt,
        actor: receipts.actor,
      })
      .from(receipts)
      .where(openDrainReceipt(session.id))
      .limit(1);
    if (open) {
      await tx
        .update(receipts)
        .set({
          status: "succeeded",
          error: null,
          result: await finishClose(tx, session, {
            receiptId: open.id,
            now: observedAt,
          }),
          updatedAt: observedAt,
        })
        .where(eq(receipts.id, open.id));
      if (!(await recordDrainedTaskClose(tx, session, open.id))) {
        await input.told.stoppedOutside(tx, {
          sessionId: session.id,
          kind: "ended",
          actorUserId: receiptUserOf(open.actor),
          key: open.id,
        });
      }
      controlResults.push({
        acceptedAt: open.acceptedAt,
        controlId: open.id,
        effectiveAt: observedAt,
        operation: "close",
        outcome: "succeeded",
        reasonCode: "drained",
        sessionId: session.id,
      });
    }
  }
  if (settlement.closed) {
    await closeUnknownInputs(tx, session.id, observedAt);
    const settledCloses = await tx
      .update(receipts)
      .set({ status: "succeeded", updatedAt: observedAt })
      .where(
        and(
          eq(receipts.operation, CLOSE),
          eq(receipts.status, "accepted"),
          sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
        ),
      )
      .returning({ id: receipts.id, acceptedAt: receipts.createdAt });
    for (const settled of settledCloses) {
      controlResults.push({
        acceptedAt: settled.acceptedAt,
        controlId: settled.id,
        effectiveAt: observedAt,
        operation: "close",
        outcome: "succeeded",
        reasonCode: "execution_gone",
        sessionId: session.id,
      });
    }
  }
}

/**
 * After the pause's own outcome, so the stream ends on where the session
 * actually is. Returns whether the gap was raised: a session with a save to
 * go on from goes on there instead.
 */
export async function raiseExitContextGap(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
): Promise<boolean> {
  const { coverage } = settlement;
  if (!settlement.contextLost || coverage === null) return false;
  return goOnOrRaiseGap(tx, {
    session,
    coverage,
    detectedAt: "execution_gone",
    now: observedAt,
  });
}

/** A pause whose turn the exit left unknown fails its receipt. */
export async function failPauseOnUnknownTurn(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  observedAt: Date,
): Promise<void> {
  if (!settlement.pausing || settlement.unresolvedCount === 0) return;
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: {
        code: "RECOVERY_REQUIRED",
        message:
          "execution ended before the turn the pause was draining was finalized",
      },
      updatedAt: observedAt,
    })
    .where(openPauseReceipt(session.id));
}

/**
 * The terminate receipt, and an execution revocation's, succeeds only here,
 * on the observed absence; one that already went `unknown` past its
 * deadline is upgraded. The turn it names is the earliest still unknown,
 * whether it became so just now or in an earlier exit the session is still
 * recovering from.
 */
export async function settleKillReceipts(
  tx: Database,
  session: SessionRow,
  input: { now: Date; controlResults: ControlResultEvent[] },
): Promise<void> {
  const { now } = input;
  const settledKills = await tx
    .update(receipts)
    .set({
      status: "succeeded",
      error: null,
      result: terminateReceiptResult({
        checkpointRevision: session.checkpointRevision,
        unconfirmedTurnId: await earliestUnknownTurn(tx, session.id),
      }),
      updatedAt: now,
    })
    .where(
      and(
        inArray(receipts.operation, KILL_RECEIPT_OPERATIONS),
        inArray(receipts.status, ["accepted", "unknown"]),
        sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
      ),
    )
    .returning({
      acceptedAt: receipts.createdAt,
      controlId: receipts.id,
      operation: receipts.operation,
    });
  for (const settled of settledKills) {
    if (settled.operation !== "terminate") continue;
    input.controlResults.push({
      acceptedAt: settled.acceptedAt,
      controlId: settled.controlId,
      effectiveAt: now,
      operation: "terminate",
      outcome: "succeeded",
      reasonCode: "execution_gone",
      sessionId: session.id,
    });
  }
}

/**
 * Re-signal only when nothing is left unresolved: an unknown turn must not
 * be re-run by the next claim. In line from its oldest input, so a worker
 * asked to give its slot up costs its session no place. The scheduler plans
 * before it sees a worker gone, so it is woken for one more pass, unless this
 * worker failed to start: the next try then waits for the interval, or a short
 * fault would spend every try within seconds.
 */
export async function signalNextWorker(
  tx: Database,
  session: SessionRow,
  settlement: ExitSettlement,
  input: { startupOutcome: string | null; now: Date },
): Promise<void> {
  const [queuedRow] = await tx
    .select({ queued: count(), earliest: min(turns.createdAt) })
    .from(turns)
    .where(and(eq(turns.sessionId, session.id), eq(turns.status, "queued")));
  const queued = queuedRow?.queued ?? 0;
  if (
    session.admissionState !== "resuming" &&
    (await sessionRests(tx, session.id))
  ) {
    // Listed for an input that came before the denial.
    await tx
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, session.id));
    return;
  }
  if (
    settlement.unresolvedCount === 0 &&
    ((queued > 0 &&
      settlement.activeNow &&
      !settlement.contextLost &&
      input.startupOutcome !== "recovery_required") ||
      (session.admissionState === "resuming" && !settlement.resumeFailed))
  ) {
    await tx
      .insert(unassignedSessions)
      .values({
        sessionId: session.id,
        signaledAt: queuedRow?.earliest ?? input.now,
        partition: session.partition,
      })
      .onConflictDoNothing({ target: unassignedSessions.sessionId });
    if (
      settlement.failedStartup === null &&
      session.admissionState !== "resuming"
    ) {
      await wakeScheduler(tx, "queued");
    }
  }
}
