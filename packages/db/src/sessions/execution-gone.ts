import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import {
  type ConfirmExecutionGoneInput,
  type ConfirmExecutionGoneResult,
  launchNonceFingerprint,
  WORKER_LEASE_LOST_END_REASON,
  WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import {
  INPUT_RECEIPT_OPERATIONS,
  OPEN_TURN_STATUSES,
} from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  executions,
  queueMessages,
  receipts,
  sessions,
  turns,
  workerCredentials,
  workerLaunches,
} from "../schema.ts";
import type { ControlResultEvent } from "./control-observability.ts";
import type { SessionRow } from "./fence.ts";
import { abandonUndeliveredParked } from "./parked-group.ts";
import {
  abandonUndeliveredAnswers,
  closeWorkerRequests,
  recordLostInputWait,
} from "./pending-requests.ts";
import { settleTurnInterrupts } from "./turn-interrupts.ts";

/*
 * The steps confirmExecutionGoneAtomic takes, in one transaction and in the
 * order it calls them. Each step expects the locks the steps before it took:
 * the launch row, then the session row, then the execution's attempts.
 */

/** On the receipt and the status event of a turn its worker's lost lease ended. */
export const WORKER_OWNERSHIP_LOST_MESSAGE =
  "the worker lost its lease before the turn was finalized; the session goes on from its last checkpoint";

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
        | { claimedAttemptId: string | null; replacementReason: string | null }
        | undefined;
    }
> {
  const { executionId, incarnation } = input;
  const [launch] = await tx
    .select({
      claimedAttemptId: workerLaunches.claimedAttemptId,
      nonceHash: workerLaunches.nonceHash,
      replacementReason: workerLaunches.replacementReason,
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
  return { found, ownership };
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

/**
 * A worker that gave its lease up by itself wrote nothing after it, and its
 * lease has run out: its turn failed, and the session goes on from its last
 * checkpoint. Nothing runs the turn again; what it did after that checkpoint
 * is for a person to check. `settlePushIntents` is the action domain's
 * settlement of each turn's push intents, run in its place in this order.
 */
export async function failOwnershipLostTurns(
  tx: Database,
  input: {
    sessionId: string;
    now: Date;
    controlResults: ControlResultEvent[];
    settlePushIntents: (turnRowId: number) => Promise<unknown>;
  },
): Promise<ExitTurn[]> {
  const { sessionId, now } = input;
  const lostTurns = await tx
    .update(turns)
    .set({
      status: "failed",
      endedAt: now,
      terminalReason: WORKER_OWNERSHIP_LOST_REASON,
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
        terminalReason: WORKER_OWNERSHIP_LOST_REASON,
        at: now,
      })),
    );
    // The turn left no state to push.
    await input.settlePushIntents(turn.id);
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
        error: {
          code: "WORKER_OWNERSHIP_LOST",
          message: WORKER_OWNERSHIP_LOST_MESSAGE,
        },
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
