import { randomUUID } from "node:crypto";
import {
  type CloseReceiptResult,
  type ControlAcceptedResponse,
  type TaskClosedReason,
  taskClosedReasonSchema,
} from "@werft-ai/contracts";
import {
  type CloseSessionInput,
  type CloseSessionResult,
  publicStatus,
  receiptActorOf,
  storedPendingReasonBlocks,
  storedPendingReasonHoldsWork,
} from "@werft-ai/platform";
import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import {
  type IdempotencyScope,
  transactionWithBindingRetry,
} from "../control-shared.ts";
import { dbNow, fromDbNow } from "../db-clock.ts";
import { forgetDroppedPaths } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  executions,
  idempotencyKeys,
  pendingRequests,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { closedSession, closingSession } from "./closed-session.ts";
import { contextCoverage } from "./context-gap.ts";
import {
  earliestUnknownTurn,
  liveDrainer,
  openControl,
} from "./control-locks.ts";
import { CLOSE } from "./drain.ts";
import { recordEnding } from "./ending-rows.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import { closeParkedGroup } from "./parked-group.ts";
import { pauseBlocker } from "./pause-control.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import { awaitingInputAt } from "./pending-status.ts";
import { insertAcceptance, principalReceipt } from "./receipt-writes.ts";
import {
  cancelQueuedInput,
  closeUnknownInputs,
  resumableFromStopped,
} from "./recovery-control.ts";
import { recordEvent, recordStatus } from "./session-events.ts";
import { recordTaskClosedReason } from "./task-fields.ts";

export const SESSION_CLOSED_SUBTYPE = "session_closed";

/** Who closed a session from the API container's operator command. */
export const OPERATOR_CLI = "operator_cli";
/** Who closed a task on its pull request merged or closed. */
export const PULL_REQUEST_EVENT = "pull_request_event";
/** Who closed a task on its time rules: idle, or quiet past its limits. */
export const IDLE_RULE = "idle_rule";
/** Who closed a session deleted as long unused, as its restore days ran out. */
export const INACTIVE_CLEANUP = "inactive_cleanup";

/** How long a session closed over work no checkpoint holds keeps its workspace. */
export const UNDECIDED_WORKSPACE_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * What an ending session's row keeps its volume by, when a turn that reached
 * the engine is in no checkpoint: its files may be nowhere else. Null when
 * every one is saved, or none ran.
 */
export async function retainedIfUnsaved(tx: Database, session: SessionRow) {
  const { checkpointedTurn } = await contextCoverage(
    tx,
    session,
    restoreBaseRevision(session),
  );
  const [unsaved] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        gt(turns.sequence, checkpointedTurn ?? 0),
        isNotNull(turns.deliveryStartedAt),
      ),
    )
    .limit(1);
  return unsaved === undefined
    ? null
    : { workspaceRetainedUntil: fromDbNow(UNDECIDED_WORKSPACE_RETENTION_MS) };
}

const TASK_CLOSE_PAYLOAD = "task_close:";

/**
 * A task close's payload hash, which names its reason. A session that drains
 * is `closing` and may still fail back to open work, where a stored reason
 * is refused (sessions_task_closed_reason_check), so until it is `closed`
 * the close's idempotency row is the one record of the reason.
 */
export function taskClosePayloadHash(reason: TaskClosedReason): string {
  return `${TASK_CLOSE_PAYLOAD}${taskClosedReasonSchema.parse(reason)}`;
}

/**
 * Writes the reason a drained task close named, as its session closes. False
 * for any other close, which is a person's.
 */
export async function recordDrainedTaskClose(
  tx: Database,
  session: Pick<SessionRow, "id" | "ownerId">,
  receiptId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ payloadHash: idempotencyKeys.payloadHash })
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.principal, session.ownerId),
        eq(idempotencyKeys.operation, CLOSE),
        eq(idempotencyKeys.resource, session.id),
        eq(idempotencyKeys.receiptId, receiptId),
      ),
    )
    .limit(1);
  if (!row?.payloadHash.startsWith(TASK_CLOSE_PAYLOAD)) return false;
  await recordTaskClosedReason(
    tx,
    session.id,
    taskClosedReasonSchema.parse(
      row.payloadHash.slice(TASK_CLOSE_PAYLOAD.length),
    ),
  );
  return true;
}

type SessionRow = typeof sessions.$inferSelect;

/**
 * What the transaction that makes a session `closed` writes besides the
 * session row and the close receipt: queued input is cancelled, questions
 * left open are closed, the session leaves the dispatch queue, and the
 * stream gets the `session_closed` record. Returns the receipt result.
 */
export async function finishClose(
  tx: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "checkpointRevision"
    | "checkpointFallbackRevision"
    | "checkpointPendingReason"
    | "contextResetCheckpointRevision"
  >,
  input: { receiptId: string; now: Date },
): Promise<CloseReceiptResult> {
  const cancelled = await cancelQueuedInput(tx, {
    sessionId: session.id,
    terminalReason: "closed",
    error: {
      code: "SESSION_CLOSED",
      message: "input cancelled by close before it ran",
    },
    now: input.now,
  });
  await closeUnknownInputs(tx, session.id, input.now);
  await closeParkedGroup(tx, session, { by: "close", at: input.now });
  await tx
    .update(pendingRequests)
    .set({ resolvedAt: input.now })
    .where(
      and(
        eq(pendingRequests.sessionId, session.id),
        isNull(pendingRequests.resolvedAt),
      ),
    );
  await tx
    .delete(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, session.id));
  await forgetDroppedPaths(tx, session.id);
  const result: CloseReceiptResult = {
    resulting_admission_state: "closed",
    // Null only when no turn counts as run (`contextCoverage`), or for a task
    // its rules closed undecided with no usable restore point (systemAbandon).
    checkpoint_revision: hasRestorePoint(session)
      ? restoreBaseRevision(session)
      : null,
    cancelled_turn_count: cancelled.length,
  };
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: SESSION_CLOSED_SUBTYPE,
      closed_by: CLOSE,
      close_receipt_id: input.receiptId,
      checkpoint_revision: result.checkpoint_revision,
      cancelled_turn_count: result.cancelled_turn_count,
    },
    turnRowId: null,
    now: input.now,
  });
  return result;
}

/**
 * The owner's ordinary close (POST /v1/sessions/{id}/close). An active
 * session with a live worker goes `closing`: the worker drains as for a
 * pause and confirmExecutionGone settles it `closed`. Any other session that
 * may close is closed here; a bound one without a drainer gets the kill
 * intent, and its receipt succeeds once the execution is seen gone.
 */
export function closeAtomic(
  db: Database,
  input: CloseSessionInput & {
    by?:
      | typeof OPERATOR_CLI
      | typeof PULL_REQUEST_EVENT
      | typeof IDLE_RULE
      | typeof INACTIVE_CLEANUP;
    /**
     * Judged once the session is locked; throws when what the close was
     * started for no longer holds, and nothing is written.
     */
    stillDue?: (tx: Database, sessionId: string) => Promise<void>;
    /** Given for a person's close: the thread is told of it. */
    told?: OutsideStopParticipation;
    /**
     * A task's closed reason, written when the close makes the
     * session `closed`; a drained one, when it is seen gone. A function is
     * judged once the session is locked, and throws when the task is not due.
     */
    taskClosedReason?:
      | TaskClosedReason
      | ((tx: Database, sessionId: string) => Promise<TaskClosedReason>);
  },
): Promise<CloseSessionResult & { into?: "closing" | "closed" }> {
  const sessionId = input.sessionId.toLowerCase();
  const scope: IdempotencyScope = {
    principal: input.principal.ownerId,
    actor: receiptActorOf(input.principal),
    requestId: input.principal.requestId ?? null,
    operation: CLOSE,
    resource: sessionId,
    key: input.idempotencyKey,
  };
  const startedAt = Date.now();

  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const write = {
      principal: input.principal,
      action: "session.control",
    } as const;
    const opened = await openControl(tx, attempt, scope, write, {
      payloadHash: input.payloadHash,
      expectedRevision: input.expectedRevision,
      now: input.now,
      startedAt,
    });
    if ("done" in opened) return opened.done;
    const { session, now } = opened;
    const systemBy =
      input.by === PULL_REQUEST_EVENT || input.by === IDLE_RULE
        ? input.by
        : null;
    switch (session.admissionState) {
      case "active":
      case "paused":
        break;
      case "stopped":
        if (!(await resumableFromStopped(tx, session))) {
          return { outcome: "recovery_required" };
        }
        break;
      case "recovery_required":
        // Only a task's own rules close it undecided (systemAbandon); as a
        // person's abandon, once its exit is seen.
        if (
          systemBy === null ||
          input.taskClosedReason === undefined ||
          session.executionId !== null
        ) {
          return { outcome: "recovery_required" };
        }
        break;
      default:
        return { outcome: "rejected", admissionState: session.admissionState };
    }
    if (session.executionId === null && session.podId !== null) {
      return { outcome: "unsupported" };
    }
    await input.stillDue?.(tx, sessionId);
    const taskClosedReason =
      typeof input.taskClosedReason === "function"
        ? await input.taskClosedReason(tx, sessionId)
        : input.taskClosedReason;

    // A transcript past the limits ended its last turn without a checkpoint,
    // and no drain by this attempt can commit one: refuse as for a session
    // with no drainer, rather than hold it closing until the execution goes.
    if (
      session.admissionState === "active" &&
      storedPendingReasonHoldsWork(session.checkpointPendingReason) &&
      !storedPendingReasonBlocks(session.checkpointPendingReason)
    ) {
      return { outcome: "checkpoint_unavailable" };
    }
    const drainer =
      session.admissionState === "active"
        ? await liveDrainer(tx, session.executionId)
        : undefined;
    if (drainer === undefined) {
      // Nothing will run again, so the checkpoint there is now is the one
      // the close ends the session on. paused and a resumable stopped were
      // judged on it already when they got there.
      if (
        session.admissionState === "active" &&
        (await pauseBlocker(tx, session, { closing: true })) !== null
      ) {
        return { outcome: "checkpoint_unavailable" };
      }
      if (session.executionId !== null) {
        // The kill intent, as pause writes it for a session with no
        // drainer; the launch row is locked (lockSessionForControl).
        await tx
          .update(executions)
          .set({ desiredState: "terminated" })
          .where(eq(executions.id, session.executionId));
        await tx
          .update(workerLaunches)
          .set({ replacementReason: null })
          .where(eq(workerLaunches.executionId, session.executionId));
      }
    }
    const into = drainer === undefined ? "closed" : "closing";
    const closer = systemBy === null ? "other" : "rule";
    const undecided =
      session.admissionState === "recovery_required" && systemBy !== null;
    if (undecided) await systemAbandon(tx, sessionId, systemBy, now);
    await tx
      .update(sessions)
      .set({
        revision: sql`${sessions.revision} + 1`,
        // A draining worker keeps its epoch until it commits the drain by
        // releasing; anything else bound is fenced out from here.
        ...(drainer === undefined
          ? { leaseEpoch: sql`${sessions.leaseEpoch} + 1` }
          : {}),
        ...(into === "closed" ? closedSession(closer) : closingSession(closer)),
        // The unknown turn's files may be only on the volume.
        ...(undecided
          ? {
              workspaceRetainedUntil: fromDbNow(
                UNDECIDED_WORKSPACE_RETENTION_MS,
              ),
            }
          : {}),
        updatedAt: now,
      })
      .where(eq(sessions.id, sessionId));
    if (taskClosedReason !== undefined && into === "closed") {
      await recordTaskClosedReason(tx, sessionId, taskClosedReason);
    }

    const receiptId = randomUUID();
    // A close that waits for its worker is told once it has ended
    // (settleCloseReceipts).
    if (into === "closed") {
      await input.told?.stoppedOutside(tx, {
        sessionId,
        kind: "ended",
        actorUserId: input.principal.actor?.userId ?? null,
        key: receiptId,
      });
    }
    // Waiting on an execution, whether drained or killed: the receipt
    // succeeds when confirmExecutionGone sees it gone.
    const pending = session.executionId !== null;
    const response: ControlAcceptedResponse = {
      receipt_id: receiptId,
      receipt_status: pending ? "accepted" : "succeeded",
    };
    const at = await dbNow(tx);
    await recordStatus(tx, {
      sessionId,
      phase:
        into === "closed"
          ? "stopped"
          : publicStatus(
              session.status,
              await awaitingInputAt(tx, sessionId, at),
            ),
      extra: {
        admission_state: into,
        reason: input.reason,
        actor:
          input.by === undefined
            ? { owner_id: input.principal.ownerId }
            : {
                kind: input.by === OPERATOR_CLI ? "operator" : "system",
                by: input.by,
              },
      },
      turnRowId: null,
      now,
    });
    // Closed now, so the result is known now; a receipt still waiting on its
    // execution keeps it until that is seen gone.
    const result =
      into === "closed"
        ? await finishClose(tx, session, { receiptId, now })
        : null;
    await insertAcceptance(
      tx,
      principalReceipt(scope, {
        id: receiptId,
        ownerId: scope.principal,
        actor: scope.actor,
        operation: CLOSE,
        targetRef: { session_id: sessionId, turn_id: null, request_id: null },
        status: response.receipt_status,
        result,
        // The drain deadline counts from durable acceptance, on the database
        // clock the attention check reads it with.
        createdAt: sql`clock_timestamp()`,
        updatedAt: sql`clock_timestamp()`,
      }),
      {
        principal: scope.principal,
        operation: scope.operation,
        resource: scope.resource,
        key: scope.key,
        payloadHash:
          taskClosedReason === undefined
            ? input.payloadHash
            : taskClosePayloadHash(taskClosedReason),
      },
    );
    // A person's close; the platform's own ends no work of anyone's.
    if (input.by === undefined || input.by === OPERATOR_CLI) {
      await recordEnding(tx, session, receiptId);
    }
    return { outcome: "accepted", response, into };
  });
}

/**
 * The abandon a task's rules record for a session left to a recovery
 * decision no person made: on its stream only, as the system.
 * Its unknown turn stays unknown and keeps its end time, the clock the rules
 * count from; nothing is resumed or deleted.
 */
async function systemAbandon(
  tx: Database,
  sessionId: string,
  by: typeof PULL_REQUEST_EVENT | typeof IDLE_RULE,
  now: Date,
): Promise<void> {
  await recordEvent(tx, {
    sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: "recovery_decision",
      decision: "abandon",
      target_turn_id: await earliestUnknownTurn(tx, sessionId),
      evidence_ref: null,
      reason: "no recovery decision before the task's close",
      actor: { kind: "system", by },
    },
    turnRowId: null,
    now,
  });
}
