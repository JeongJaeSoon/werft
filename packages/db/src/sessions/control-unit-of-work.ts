import { randomUUID } from "node:crypto";
import {
  CLOSING_ADMISSION_STATES,
  type ControlAcceptedResponse,
  ENDED_ADMISSION_STATES,
  KILL_RECEIPT_OPERATIONS,
  type TerminateReceiptResult,
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_PERMISSION_REVOKED_REASON,
  TURN_SOURCE_DELETED_REASON,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type {
  CloseSessionInput,
  EndedAdmissionState,
  PauseSessionInput,
  RecoveryDecisionInput,
  RenameSessionInput,
  ResumeSessionInput,
  SessionControl,
  TerminateSessionInput,
  TerminateSessionResult,
} from "@werft-ai/platform";
import { publicStatus, receiptActorOf } from "@werft-ai/platform";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { sendNoticesAs } from "../commit-notices.ts";
import {
  BindingMoved,
  expireOverdueReceipts,
  type IdempotencyScope,
  INPUT_RECEIPT_OPERATIONS,
} from "../control-shared.ts";
import { dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  executions,
  permissionGrants,
  pushIntents,
  queueMessages,
  receipts,
  sessions,
  turnContinuations,
  turns,
  workerLaunches,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  closeAtomic,
  retainedIfUnsaved,
  SESSION_CLOSED_SUBTYPE,
} from "./close-control.ts";
import { closedSession } from "./closed-session.ts";
import {
  type ControlStageMeasure,
  earliestUnknownTurn,
  endingReplay,
  openControl,
} from "./control-locks.ts";
import { logControlResult } from "./control-observability.ts";
import { drainOf, openDrainReceipt, TERMINATE } from "./drain.ts";
import { recordEnding } from "./ending-rows.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import { pauseAtomic } from "./pause-control.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import {
  closeWorkerRequests,
  recordLostInputWait,
} from "./pending-requests.ts";
import { awaitingInputAt } from "./pending-status.ts";
import {
  insertIdempotencyKey,
  insertReceipt,
  principalReceipt,
} from "./receipt-writes.ts";
import {
  closeSessionRow,
  decideRecoveryAtomic,
  resumeAtomic,
  type SessionResumeParticipation,
} from "./recovery-control.ts";
import { renameAtomic } from "./rename-control.ts";
import { openResumeReceipt } from "./resume-control.ts";
import {
  announceInputWaitEnded,
  inputWaitBefore,
  recordEvent,
  recordStatus,
} from "./session-events.ts";
import { type CancelledTurnReason, cancelledFor } from "./turn-stops.ts";

export const REVOKE_EXECUTION = "revoke_execution";

export { earliestUnknownTurn } from "./control-locks.ts";

/**
 * The receipt a terminate settles with once its execution is gone; the same
 * shape is written by confirmExecutionGoneAtomic, so a reader sees one
 * result whether the kill was immediate or observed later.
 */
export function terminateReceiptResult(input: {
  checkpointRevision: number | null;
  unconfirmedTurnId: string | null;
}): TerminateReceiptResult {
  return {
    execution_gone: true,
    checkpoint_revision: input.checkpointRevision,
    unconfirmed_turn_id: input.unconfirmedTurnId,
    external_effects_reverted: false,
  };
}

/**
 * A kill not observed within the deadline is reported unknown, not
 * left pending. The intent stays on the executions row, so reconciliation
 * continues and confirmExecutionGoneAtomic still settles the receipt later.
 * Both the scheduler pass and the DB-only reconciler run this, so a Docker
 * outage that stalls the former does not stall the answer.
 */
export async function expireOverdueTerminations(
  db: Database,
  input: {
    now: Date;
    deadlineMs: number;
    dryRun?: boolean;
    limit?: number;
    logger?: Pick<StructuredLogger, "info">;
  },
): Promise<number> {
  return expireOverdueReceipts(db, {
    overdue: and(
      inArray(receipts.operation, KILL_RECEIPT_OPERATIONS),
      // The receipt was stamped by the database clock, so the deadline is
      // measured on it too; `now` only stamps the update.
      lte(receipts.createdAt, fromDbNow(-input.deadlineMs)),
    ),
    message: `execution termination not observed within ${Math.round(input.deadlineMs / 1000)}s; reconciliation continues`,
    onExpired: (expired) => {
      for (const receipt of expired) {
        if (receipt.operation !== TERMINATE) continue;
        const sessionId = sessionIdFromTarget(receipt.targetRef);
        if (sessionId === undefined) continue;
        logControlResult(input.logger, {
          acceptedAt: receipt.createdAt,
          controlId: receipt.id,
          effectiveAt: input.now,
          operation: "terminate",
          outcome: "unknown",
          reasonCode: "deadline_exceeded",
          sessionId,
        });
      }
    },
    ...input,
  });
}

function sessionIdFromTarget(target: unknown): string | undefined {
  if (target === null || typeof target !== "object") return undefined;
  const sessionId = (target as { session_id?: unknown }).session_id;
  return typeof sessionId === "string" ? sessionId : undefined;
}

type SessionRow = typeof sessions.$inferSelect;

type StopBy =
  | "execution revocation"
  | "source deletion"
  | "emergency stop"
  | "agent deletion"
  | "hiding of its conversation";

/** The reason a queued turn is cancelled with, where it is not `terminated`. */
const CANCELLED_REASONS: Partial<
  Record<StopBy | "permission revocation", CancelledTurnReason>
> = {
  "agent deletion": TURN_AGENT_DELETED_REASON,
  "hiding of its conversation": TURN_CONVERSATION_HIDDEN_REASON,
  "permission revocation": TURN_PERMISSION_REVOKED_REASON,
  "source deletion": TURN_SOURCE_DELETED_REASON,
};

/**
 * Queued input will never run: its turns end as cancelled, its queue
 * rows go, and whoever submitted it learns so through the receipt.
 */
export async function cancelQueuedInput(
  tx: Database,
  sessionId: string,
  input: { now: Date } & (
    | { by: StopBy }
    | { by: "permission revocation"; turnId: number }
  ),
): Promise<void> {
  const { now, by } = input;
  const cancelled = await tx
    .update(turns)
    .set({
      status: "cancelled",
      endedAt: now,
      terminalReason: cancelledFor(CANCELLED_REASONS[by] ?? "terminated"),
    })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.status, "queued"),
        input.by === "permission revocation"
          ? eq(turns.id, input.turnId)
          : undefined,
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  if (cancelled.length > 0) {
    // Their threads' status is the Slack role's to set back.
    await wakeSlack(tx, "turn_ended");
    const cancelledIds = cancelled.map((turn) => turn.id);
    await tx
      .delete(queueMessages)
      .where(inArray(queueMessages.turnId, cancelledIds));
    // A turn that would have carried a park on never ran: its group opens
    // again with the answers it holds, for the next resume to carry on.
    await tx
      .delete(permissionGrants)
      .where(inArray(permissionGrants.turnId, cancelledIds));
    // The push intents the park left deferred moved to that turn with it
    // (carryPushIntents); a turn that never ran made none of its own, so
    // whatever is deferred on it goes back to the parked turn.
    const carrying = await tx
      .select({
        turnId: turnContinuations.turnId,
        parkedTurnId: turnContinuations.parkedTurnId,
      })
      .from(turnContinuations)
      .where(inArray(turnContinuations.turnId, cancelledIds));
    for (const { turnId, parkedTurnId } of carrying) {
      await tx
        .update(pushIntents)
        .set({ turnId: parkedTurnId, updatedAt: sql`now()` })
        .where(
          and(
            eq(pushIntents.turnId, turnId),
            eq(pushIntents.status, "deferred"),
          ),
        );
    }
    await tx
      .delete(turnContinuations)
      .where(inArray(turnContinuations.turnId, cancelledIds));
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: {
          code:
            by === "permission revocation"
              ? "FORBIDDEN"
              : by === "source deletion"
                ? "SOURCE_DELETED"
                : "SESSION_STOPPED",
          message: `input cancelled by ${by} before it ran`,
        },
        // `result` stays the acceptance response (receiptSchema.result).
        updatedAt: now,
      })
      .where(
        and(
          inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
          eq(receipts.status, "accepted"),
          sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
          inArray(
            sql`${receipts.targetRef}->>'turn_id'`,
            cancelled.map((turn) => String(turn.sequence)),
          ),
        ),
      );
  }
}

/**
 * What the platform's own stop of a session's execution writes, apart from
 * the session row: the operator's execution revocation, a deleted source and
 * an emergency stop make the same writes. Queued input is
 * cancelled, open questions are closed, the bound generation's kill intent
 * is recorded and a pause or resume still in flight is superseded. The
 * caller holds the launch and session row locks (lockSessionForControl),
 * moves the session's epoch in the same transaction and then hands
 * `inputWait` to announceStopped, once the session row says where it now
 * is; `by` names the command in the errors the superseded
 * receipts carry.
 */
export async function stopExecution(
  tx: Database,
  session: SessionRow,
  input: {
    now: Date;
    by: StopBy;
  },
): Promise<{
  pendingKill: boolean;
  inputWait: { waitingBefore: boolean; at: Date };
}> {
  const { now, by } = input;
  const sessionId = session.id;
  await cancelQueuedInput(tx, sessionId, { now, by });
  // Judged on the database clock, which is what the projection reads with;
  // the caller's clock only stamps the rows.
  const at = await dbNow(tx);
  const waitingBefore = await inputWaitBefore(tx, session, at);
  // A question nobody can answer any more: the worker that asked is being
  // fenced out, so an answer would land on nothing. A parked one waits for
  // no worker and outlives the fence.
  const closed = await closeWorkerRequests(tx, sessionId, now);
  await recordLostInputWait(tx, { sessionId, closed, now });
  // The kill outbox. An executions row is one generation, so asking for this
  // row is asking for exactly the generation the session is bound to. The
  // scheduler carries it out and confirmExecutionGone settles the session
  // and the receipt once the resource is absent.
  const pendingKill = session.executionId !== null;
  if (session.executionId !== null) {
    const executionId = session.executionId;
    const outbox = await tx.execute<{ id: string }>(sql`
        WITH stopped AS (
          UPDATE ${executions}
          SET desired_state = 'terminated'
          WHERE ${executions.id} = ${executionId}
          RETURNING ${executions.id} AS id
        ), cleared_replacement AS (
          UPDATE ${workerLaunches}
          SET replacement_reason = NULL
          WHERE ${workerLaunches.executionId} = ${executionId}
            AND EXISTS (SELECT 1 FROM stopped)
        )
        SELECT id FROM stopped
      `);
    // A bound session without its executions row is a broken invariant,
    // not evidence that nothing is running.
    if (rowsOf<{ id: string }>(outbox).length !== 1) {
      throw new Error(
        `Session ${sessionId} points at execution ${session.executionId} which has no row`,
      );
    }
    // A launch the scheduler meant to rebuild would otherwise be
    // rebuilt after the kill, and confirmExecutionGone would refuse the exit
    // as "the rebuild in progress". The intent is cancelled under the launch
    // row lock the caller took; replacement_count is the scheduler's CAS and
    // stays as it is.
  }
  // A pause still draining is overtaken: the kill ends the execution before
  // any checkpoint the drain was waiting for. Likewise a resume still waiting
  // on its worker's restore. A close is not: it closes however its worker goes.
  const drain = drainOf(session.admissionState);
  if (drain !== undefined && session.admissionState !== "closing") {
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: {
          code: "CONTROL_SUPERSEDED",
          message: `superseded by ${by} before the ${drain.operation} completed`,
        },
        updatedAt: now,
      })
      .where(openDrainReceipt(sessionId));
  }
  if (session.admissionState === "resuming") {
    await tx
      .update(receipts)
      .set({
        status: "failed",
        error: {
          code: "CONTROL_SUPERSEDED",
          message: `superseded by ${by} before the resume completed`,
        },
        updatedAt: now,
      })
      .where(openResumeReceipt(sessionId));
  }
  return { pendingKill, inputWait: { waitingBefore, at } };
}

/**
 * Where a stopped execution leaves the session. The caller moves the epoch
 * in the same update: from then every request the old worker makes is 409
 * STALE_EPOCH, whether or not its container is still up. A session already
 * waiting on an operator keeps `recovery_required`: the kill does not answer
 * what its unknown turn did, so it must not clear that barrier.
 */
export function stoppedAdmission(
  session: Pick<SessionRow, "admissionState">,
  pendingKill: boolean,
): {
  workspaceStamp: null;
  admissionState?: "stopping" | "stopped";
  status?: "stopped";
} {
  // A stopped session comes back from its checkpoint, never from its volume.
  const unsealed = { workspaceStamp: null };
  if (
    session.admissionState === "recovery_required" ||
    CLOSING_ADMISSION_STATES.includes(session.admissionState)
  )
    return unsealed;
  return pendingKill
    ? { ...unsealed, admissionState: "stopping" as const }
    : {
        ...unsealed,
        admissionState: "stopped" as const,
        status: "stopped" as const,
      };
}

/**
 * After the session row says where stoppedAdmission moved it: a status event
 * with the new admission, so a client following the stream does not stay at
 * the state the stop left. The stop closed every open question but a
 * parked one, so the event also ends any wait for input that no park holds
 * open. A stop that moved no admission
 * only reports that end, if there was one.
 */
export async function announceStopped(
  tx: Database,
  input: {
    session: Pick<SessionRow, "id" | "admissionState" | "status">;
    into: ReturnType<typeof stoppedAdmission>;
    inputWait: { waitingBefore: boolean; at: Date };
    extra: Record<string, unknown>;
    now: Date;
  },
) {
  const { session, into } = input;
  if (
    into.admissionState === undefined ||
    into.admissionState === session.admissionState
  ) {
    await announceInputWaitEnded(tx, {
      sessionId: session.id,
      ...input.inputWait,
      turnRowId: null,
    });
    return;
  }
  await recordStatus(tx, {
    sessionId: session.id,
    phase: publicStatus(
      into.status ?? session.status,
      await awaitingInputAt(tx, session.id, input.inputWait.at),
    ),
    extra: { admission_state: into.admissionState, ...input.extra },
    turnRowId: null,
    now: input.now,
  });
}

/** The stream's two records of a session a person's terminate closed. */
export async function recordTerminated(
  tx: Database,
  session: SessionRow,
  input: {
    extra: Record<string, unknown>;
    cancelledTurnCount: number;
    measure?: ControlStageMeasure;
    now: Date;
  },
): Promise<void> {
  const { now } = input;
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "stopped",
    extra: {
      admission_state: "closed",
      closed_by: TERMINATE,
      ...input.extra,
    },
    ...(input.measure ? { measure: input.measure } : {}),
    turnRowId: null,
    now,
  });
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: SESSION_CLOSED_SUBTYPE,
      closed_by: TERMINATE,
      checkpoint_revision: hasRestorePoint(session)
        ? restoreBaseRevision(session)
        : null,
      cancelled_turn_count: input.cancelledTurnCount,
    },
    turnRowId: null,
    now,
  });
}

/**
 * An api from before a terminate closed at once left the session `stopping`
 * with that terminate's receipt open. Its exit closes it here, before the
 * steps that judge the exit, so they see the closed session they would have
 * seen. A stop only the platform asked for (execution revocation) is left.
 */
export async function closeIfTerminated(
  tx: Database,
  session: SessionRow,
  now: Date,
): Promise<SessionRow> {
  if (session.admissionState !== "stopping") return session;
  const [asked] = await tx
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, TERMINATE),
        inArray(receipts.status, ["accepted", "unknown"]),
        sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
      ),
    )
    .limit(1);
  if (asked === undefined) return session;
  const [closed] = await tx
    .update(sessions)
    .set({
      revision: sql`${sessions.revision} + 1`,
      ...closedSession("other"),
      ...(await retainedIfUnsaved(tx, session)),
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id))
    .returning();
  if (!closed) throw new Error(`Session ${session.id} vanished mid-exit`);
  await recordTerminated(tx, closed, { extra: {}, cancelledTurnCount: 0, now });
  return closed;
}

type TerminateTelemetryOptions = {
  connect?: () => Promise<PoolClient>;
  logger?: Pick<StructuredLogger, "info">;
};

function roundedTimings(timings: ReadonlyMap<string, number>) {
  return Object.fromEntries(
    [...timings].map(([stage, duration]) => [stage, Math.round(duration)]),
  );
}

/**
 * The owner's controls, with the part of the surface that can hold a
 * session stopped and stores what a resumed parked turn carries on.
 * Refused without it, before any statement.
 */
export function createPostgresSessionControl(
  db: Database,
  hold: SessionResumeParticipation & OutsideStopParticipation,
  options: TerminateTelemetryOptions = {},
): SessionControl {
  if (
    typeof hold?.sessionHeld !== "function" ||
    typeof hold.continuedSources !== "function" ||
    typeof hold.stoppedOutside !== "function"
  ) {
    throw new Error(
      "the controls need the part of the surface that holds a session",
    );
  }
  return {
    async terminateAtomic(
      input: TerminateSessionInput,
    ): Promise<TerminateSessionResult> {
      const sessionId = input.sessionId.toLowerCase();
      const scope: IdempotencyScope = {
        principal: input.principal.ownerId,
        actor: receiptActorOf(input.principal),
        requestId: input.principal.requestId ?? null,
        operation: TERMINATE,
        resource: sessionId,
        key: input.idempotencyKey,
      };
      const startedAt = Date.now();
      const timings = new Map<string, number>();
      const measure: ControlStageMeasure = async (stage, work) => {
        const started = performance.now();
        try {
          return await work();
        } finally {
          timings.set(
            stage,
            (timings.get(stage) ?? 0) + performance.now() - started,
          );
        }
      };
      let client: PoolClient | undefined;
      let outcome = "error";
      let attempts = 0;
      try {
        if (options.connect) {
          client = await measure("pool_checkout_ms", options.connect);
        }
        const transactionDb = client
          ? sendNoticesAs(drizzle(client, { schema }), db)
          : db;
        for (let attempt = 1; ; attempt += 1) {
          attempts = attempt;
          const transactionStarted = performance.now();
          let workFinished: number | undefined;
          try {
            const result = await transactionDb.transaction(async (tx) => {
              timings.set(
                "transaction_begin_ms",
                (timings.get("transaction_begin_ms") ?? 0) +
                  performance.now() -
                  transactionStarted,
              );
              try {
                return await terminateIn(tx, attempt);
              } finally {
                workFinished = performance.now();
              }
            });
            if (workFinished !== undefined) {
              timings.set(
                "commit_ms",
                (timings.get("commit_ms") ?? 0) +
                  performance.now() -
                  workFinished,
              );
            }
            outcome = result.outcome;
            if (
              result.outcome === "accepted" &&
              result.response.receipt_status === "succeeded"
            ) {
              const effectiveAt = new Date();
              logControlResult(options.logger, {
                acceptedAt: effectiveAt,
                controlId: result.response.receipt_id,
                effectiveAt,
                operation: "terminate",
                outcome: "succeeded",
                reasonCode: "already_absent",
                sessionId,
              });
            }
            return result;
          } catch (error) {
            if (workFinished !== undefined) {
              timings.set(
                "rollback_ms",
                (timings.get("rollback_ms") ?? 0) +
                  performance.now() -
                  workFinished,
              );
            }
            if (!(error instanceof BindingMoved) || attempt >= 3) throw error;
          }
        }
      } finally {
        client?.release();
        options.logger?.info("Terminate control transaction completed", {
          session_id: sessionId,
          outcome,
          attempts,
          duration_ms: Date.now() - startedAt,
          ...roundedTimings(timings),
        });
      }

      async function terminateIn(
        tx: Database,
        attempt: number,
      ): Promise<TerminateSessionResult> {
        const write = {
          principal: input.principal,
          action: "session.control",
          justified: input.adminReason !== undefined,
        } as const;
        const opened = await openControl(tx, attempt, scope, write, {
          payloadHash: input.payloadHash,
          expectedRevision: input.expectedRevision,
          now: input.now,
          startedAt,
          measure,
        });
        if ("done" in opened) {
          return opened.done.outcome === "rejected"
            ? ((await endingReplay(tx, sessionId)) ?? opened.done)
            : opened.done;
        }
        const { session, now } = opened;
        // Not every move into recovery_required moves the revision, and from
        // there a terminate closes for good: a caller who decided on another
        // admission must read the session again first.
        if (
          input.expectedAdmissionState !== undefined &&
          input.expectedAdmissionState !== session.admissionState
        ) {
          return {
            outcome: "admission_conflict",
            admissionState: session.admissionState,
            currentRevision: session.revision,
          };
        }
        // A frozen session that has ended is listed only for its pull
        // requests; nothing else is left to do to it.
        if (
          input.adminReason !== undefined &&
          session.takeoverRequiredAt !== null &&
          ENDED_ADMISSION_STATES.includes(session.admissionState)
        ) {
          return {
            outcome: "rejected",
            admissionState: session.admissionState as EndedAdmissionState,
          };
        }
        // A session on the legacy pod lifecycle (pod_id without an
        // execution) has no kill outbox and no epoch its worker honours.
        // Accepting would promise a kill nothing can deliver, so it is
        // refused with the row untouched.
        if (session.executionId === null && session.podId !== null) {
          return { outcome: "unsupported" };
        }

        // Closed at once, a turn still running or not. A bound execution gets
        // the kill intent, and the receipt settles once its absence is
        // observed; the turn it cut reads unknown from then.
        const pendingKill = session.executionId !== null;
        const retained = await retainedIfUnsaved(tx, session);
        const { cancelledTurnCount } = await measure("close_session_ms", () =>
          closeSessionRow(
            tx,
            session,
            now,
            "superseded by a terminate that closed the session",
          ),
        );
        // Kept from here, not from the exit: the volume's cleanup takes a
        // closed session's as soon as its slot is free.
        await tx
          .update(sessions)
          .set({
            ...retained,
            workspaceStamp: null,
            // The admin's stop is what tells its requester who ended it.
            ...(input.adminReason === undefined
              ? {}
              : {
                  adminStop: {
                    at: now.toISOString(),
                    reason: input.adminReason,
                  },
                }),
          })
          .where(eq(sessions.id, sessionId));
        await recordTerminated(tx, session, {
          extra: {
            reason: input.reason,
            actor: { owner_id: input.principal.ownerId },
          },
          cancelledTurnCount,
          now,
          measure,
        });

        const receiptId = randomUUID();
        const response: ControlAcceptedResponse = {
          receipt_id: receiptId,
          receipt_status: pendingKill ? "accepted" : "succeeded",
        };
        await hold.stoppedOutside(tx, {
          sessionId,
          kind: "ended",
          actorUserId: input.principal.actor?.userId ?? null,
          key: receiptId,
        });
        const unconfirmedTurnId = pendingKill
          ? null
          : await measure("earliest_unknown_turn_ms", () =>
              earliestUnknownTurn(tx, sessionId),
            );
        await measure("insert_receipt_ms", () =>
          insertReceipt(
            tx,
            principalReceipt(scope, {
              id: receiptId,
              ownerId: scope.principal,
              actor: scope.actor,
              operation: TERMINATE,
              targetRef: {
                session_id: sessionId,
                turn_id: null,
                request_id: null,
              },
              status: response.receipt_status,
              // Nothing to kill: the command is complete as soon as it is durable.
              result: pendingKill
                ? null
                : terminateReceiptResult({
                    checkpointRevision: session.checkpointRevision,
                    unconfirmedTurnId,
                  }),
              // The deadline counts from durable acceptance, not from when the
              // caller read its clock: lock waits inside this transaction must
              // not eat into the kill's observation window.
              createdAt: sql`clock_timestamp()`,
              updatedAt: sql`clock_timestamp()`,
            }),
          ),
        );
        await measure("insert_idempotency_key_ms", () =>
          insertIdempotencyKey(tx, {
            principal: scope.principal,
            operation: scope.operation,
            resource: scope.resource,
            key: scope.key,
            payloadHash: input.payloadHash,
            receiptId,
          }),
        );
        await measure("record_ending_ms", () =>
          recordEnding(tx, session, receiptId),
        );
        return { outcome: "accepted", response };
      }
    },

    pauseAtomic(input: PauseSessionInput) {
      return pauseAtomic(db, input, hold);
    },

    async closeAtomic(input: CloseSessionInput) {
      const result = await closeAtomic(db, { ...input, told: hold });
      if (
        result.outcome === "accepted" &&
        result.response.receipt_status === "succeeded"
      ) {
        const effectiveAt = new Date();
        logControlResult(options.logger, {
          acceptedAt: effectiveAt,
          controlId: result.response.receipt_id,
          effectiveAt,
          operation: "close",
          outcome: "succeeded",
          reasonCode: "already_absent",
          sessionId: input.sessionId.toLowerCase(),
        });
      }
      return result;
    },

    decideRecoveryAtomic(input: RecoveryDecisionInput) {
      return decideRecoveryAtomic(db, input, hold);
    },

    resumeAtomic(input: ResumeSessionInput) {
      return resumeAtomic(db, input, hold);
    },
    renameAtomic(input: RenameSessionInput) {
      return renameAtomic(db, input);
    },
  };
}
