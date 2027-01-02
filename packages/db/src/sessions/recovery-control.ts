import { randomUUID } from "node:crypto";
import type {
  ControlAcceptedResponse,
  RecoveryDecisionResult as RecoveryDecisionReceiptResult,
  RecoveryDecisionRequest,
  ResumeReceiptResult,
} from "@werft-ai/contracts";
import type {
  RecoveryDecisionInput,
  RecoveryDecisionResult,
  ResumeSessionInput,
  ResumeSessionResult,
} from "@werft-ai/platform";
import {
  publicStatus,
  receiptActorOf,
  storedPendingReasonHoldsWork,
} from "@werft-ai/platform";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  lockPreviewFeed,
  lockSessionWriter,
  recordWorkspaceStopRefusal,
  workspaceStopHolds,
} from "../access-control/index.ts";
import {
  controlReplay,
  findIdempotent,
  type IdempotencyScope,
  INPUT_RECEIPT_OPERATIONS,
  lockIdempotencyScope,
  parseTurnSequence,
  transactionWithBindingRetry,
} from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import { forgetDroppedPaths } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  checkpoints,
  executions,
  pendingRequests,
  queueMessages,
  receipts,
  sessions,
  turnContinuations,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { closedSession } from "./closed-session.ts";
import { contextCoverage, contextGap, raiseContextGap } from "./context-gap.ts";
import { CONTEXT_RESTART_CLEARED, retireContext } from "./context-restart.ts";
import {
  controlClock,
  earliestUnknownTurn,
  lockSessionForControl,
  openControl,
} from "./control-locks.ts";
import { RECOVERY_DECISION, RESUME } from "./drain.ts";
import { recordEnding } from "./ending-rows.ts";
import type { SessionHoldParticipation } from "./input-participation.ts";
import type { OutsideStopParticipation } from "./outside-stop.ts";
import { type ContinuationSources, closeParkedGroup } from "./parked-group.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import { cancelParkedRequests } from "./pending-requests.ts";
import { awaitingInputAt } from "./pending-status.ts";
import { personWaitsOnTurn } from "./queue-keys.ts";
import { insertAcceptance, principalReceipt } from "./receipt-writes.ts";
import {
  RESTORE_FAILURES_CLEARED,
  stoppedByRestores,
} from "./restore-failures.ts";
import { queuedTurnCount, resumePauseFamily } from "./resume-control.ts";
import { agentBudgetRefusesSession, agentIsDeleted } from "./runnable-gates.ts";
import { goOnFromSave, savedPointOf } from "./saved-point.ts";
import {
  recordEvent,
  recordStatus,
  signalQueuedInput,
  takeInputAgain,
} from "./session-events.ts";
import { expression, sessionAlias } from "./session-fragments.ts";
import { pinRefusesLive } from "./session-spec-pin.ts";
import { leftUnknown } from "./status-sets.ts";
import {
  leaveBehind,
  noCommittedCheckpoint,
  type StoppedBeforeAnswer,
  settledResultJson,
  stoppedBeforeAnswer,
} from "./stopped-before-answer.ts";
import { HEAVY_TOKEN_USE } from "./token-pause.ts";
import { callerLimitedRefusal } from "./turn-caller-limit.ts";
import { type CancelledTurnReason, cancelledFor } from "./turn-stops.ts";
import { contextOfRow, nothingSaved } from "./unanswered.ts";
import {
  pointerWorkspace,
  volumeIsStale,
  workspaceDamaged,
} from "./workspace-volume.ts";

// Control receipts a close supersedes: whichever of these is still open
// was waiting on an outcome the close makes irrelevant.
const SUPERSEDED_CONTROL_OPERATIONS = ["terminate", "resume", "pause", "close"];

type SessionRow = typeof sessions.$inferSelect;

/**
 * The refusal of a resume or a recovery decision while the session's
 * workspace is emergency-stopped, with its failed receipt; null when no
 * such stop holds.
 */
async function workspaceStopRefusal(
  tx: Database,
  scope: IdempotencyScope,
  session: Pick<SessionRow, "id" | "workspaceId">,
) {
  if (!(await workspaceStopHolds(tx, session.workspaceId))) return null;
  const receiptId = await recordWorkspaceStopRefusal(tx, {
    ownerId: scope.principal,
    actor: scope.actor,
    requestId: scope.requestId,
    operation: scope.operation === RESUME ? RESUME : RECOVERY_DECISION,
    target: { sessionId: session.id },
    code: "FORBIDDEN",
  });
  return {
    outcome: "emergency_stopped" as const,
    workspaceStopped: true as const,
    receiptId,
  };
}

async function turnBySequence(tx: Database, sessionId: string, turnId: string) {
  const sequence = parseTurnSequence(turnId);
  if (sequence === null) return null;
  const [turn] = await tx
    .select({
      id: turns.id,
      sequence: turns.sequence,
      status: turns.status,
      resultJson: turns.resultJson,
    })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
    .limit(1);
  return turn ?? null;
}

/**
 * Where a recovery close applies: a session waiting on an operator
 * (recovery_required), one whose terminate is still waiting on the kill
 * (stopping), and a stopped one that cannot be resumed — no restore point,
 * or an unknown turn left. Anything else is an ordinary close, which this
 * endpoint must not stand in for.
 */
async function closableByRecovery(
  tx: Database,
  session: SessionRow,
): Promise<boolean> {
  if (
    session.admissionState === "recovery_required" ||
    session.admissionState === "stopping"
  ) {
    return true;
  }
  if (session.admissionState !== "stopped") return false;
  return !(await resumableFromStopped(tx, session));
}

/**
 * Whether a stopped session can simply be resumed: a trusted checkpoint to
 * restore, no turn whose outcome is unknown, and no turn that ran after that
 * checkpoint — a resume would bring the session back without it
 * and nobody would be told. start_fresh is the way on for one that cannot.
 */
export async function resumableFromStopped(
  tx: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "checkpointRevision"
    | "checkpointPendingReason"
    | "contextResetCheckpointRevision"
    | "contextResetTurnSequence"
    | "unsavedTurnSequence"
  >,
): Promise<boolean> {
  return (
    hasRestorePoint(session) &&
    (await earliestUnknownTurn(tx, session.id)) === null &&
    !contextGap(session, await contextCoverage(tx, session))
  );
}

/**
 * confirm_completed needs a consistent checkpoint up
 * to the input's watermark. The pointer is only ever moved by finalize, so
 * "consistent" means the committed checkpoint the session's state is based
 * on — the pointer's, or the earlier one a fallback restored — was taken at
 * or after the target turn. An older one would resume the session without
 * the work the operator is confirming.
 */
async function checkpointCovers(
  tx: Database,
  session: SessionRow,
  turnSequence: number,
): Promise<boolean> {
  if (!hasRestorePoint(session)) return false;
  const [row] = await tx
    .select({ sequence: turns.sequence })
    .from(checkpoints)
    .innerJoin(turns, eq(turns.id, checkpoints.turnId))
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(
          checkpoints.revision,
          restoreBaseRevision(session) ?? session.checkpointRevision,
        ),
      ),
    )
    .limit(1);
  return row !== undefined && row.sequence >= turnSequence;
}

async function writeReceipt(
  tx: Database,
  input: {
    scope: IdempotencyScope;
    payloadHash: string;
    turnId: string | null;
    result: unknown;
    now: Date;
  },
): Promise<ControlAcceptedResponse> {
  const receiptId = randomUUID();
  await insertAcceptance(
    tx,
    principalReceipt(input.scope, {
      id: receiptId,
      ownerId: input.scope.principal,
      actor: input.scope.actor,
      operation: input.scope.operation,
      targetRef: {
        session_id: input.scope.resource,
        turn_id: input.turnId,
        request_id: null,
      },
      // Complete as soon as it is durable: nothing outside the transaction
      // has to happen for the decision itself to hold.
      status: "succeeded",
      result: input.result,
      createdAt: input.now,
      updatedAt: input.now,
    }),
    {
      principal: input.scope.principal,
      operation: input.scope.operation,
      resource: input.scope.resource,
      key: input.scope.key,
      payloadHash: input.payloadHash,
    },
  );
  return { receipt_id: receiptId, receipt_status: "succeeded" };
}

/** The turn that was asked, and those that go on with it. */
export const askedAsTurn = (sequence: number) =>
  sql`coalesce(${turns.askedSequence}, ${turns.sequence}) = ${sequence}`;

export async function cancelQueuedInput(
  tx: Database,
  input: {
    sessionId: string;
    terminalReason: CancelledTurnReason;
    error: { code: "SESSION_CLOSED" | "CONTROL_SUPERSEDED"; message: string };
    now: Date;
    /**
     * A stop's cut: input only, no turn that carries on a parked one (the
     * platform's). Every queued turn when unset.
     */
    inputOnly?: boolean;
    /** Only the turns this user asked for. */
    requestedBy?: string;
    /** With `requestedBy`: leaves a turn that took another's post in too. */
    alone?: true;
    /** Only the turns this wait woke. */
    wokenBy?: string;
    /** Only this turn, and those that go on with it. */
    askedAs?: number;
  },
) {
  const cancelled = await tx
    .update(turns)
    .set({
      status: "cancelled",
      endedAt: input.now,
      terminalReason: cancelledFor(input.terminalReason),
    })
    .where(
      and(
        eq(turns.sessionId, input.sessionId),
        eq(turns.status, "queued"),
        input.inputOnly
          ? sql`NOT EXISTS (SELECT 1 FROM ${turnContinuations} c WHERE c.turn_id = ${turns.id})`
          : undefined,
        input.requestedBy === undefined
          ? undefined
          : and(
              eq(turns.requesterKind, "user"),
              eq(turns.requesterId, input.requestedBy),
              input.alone &&
                sql`NOT EXISTS (SELECT 1 FROM conversation_inputs i
                  WHERE i.turn_id = ${turns.id} AND NOT
                    (i.requester_kind = 'user' AND i.requester_id = ${input.requestedBy}))`,
            ),
        input.wokenBy === undefined
          ? undefined
          : sql`${turns.requesterAuth} ->> 'method' = 'wait'
              AND ${turns.requesterAuth} ->> 'wait_id' = ${input.wokenBy}`,
        input.askedAs === undefined ? undefined : askedAsTurn(input.askedAs),
      ),
    )
    .returning({ id: turns.id, sequence: turns.sequence });
  if (cancelled.length === 0) return cancelled;
  // Their threads' status is the Slack role's to set back.
  await wakeSlack(tx, "turn_ended");
  await tx.delete(queueMessages).where(
    inArray(
      queueMessages.turnId,
      cancelled.map((turn) => turn.id),
    ),
  );
  // `result` stays for the same reason as in terminate: a retry of the
  // original request replays its acceptance from it.
  await tx
    .update(receipts)
    .set({ status: "failed", error: input.error, updatedAt: input.now })
    .where(
      and(
        inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
        eq(receipts.status, "accepted"),
        sql`${receipts.targetRef}->>'session_id' = ${input.sessionId}`,
        inArray(
          sql`${receipts.targetRef}->>'turn_id'`,
          cancelled.map((turn) => String(turn.sequence)),
        ),
      ),
    );
  return cancelled;
}

// The input receipt an unknown turn left behind. Only `unknown` rows are
// touched: an `accepted` one belongs to input that never ran, and a decision
// never rewrites `result`, which the idempotent retry of the original request
// replays (see for the same defect in finalize).
function unknownInputReceiptOf(sessionId: string, turnSequence: number) {
  return and(
    inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
    eq(receipts.status, "unknown"),
    sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
    sql`${receipts.targetRef}->>'turn_id' = ${String(turnSequence)}`,
  );
}

/**
 * abandon and confirm_completed settle one
 * outcome_unknown turn and leave the session `stopped`, where queued input
 * waits for an explicit resume and the decision receipt says whether one is
 * possible; close ends it. start_fresh and retry_restore put the session
 * back to work and dispatch its queued input.
 */
export function decideRecoveryAtomic(
  db: Database,
  input: RecoveryDecisionInput,
  hold: SessionHoldParticipation & OutsideStopParticipation,
): Promise<RecoveryDecisionResult> {
  const sessionId = input.sessionId.toLowerCase();
  const scope: IdempotencyScope = {
    principal: input.principal.ownerId,
    actor: receiptActorOf(input.principal),
    requestId: input.principal.requestId ?? null,
    operation: RECOVERY_DECISION,
    resource: sessionId,
    key: input.idempotencyKey,
  };
  const startedAt = Date.now();
  const decision = input.decision;

  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const write = {
      principal: input.principal,
      action: input.asWriter ? "session.submit" : "session.recover",
      act: "control",
      justified: input.justified === true,
    } as const;
    const opened = await openControl(tx, attempt, scope, write, {
      payloadHash: input.payloadHash,
      expectedRevision: decision.expected_revision,
      now: input.now,
      startedAt,
    });
    if ("done" in opened) return opened.done;
    const { session, now } = opened;
    // Same refusal as terminate: a pod-lifecycle session has no execution
    // whose absence could be confirmed and no kill a close could record.
    if (session.podId !== null && session.executionId === null) {
      return { outcome: "unsupported" };
    }
    // Both put the session back to work, which an emergency stop of its
    // workspace refuses on record, and one of its channel or agent refuses
    // until that is turned on again.
    if (
      decision.decision === "start_fresh" ||
      decision.decision === "retry_restore"
    ) {
      if (await agentIsDeleted(tx, session.agentReleaseId)) {
        return { outcome: "agent_deleted" };
      }
      const stopped = await workspaceStopRefusal(tx, scope, session);
      if (stopped !== null) return stopped;
      if (await hold.sessionHeld(tx, sessionId)) {
        return { outcome: "emergency_stopped" };
      }
    }

    // Whatever is decided, the session next runs from its checkpoint.
    if (session.workspaceStamp !== null) {
      await tx
        .update(sessions)
        .set({ workspaceStamp: null })
        .where(eq(sessions.id, sessionId));
    }

    let targetTurnRowId: number | null = null;
    let reset: ContextReset | null = null;
    if (decision.decision === "start_fresh") {
      const plan = await startFreshPlan(
        tx,
        session,
        decision.target_turn_id ?? null,
      );
      if ("refused" in plan) return plan.refused;
      reset = await openNewContext(tx, session, plan, decision.reason, now);
    } else if (decision.decision === "retry_restore") {
      const refused = await retryRestore(tx, session, now);
      if (refused !== null) return refused;
    } else if (decision.decision === "close") {
      if (!(await closableByRecovery(tx, session))) {
        return {
          outcome: "not_in_recovery",
          admissionState: session.admissionState,
        };
      }
      await closeSessionRow(tx, session, now);
      await hold.workClosed(tx, sessionId);
      await hold.stoppedOutside(tx, {
        sessionId,
        kind: "ended",
        actorUserId: input.principal.actor?.userId ?? null,
        key: `recovery:${session.revision}`,
      });
    } else {
      // The exit that made the turn unknown must be observed before its
      // outcome is decided: until then the executions row is the only
      // record of what is still running, and confirmExecutionGone may yet
      // write to the same turn.
      if (session.executionId !== null) {
        return { outcome: "execution_unconfirmed" };
      }
      const turn = await turnBySequence(tx, sessionId, decision.target_turn_id);
      // One the session went on without is no longer anyone's to decide: the
      // decision would stop the work that came after it.
      if (
        !turn ||
        turn.status !== "outcome_unknown" ||
        turn.sequence <= (session.unsavedTurnSequence ?? 0)
      ) {
        return {
          outcome: "turn_not_unknown",
          turnStatus: turn?.status ?? null,
        };
      }
      if (
        decision.decision === "confirm_completed" &&
        !(await checkpointCovers(tx, session, turn.sequence))
      ) {
        return { outcome: "checkpoint_not_covering" };
      }
      targetTurnRowId = turn.id;
      if (decision.decision === "abandon") {
        await abandon(tx, sessionId, turn, decision.reason, now);
      } else {
        await confirmCompleted(tx, sessionId, turn, decision, now);
      }
      // The thread's answer, or its status set back, is the Slack role's.
      await wakeSlack(tx, "turn_ended");
      await tx
        .update(sessions)
        .set({
          revision: sql`${sessions.revision} + 1`,
          admissionState: "stopped",
          status: "stopped",
          updatedAt: now,
        })
        .where(eq(sessions.id, sessionId));
    }

    const [after] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!after) throw new Error(`Session ${sessionId} vanished mid-decision`);
    // start_fresh announced its own; the others, retry_restore included,
    // put the admission they reached on the stream, as announceStopped does
    // for a stop.
    if (
      reset === null &&
      (after.admissionState !== session.admissionState ||
        after.status !== session.status)
    ) {
      await recordStatus(tx, {
        sessionId,
        phase: publicStatus(
          after.status,
          await awaitingInputAt(tx, sessionId, await dbNow(tx)),
        ),
        extra: {
          admission_state: after.admissionState,
          decision: decision.decision,
          actor: { owner_id: input.principal.ownerId },
        },
        turnRowId: null,
        now,
      });
    }
    const result: RecoveryDecisionReceiptResult = {
      resulting_admission_state: after.admissionState,
      // The revision a resume would restore from, as `resumable` judges it;
      // none once start_fresh retired it.
      checkpoint_revision: reset === null ? restoreBaseRevision(after) : null,
      resumable:
        after.admissionState === "stopped" &&
        after.sourceDeletedAt === null &&
        after.adminStop === null &&
        (await resumableFromStopped(tx, after)),
    };
    // Every control decision leaves its audit record on the session's event
    // stream, where the operator and the SSE reader both find it.
    await recordEvent(tx, {
      sessionId,
      type: "system",
      payload: {
        type: "system",
        subtype: RECOVERY_DECISION,
        decision: decision.decision,
        target_turn_id: targetTurnIdOf(decision),
        evidence_ref:
          decision.decision === "confirm_completed"
            ? decision.evidence_ref
            : null,
        reason: decision.reason,
        actor: { owner_id: input.principal.ownerId },
        ...(reset === null
          ? {}
          : {
              context_reset_turn_id:
                reset.turnSequence === null ? null : String(reset.turnSequence),
              retired_checkpoint_revision: reset.retiredCheckpointRevision,
              cleared_checkpoint_pending_reason: reset.clearedPendingReason,
            }),
        ...result,
      },
      turnRowId: targetTurnRowId,
      now,
    });
    const response = await writeReceipt(tx, {
      scope,
      payloadHash: input.payloadHash,
      turnId: targetTurnIdOf(decision),
      result,
      now,
    });
    if (decision.decision === "close") {
      await recordEnding(tx, session, response.receipt_id);
    }
    return { outcome: "accepted", response };
  });
}

function targetTurnIdOf(decision: RecoveryDecisionRequest): string | null {
  return decision.decision === "abandon" ||
    decision.decision === "confirm_completed"
    ? decision.target_turn_id
    : decision.decision === "start_fresh"
      ? (decision.target_turn_id ?? null)
      : null;
}

type ContextReset = {
  turnSequence: number | null;
  retiredCheckpointRevision: number | null;
  clearedPendingReason: string | null;
};

/**
 * start_fresh: the operator accepts that the turns so far will not
 * be in the engine's context and lets the session go on without them. Every
 * checkpoint up to the current pointer is retired — the next worker starts a
 * new engine session and restores nothing, not even an older checkpoint,
 * which would also roll the workspace back — and the turns that ran stop
 * counting as a gap. A pending checkpoint reason goes with them: it was about
 * the transcript being given up. Queued input is dispatched as on a resume.
 *
 * Offered where the session is out of dispatch waiting on an operator
 * (recovery_required) or stopped without a way to resume; never over an
 * unknown turn, which abandon or confirm_completed settles first, and never
 * while the last execution may still be running.
 */
type DecisionRefusal = Exclude<
  RecoveryDecisionResult,
  { outcome: "accepted" | "replayed" }
>;

/** What a start_fresh leaves behind: turns it settles, and runs none of. */
export type StartFreshPlan = {
  unknown: number[];
  stopped: StoppedBeforeAnswer | null;
};

/**
 * Why start_fresh would be refused now, or what it would leave behind; read
 * by the decision, by a message that opens a new context, and by the session
 * detail. targetTurnId, when given, has to name the earliest unknown turn.
 */
export async function startFreshPlan(
  tx: Database,
  session: SessionRow,
  targetTurnId: string | null,
): Promise<{ refused: DecisionRefusal } | StartFreshPlan> {
  const eligible =
    session.admissionState === "recovery_required" ||
    (session.admissionState === "stopped" &&
      !(await resumableFromStopped(tx, session)));
  if (!eligible) {
    return {
      refused: {
        outcome: "not_in_recovery",
        admissionState: session.admissionState,
      },
    };
  }
  if (session.executionId !== null) {
    return { refused: { outcome: "execution_unconfirmed" } };
  }
  // start_fresh dispatches queued input like a resume does.
  if (session.executionRevokedAt !== null) {
    return { refused: { outcome: "execution_revoked" } };
  }
  if (session.sourceDeletedAt !== null) {
    return { refused: { outcome: "source_deleted" } };
  }
  if (session.adminStop !== null) {
    return { refused: { outcome: "terminated" } };
  }
  const unknown = await earliestUnknownTurn(tx, session.id);
  if (targetTurnId !== null && unknown !== targetTurnId) {
    const turn = await turnBySequence(tx, session.id, targetTurnId);
    return {
      refused: {
        outcome: "turn_not_unknown",
        turnStatus: turn?.status ?? null,
      },
    };
  }
  if (unknown !== null && !(await noCommittedCheckpoint(tx, session))) {
    return { refused: { outcome: "unknown_turn_left", turnId: unknown } };
  }
  // Same as resume: an active session must not have its workspace
  // removed underneath the worker the reset launches.
  if (session.workspaceReclaimId !== null) {
    return { refused: { outcome: "workspace_reclaiming" } };
  }
  if (pinRefusesLive(session)) return { refused: { outcome: "pin_required" } };
  const rows =
    unknown === null
      ? []
      : await tx
          .select({ sequence: turns.sequence })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, session.id),
              eq(turns.status, "outcome_unknown"),
              sql`NOT ${leftUnknown('"turns"')}`,
            ),
          );
  return {
    unknown: rows.map((row) => row.sequence),
    stopped: await stoppedBeforeAnswer(tx, session),
  };
}

const OUTER_SESSION = sessionAlias("sessions");

/**
 * Whether a notice of the outer statement's `turns` row says the next message
 * starts the session over:
 * startFreshPlan's revoke and source checks and nothingSaved, for
 * an unknown turn of its `sessions` row, spelled in SQL; a closed session
 * takes no decision. The plan refuses more than this reads (a workspace
 * being reclaimed, a live execution, pins, the session's admission).
 */
export const startFreshOffered = sql<boolean>`COALESCE(${turns.status} = 'outcome_unknown' AND ${sessions.admissionState} <> 'closed' AND ${sessions.executionRevokedAt} IS NULL AND ${sessions.sourceDeletedAt} IS NULL AND ${sessions.adminStop} IS NULL AND ${nothingSaved(contextOfRow(OUTER_SESSION, expression(sql`${OUTER_SESSION}.id`)))}, false)`;

/** That notice waits for the turn's worker: until it is gone the session takes
 * no message. */
export const startFreshWaits = sql<boolean>`(${sessions.executionId} IS NOT NULL AND ${startFreshOffered})`;

/**
 * Takes a plan startFreshPlan did not refuse, under the session lock it was
 * read under: what it leaves behind ends, and the session works again.
 */
export async function openNewContext(
  tx: Database,
  session: SessionRow,
  plan: StartFreshPlan,
  reason: string,
  now: Date,
): Promise<ContextReset> {
  // Read before the turns are settled: their context goes too.
  const { lastRanTurn } = await contextCoverage(tx, session);
  const gaveUp = Math.max(
    lastRanTurn ?? session.contextResetTurnSequence ?? 0,
    await leaveBehind(tx, session.id, plan, reason, now),
  );
  const reset: ContextReset = {
    turnSequence: gaveUp === 0 ? null : gaveUp,
    retiredCheckpointRevision:
      session.checkpointRevision ?? session.contextResetCheckpointRevision,
    clearedPendingReason: session.checkpointPendingReason,
  };
  const queued = await queuedTurnCount(tx, session.id);
  const staleRevision =
    (await volumeIsStale(tx, session)) && !(await workspaceDamaged(tx, session))
      ? await pointerWorkspace(tx, session)
      : null;
  const retired = await retireContext(tx, session, reset.turnSequence, now);
  const status = await takeInputAgain(tx, session.id, {
    revision: sql`${sessions.revision} + 1`,
    leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
    ...retired,
    // The operator's decision restores nothing, not a workspace either,
    // and stands in for a restart still asked for: the next worker goes on
    // from the session's volume. One behind the workspace is written over
    // with the pointer's.
    ...CONTEXT_RESTART_CLEARED,
    workspaceRestoreRevision: staleRevision,
    updatedAt: now,
    workspaceReclaimedAt: null,
    workspaceStamp: null,
  });
  await signalQueuedInput(tx, session, queued, now);
  // The checkpoint a parked turn would resume from is retired with the rest.
  await cancelParkedRequests(tx, { sessionId: session.id }, now);
  await recordStatus(tx, {
    sessionId: session.id,
    phase: status,
    extra: {
      admission_state: "active",
      context_reset_turn_id:
        reset.turnSequence === null ? null : String(reset.turnSequence),
      ...(plan.stopped === null ? {} : { stopped_before_answer: true }),
    },
    turnRowId: null,
    now,
  });
  return reset;
}

/**
 * What a person's next message starts over, when the session waits on a
 * person before its first answer: openNewContext takes both. Null when the
 * message is refused as in any other recovery.
 */
export async function messageStartsOver(
  tx: Database,
  sessionId: string,
): Promise<{ session: SessionRow; plan: StartFreshPlan } | null> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (session?.admissionState !== "recovery_required") return null;
  const plan = await startFreshPlan(tx, session, null);
  return "refused" in plan || plan.stopped === null ? null : { session, plan };
}

/**
 * Goes on from the last save over a context gap, with what waits in line.
 * With no save to go on from the gap is raised; and when a person already
 * wrote after the turn that stopped the session before its first answer, it
 * goes on with what they wrote, as it would had the gap been raised before
 * their message came. Returns whether the gap was raised.
 */
export async function goOnOrRaiseGap(
  tx: Database,
  gap: Parameters<typeof raiseContextGap>[1],
): Promise<boolean> {
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, gap.session.id));
  const point = session && (await savedPointOf(tx, session));
  if (session && point) {
    await goOnFromSave(tx, session, point, { work: [], now: gap.now });
    return false;
  }
  await raiseContextGap(tx, gap);
  const startsOver = await messageStartsOver(tx, gap.session.id);
  const endedAt = startsOver?.plan.stopped?.turn.endedAt;
  if (!startsOver || !endedAt) return true;
  const [next] = await tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, gap.session.id),
        eq(turns.status, "queued"),
        personWaitsOnTurn,
        gt(turns.createdAt, endedAt),
      ),
    )
    .limit(1);
  if (next === undefined) return true;
  await openNewContext(
    tx,
    startsOver.session,
    startsOver.plan,
    "The next message started a new context",
    gap.now,
  );
  return true;
}

/**
 * goOnOrRaiseGap at a claim: the session goes on under another launch, or
 * waits for an operator, and `launch` is asked to go so the scheduler
 * reclaims it rather than rebuilding it.
 */
export async function gapAtClaim(
  tx: Database,
  launch: { executionId: string },
  gap: Omit<Parameters<typeof goOnOrRaiseGap>[1], "detectedAt">,
): Promise<boolean> {
  const raised = await goOnOrRaiseGap(tx, { ...gap, detectedAt: "claim" });
  await tx
    .update(executions)
    .set({ desiredState: "terminated" })
    .where(eq(executions.id, launch.executionId));
  return raised;
}

/**
 * Whether the session stopped because no worker could bring it back: its
 * restores failed, or its resume from `paused` did. A failed resume leaves no
 * word of that on the row, in this release or an earlier one, so it is told
 * by what every other stop leaves behind: a turn of unknown outcome, a turn
 * the checkpoint does not cover, a transcript that takes no more work, no
 * restore point, or `idle` while it waits at its last save (waitAtSave), whose
 * `session_endings` row may outlive the wait. The stream would say it too, but
 * its events are archived.
 */
async function failedToComeBack(
  tx: Database,
  session: SessionRow,
): Promise<boolean> {
  if (
    session.admissionState !== "recovery_required" ||
    !hasRestorePoint(session)
  ) {
    return false;
  }
  return (
    stoppedByRestores(session) ||
    (session.status !== "idle" &&
      !storedPendingReasonHoldsWork(session.checkpointPendingReason) &&
      (await earliestUnknownTurn(tx, session.id)) === null &&
      !contextGap(session, await contextCoverage(tx, session)))
  );
}

/**
 * retry_restore: the restores that stopped the session failed on
 * something outside it — a proxy damaging the read in transit, a wrong store
 * path — which the operator has since fixed. The count starts over and the
 * next claim restores what the failing ones did: the pointer is not touched.
 * Queued input is dispatched as on a resume.
 *
 * Only for a session that failed to come back. Any other hold
 * — an unknown turn, a context gap, a startup with nothing to restore — is
 * not answered by restoring the same checkpoint again.
 */
export async function retryRestoreRefusal(
  tx: Database,
  session: SessionRow,
): Promise<DecisionRefusal | null> {
  if (!(await failedToComeBack(tx, session))) {
    return {
      outcome: "not_restore_failed",
      admissionState: session.admissionState,
    };
  }
  if (session.executionId !== null) return { outcome: "execution_unconfirmed" };
  if (session.executionRevokedAt !== null) {
    return { outcome: "execution_revoked" };
  }
  if (session.sourceDeletedAt !== null) return { outcome: "source_deleted" };
  if (session.adminStop !== null) return { outcome: "terminated" };
  const unknown = await earliestUnknownTurn(tx, session.id);
  if (unknown !== null) {
    return { outcome: "unknown_turn_left", turnId: unknown };
  }
  if (session.workspaceReclaimId !== null) {
    return { outcome: "workspace_reclaiming" };
  }
  if (pinRefusesLive(session)) return { outcome: "pin_required" };
  return null;
}

async function retryRestore(
  tx: Database,
  session: SessionRow,
  now: Date,
): Promise<DecisionRefusal | null> {
  const refusal = await retryRestoreRefusal(tx, session);
  if (refusal !== null) return refusal;
  const queued = await queuedTurnCount(tx, session.id);
  await takeInputAgain(tx, session.id, {
    revision: sql`${sessions.revision} + 1`,
    leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
    ...RESTORE_FAILURES_CLEARED,
    updatedAt: now,
    workspaceReclaimedAt: null,
  });
  await signalQueuedInput(tx, session, queued, now);
  return null;
}

// A decision settles a turn that ended when its execution went: that time
// stays, and `decided_at` is the decision's.
const endedBefore = (now: Date) => sql`coalesce(${turns.endedAt}, ${now})`;

// The input is given up: it will not run again and its queue head goes,
// but the outcome flag stays true because what the execution did outside
// before it vanished is still unknown. Nothing here undoes those effects.
async function abandon(
  tx: Database,
  sessionId: string,
  turn: { id: number; sequence: number; resultJson: unknown },
  reason: string,
  now: Date,
) {
  await tx
    .update(turns)
    .set({
      status: "cancelled",
      terminalReason: cancelledFor("operator_abandoned"),
      endedAt: endedBefore(now),
      resultJson: settledResultJson(turn.resultJson, {
        decision: "abandon",
        evidence_ref: null,
        reason,
        decided_at: now.toISOString(),
      }),
    })
    .where(eq(turns.id, turn.id));
  await tx.delete(queueMessages).where(eq(queueMessages.turnId, turn.id));
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: {
        code: "SESSION_STOPPED",
        message:
          "input abandoned by an operator recovery decision; it will not run again and effects it already had outside are not reverted",
      },
      updatedAt: now,
    })
    .where(unknownInputReceiptOf(sessionId, turn.sequence));
}

// The operator vouches, with evidence, that the turn's work is done. The
// turn ends completed and its input receipt succeeds. The checkpoint pointer
// is not moved (only finalizeAtomic commits one); the caller has already
// checked that it reaches this turn.
async function confirmCompleted(
  tx: Database,
  sessionId: string,
  turn: { id: number; sequence: number; resultJson: unknown },
  decision: { evidence_ref: string; reason: string },
  now: Date,
) {
  await tx
    .update(turns)
    .set({
      status: "completed",
      outcomeUnknown: false,
      terminalReason: "operator_confirmed",
      endedAt: endedBefore(now),
      resultJson: settledResultJson(turn.resultJson, {
        decision: "confirm_completed",
        evidence_ref: decision.evidence_ref,
        reason: decision.reason,
        decided_at: now.toISOString(),
      }),
    })
    .where(eq(turns.id, turn.id));
  await tx.delete(queueMessages).where(eq(queueMessages.turnId, turn.id));
  await tx
    .update(receipts)
    .set({ status: "succeeded", error: null, updatedAt: now })
    .where(unknownInputReceiptOf(sessionId, turn.sequence));
}

/**
 * The input receipts of a closed session's unknown turns stay unknown, but no
 * longer say a recovery decision is waited for: nobody can make one.
 */
export async function closeUnknownInputs(
  tx: Database,
  sessionId: string,
  now: Date,
): Promise<void> {
  await tx
    .update(receipts)
    .set({
      error: {
        code: "SESSION_CLOSED",
        message: "the session closed before the turn's outcome was known",
      },
      updatedAt: now,
    })
    .where(
      and(
        inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
        eq(receipts.status, "unknown"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
      ),
    );
}

// The session ends unrecoverable. Queued input is cancelled and pending
// requests invalidated as for terminate; an execution still bound gets the
// same kill outbox, and whatever control receipt was waiting on that kill
// or on a resume is closed as superseded so nothing stays `accepted`.
// outcome_unknown turns keep that status: closing does not answer them.
export async function closeSessionRow(
  tx: Database,
  session: SessionRow,
  now: Date,
  supersededBy = "superseded by an operator close decision",
): Promise<{ cancelledTurnCount: number }> {
  const cancelled = await cancelQueuedInput(tx, {
    sessionId: session.id,
    terminalReason: "closed",
    error: {
      code: "SESSION_CLOSED",
      message: "input cancelled by close before it ran",
    },
    now,
  });
  await closeUnknownInputs(tx, session.id, now);
  await cancelParkedRequests(tx, { sessionId: session.id }, now);
  await tx
    .update(pendingRequests)
    .set({ resolvedAt: now })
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
  if (session.executionId !== null) {
    const outbox = await tx
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, session.executionId))
      .returning({ id: executions.id });
    if (outbox.length !== 1) {
      throw new Error(
        `Session ${session.id} points at execution ${session.executionId} which has no row`,
      );
    }
    // As in terminate: a rebuild the scheduler still intends
    // would otherwise follow the kill.
    await tx
      .update(workerLaunches)
      .set({ replacementReason: null })
      .where(eq(workerLaunches.executionId, session.executionId));
  }
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: {
        code: "CONTROL_SUPERSEDED",
        message: supersededBy,
      },
      updatedAt: now,
    })
    .where(
      and(
        inArray(receipts.operation, SUPERSEDED_CONTROL_OPERATIONS),
        inArray(receipts.status, ["accepted", "unknown"]),
        sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
      ),
    );
  await tx
    .update(sessions)
    .set({
      revision: sql`${sessions.revision} + 1`,
      // The epoch moves whether or not something is bound: a worker that
      // was still up is fenced out from here.
      leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
      ...closedSession("other"),
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  return { cancelledTurnCount: cancelled.length };
}

/**
 * A stopped session admits input
 * again from its committed checkpoint. Unknown turns and unconfirmed exits
 * are the operator's to settle first, and a session with no checkpoint has
 * nothing to restore. Cancelled input stays cancelled; what is still
 * queued is signalled for a new worker. `paused` and `pausing` are handed
 * to resumePauseFamily.
 */
/**
 * The surface's part in a resume: whether it holds the session stopped, and
 * what a parked turn the resume carries on is stored with.
 */
export type SessionResumeParticipation = SessionHoldParticipation &
  ContinuationSources;

export function resumeAtomic(
  db: Database,
  input: ResumeSessionInput,
  hold: SessionResumeParticipation,
): Promise<ResumeSessionResult> {
  const sessionId = input.sessionId.toLowerCase();
  const scope: IdempotencyScope = {
    principal: input.principal.ownerId,
    actor: receiptActorOf(input.principal),
    requestId: input.principal.requestId ?? null,
    operation: RESUME,
    resource: sessionId,
    key: input.idempotencyKey,
  };
  const startedAt = Date.now();

  return transactionWithBindingRetry(db, async (tx, attempt) => {
    await lockIdempotencyScope(tx, scope);
    const existing = await findIdempotent(tx, scope);
    const replay = controlReplay(existing, input.payloadHash);
    if (replay) return replay;
    const lifts = input.expectedRevision === HEAVY_TOKEN_USE;
    const writer = await lockSessionWriter(tx, {
      principal: input.principal,
      action: lifts ? "session.submit" : "session.control",
    });
    const session = await lockSessionForControl(tx, {
      sessionId,
      ownerId: scope.principal,
      attempt,
    });
    if (!session) return { outcome: "not_found" };
    // Its agent's use rows come before the teams the refusal reads; said after.
    const previewHeld =
      !session.preview ||
      (await lockPreviewFeed(tx, input.principal, writer.requester, session));
    const outcome = await writer.refusal(session);
    if (outcome !== null) return { outcome };
    if (!previewHeld) return { outcome: "preview_refused" };
    const now = controlClock(input.now, startedAt);
    if (session.admissionState === "closed") {
      return { outcome: "rejected", admissionState: "closed" };
    }
    // Paused for another reason since, its pause is not this one's to lift.
    if (
      lifts &&
      !(
        (session.admissionState === "paused" ||
          session.admissionState === "pausing") &&
        session.pauseReason === HEAVY_TOKEN_USE
      )
    ) {
      return { outcome: "went_on" };
    }
    if (!lifts && session.revision !== input.expectedRevision) {
      return {
        outcome: "revision_conflict",
        currentRevision: session.revision,
      };
    }
    if (await agentIsDeleted(tx, session.agentReleaseId)) {
      return { outcome: "agent_deleted" };
    }
    // whatever state the revocation left, the owner cannot bring
    // the execution back; only the operator's restore lifts it.
    if (session.executionRevokedAt !== null) {
      return { outcome: "execution_revoked" };
    }
    // Stopped for a deleted source: nothing brings it back, close ends it.
    if (session.sourceDeletedAt !== null) return { outcome: "source_deleted" };
    if (session.takeoverRequiredAt !== null) {
      return { outcome: "awaiting_takeover" };
    }
    // An owner stopped the whole workspace: nothing resumes, on record.
    const stopped = await workspaceStopRefusal(tx, scope, session);
    if (stopped !== null) return stopped;
    // An owner stopped the agent in the session's channel: only turning the
    // channel on again lets it go on.
    if (await hold.sessionHeld(tx, sessionId)) {
      return { outcome: "emergency_stopped" };
    }
    // An owner stopped it: its requester goes on in a new session instead.
    if (session.adminStop !== null) return { outcome: "terminated" };
    // stopping: the kill is not yet observed. recovery_required: a turn is
    // unknown. Both are RECOVERY_REQUIRED to the caller.
    if (
      session.admissionState === "stopping" ||
      session.admissionState === "recovery_required"
    ) {
      return {
        outcome: "recovery_required",
        unconfirmedTurnId: await earliestUnknownTurn(tx, sessionId),
      };
    }
    if (
      session.admissionState !== "active" &&
      session.admissionState !== "resuming" &&
      (await agentBudgetRefusesSession(tx, session))
    ) {
      return { outcome: "agent_budget_zero" };
    }
    if (
      session.admissionState === "paused" ||
      session.admissionState === "pausing"
    ) {
      return resumePauseFamily(
        tx,
        session,
        {
          scope,
          payloadHash: input.payloadHash,
          ownerId: input.principal.ownerId,
          now,
          ...(input.limits === undefined ? {} : { limits: input.limits }),
        },
        hold,
      );
    }
    if (session.admissionState !== "stopped") {
      return { outcome: "rejected", admissionState: session.admissionState };
    }
    const unknown = await earliestUnknownTurn(tx, sessionId);
    if (unknown !== null) {
      return { outcome: "recovery_required", unconfirmedTurnId: unknown };
    }
    // Resuming onto an untrusted pointer would also wedge an idle session:
    // appends stay refused while the blocker stands, and only a new run's
    // checkpoint clears it. Resuming onto one that predates a turn that ran
    // would bring the session back without that turn. start_fresh
    // or close is the way out instead.
    if (
      !hasRestorePoint(session) ||
      !(await resumableFromStopped(tx, session))
    ) {
      return { outcome: "checkpoint_unavailable" };
    }
    if (session.podId !== null) return { outcome: "unsupported" };
    // Checked last, so a refusal that retrying cannot fix is the one given.
    if (session.workspaceReclaimId !== null) {
      return { outcome: "workspace_reclaiming" };
    }
    if (pinRefusesLive(session)) return { outcome: "pin_required" };

    // As from a pause: a parked turn the stop left waiting goes on once
    // nothing it asked is still open.
    const parked = await closeParkedGroup(
      tx,
      session,
      { by: "resume", at: await dbNow(tx) },
      hold,
    );
    if (parked.outcome === "pending_requests_open") return parked;
    const refused =
      parked.refused === undefined
        ? {}
        : { refused: callerLimitedRefusal(parked.refused) };

    const queued = await queuedTurnCount(tx, sessionId);
    const status = await takeInputAgain(tx, sessionId, {
      revision: sql`${sessions.revision} + 1`,
      leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
      updatedAt: now,
      workspaceReclaimedAt: null,
    });
    await signalQueuedInput(tx, session, queued, now);
    // The revision the next worker restores: after a fallback, not the
    // damaged pointer.
    const restoredFrom =
      session.checkpointFallbackRevision ?? session.checkpointRevision;
    const result: ResumeReceiptResult = {
      resulting_admission_state: "active",
      checkpoint_revision: restoredFrom,
      queued_turn_count: queued,
    };
    await recordStatus(tx, {
      sessionId,
      phase: status,
      extra: {
        admission_state: "active",
        resumed_from_checkpoint_revision: restoredFrom,
        actor: { owner_id: input.principal.ownerId },
      },
      turnRowId: null,
      now,
    });
    const response = await writeReceipt(tx, {
      scope,
      payloadHash: input.payloadHash,
      turnId: null,
      result,
      now,
    });
    return { outcome: "accepted", response: { ...response, ...refused } };
  });
}
