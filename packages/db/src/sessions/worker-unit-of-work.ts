import {
  AFTER_TURN_FIELD,
  AGENT_WORKSPACE_MCP_SERVERS_MAX,
  BEFORE_INPUT_TURN_REASONS,
  budgetEndedTerminal,
  type CheckpointBlockReason,
  type CheckpointRef,
  catalogMcpSkippedEventDataSchema,
  checkpointBlockReasonSchema,
  ENDED_ATTEMPT_STATES,
  type EnvRefusal,
  KILL_RECEIPT_OPERATIONS,
  MODEL_NOT_ALLOWED_EVENT_CODE,
  type ModelCutCause,
  memoryAccessSchema,
  type PendingRememberRule,
  type PermissionGrant,
  RESPONSE_LANGUAGE_VALUES,
  rememberRuleSchema,
  type SessionExtension,
  sha256HexSchema,
  specSourceSchema,
  type TerminalTurnStatus,
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
  terminalTurnStatusSchema,
  UNFINISHED_TURN_STATUSES,
  WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
  type WorkerEvent,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  budgetExceeded,
  CHECKPOINT_ROOT_PARENT,
  type CheckpointPointer,
  type CheckpointStateInput,
  type CheckpointStateResult,
  type ClaimCatalog,
  type ClaimInput,
  type ClaimResult,
  type CommitCheckpointInput,
  type CommitCheckpointResult,
  type CommitEventsInput,
  type CommitEventsResult,
  type ConfirmExecutionGoneInput,
  type ConfirmExecutionGoneResult,
  checkpointReasonBlocks,
  checkpointReasonHoldsWork,
  type EgressAuthorization,
  type EgressPurpose,
  type ExtensionsStateInput,
  type ExtensionsStateResult,
  type FailResumeInput,
  type FailResumeResult,
  type FinalizeInput,
  type FinalizeResult,
  type HeartbeatInput,
  type HeartbeatResult,
  type InstalledEngine,
  LEGACY_CONFIG_TOKEN,
  launchNonceFingerprint,
  type NextInputInput,
  type NextInputPendingInput,
  type NextInputResult,
  nextPendingReason,
  type PeekCheckpointCommitInput,
  type PeekCheckpointCommitResult,
  type PeekFinalizeInput,
  type PeekFinalizeResult,
  type ProviderUsageInput,
  type ProviderUsageResult,
  payloadHash,
  placementRefusal,
  pluginNamesApart,
  publicStatus,
  type ReadyInput,
  type ReadyResult,
  type ReleaseInput,
  type ReleaseResult,
  type ResolvedCredential,
  type RestoreBaseInput,
  type RestoreBaseResult,
  reservationTokens,
  runnableOfEngine,
  runtimeConfigOfSpec,
  runtimeShipped,
  type SessionBudget,
  type SessionPlacement,
  sameCombination,
  storedPendingReasonHoldsWork,
  TRANSCRIPT_LIMITS,
  transcriptLimitReachedEvent,
  transcriptWarnBytes,
  verifyReleaseSpec,
  WORKER_LEASE_LOST_END_REASON,
  WORKER_OWNERSHIP_LOST_REASON,
  type WorkerBinding,
  type WorkerFence,
  type WorkerUnitOfWork,
  withEarlierConfig,
  withoutDeniedTools,
} from "@werft-ai/platform";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { builtinToolsDenyOf } from "../access-control/agent-caller-limits.ts";
import {
  envStartRefusal,
  plainEnvOf,
  recordEnvRefusal,
} from "../access-control/env-variables.ts";
import {
  enqueueCheckpointFallbackNotices,
  enqueueCheckpointStorageLimitNotices,
  enqueueCheckpointUnrestoredNotices,
  enqueueSessionModelMoveNotices,
  writeModelCut,
} from "../access-control/model-cut-notices.ts";
import { queuePushFollowUps } from "../action/push-follow-ups.ts";
import { settleTurnPushIntents } from "../action/push-intents.ts";
import {
  type RuntimeFingerprint,
  runtimeColumns,
  runtimeOfColumns,
  sessionRuntimeOnce,
} from "../checkpoints/checkpoint-runtime.ts";
import {
  earliestUnknownTurn,
  INPUT_RECEIPT_OPERATIONS,
  LAUNCHABLE_ADMISSION_STATES,
  OPEN_TURN_STATUSES,
  parseTurnSequence,
  withinBudget,
} from "../control-shared.ts";
import { encodeEventCursor } from "../cursors.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import { pinnedPluginSourcesOf } from "../extensions/index.ts";
import {
  retiredCatalogServerOfSession,
  sessionGitHubMcpOf,
} from "../github/mcp-egress.ts";
import {
  lockProviderExchange,
  reservedCallOf,
  settleProviderExchange,
} from "../limits/provider-exchanges.ts";
import { clearToldDroppedPaths } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  catalogMismatchCause,
  quarantineLaunch,
  variablesRefusedCause,
} from "../scheduler/launch-quarantine.ts";
import {
  achievementJudgments,
  agentReleases,
  agents,
  approvalCheckpoints,
  attempts,
  checkpointOutputs,
  checkpoints,
  events,
  executions,
  MAX_SESSION_COST_USD,
  pendingRequests,
  permissionGrants,
  providerUsage,
  queueMessages,
  receipts,
  retiredCatalogMcpNotices,
  sessions,
  settingsGeneration,
  turnContinuations,
  turns,
  unassignedSessions,
  workerCredentials,
  workerImageRefusals,
  workerLaunches,
  workers,
  workspaces,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { queueAchievementJudgment } from "./achievement-judgments.ts";
import { finishClose, recordDrainedTaskClose } from "./close-control.ts";
import { contextCoverage, contextGap, raiseContextGap } from "./context-gap.ts";
import {
  type ControlResultEvent,
  logControlResult,
} from "./control-observability.ts";
import { terminateReceiptResult } from "./control-unit-of-work.ts";
import {
  deliveredTurnInput,
  type InputSources,
  recordCutOff,
} from "./cut-off-input.ts";
import { CLOSE, drainBlocker, drainOf, openDrainReceipt } from "./drain.ts";
import { deleteAttemptEgressDenials } from "./egress-denials.ts";
import {
  egressTurnStopped,
  type LastHandedTurn,
  lastHandedTurn,
} from "./egress-turn.ts";
import {
  type AttemptRow,
  acquireFence,
  fenceRejection,
  leaseHeld,
  type SessionRow,
} from "./fence.ts";
import { recordFirstReply } from "./first-reply.ts";
import { memoryAccessAtHandOut } from "./memory-turns.ts";
import {
  abandonUndeliveredParked,
  type ContinuationSources,
  closeParkedGroup,
  settleContinuationInputs,
} from "./parked-group.ts";
import { openPauseReceipt, pauseReceiptResult } from "./pause-control.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import {
  abandonUndeliveredAnswers,
  closeWorkerRequests,
  parkTurnRequests,
  recordLostInputWait,
} from "./pending-requests.ts";
import { awaitingInputAt } from "./pending-status.ts";
import {
  boundedReason,
  RESTORE_FAILURES_CLEARED,
  recordStartupFailure,
  restoreRetryDue,
  unsupportedFeaturesEndReason,
} from "./restore-failures.ts";
import {
  completeResume,
  failResume,
  RESUME_LAUNCH_LIMIT,
  resumeLaunchesSpent,
} from "./resume-control.ts";
import { wakeScheduler } from "./scheduler-wake.ts";
import {
  notBefore,
  recordEvent,
  recordInputWaitStage,
  recordStatus,
  streamClock,
} from "./session-events.ts";
import { movedSessionPin } from "./session-spec-pin.ts";
import { refuseWithoutSources } from "./source-participation.ts";
import { insertToolCallAudits } from "./tool-call-audit.ts";
import {
  settleTurnInterrupts,
  turnInterruptPending,
} from "./turn-interrupts.ts";
import {
  type SessionPlaceParticipation,
  sessionWorkspaceMcpOf,
} from "./workspace-mcp-egress.ts";

type ImageRuntime = NonNullable<WorkerBinding["launchRuntime"]>;

// Heartbeats travel over a network and can land out of order. The durable
// state is the furthest phase the attempt has been reported to reach, so a
// late "starting" cannot walk a running attempt backwards for readers.
export const ATTEMPT_PHASE_ORDER: Record<string, number> = {
  starting: 0,
  running: 1,
  draining: 2,
};

// finalize never reports `cancelled`: that terminal comes from an operator
// recovery decision, not from the worker.
const workerTerminalSchema = terminalTurnStatusSchema.exclude(["cancelled"]);

// Success, failure and user interrupt each get their own
// session state, and an unknown outcome never takes the idle path.
const SESSION_STATUS_BY_TERMINAL: Record<
  TerminalTurnStatus,
  "idle" | "failed" | "stopped"
> = {
  completed: "idle",
  failed: "failed",
  interrupted: "stopped",
  cancelled: "stopped",
  outcome_unknown: "failed",
};
const RECEIPT_STATUS_BY_TERMINAL: Record<
  TerminalTurnStatus,
  "succeeded" | "failed" | "unknown"
> = {
  completed: "succeeded",
  failed: "failed",
  interrupted: "failed",
  cancelled: "failed",
  outcome_unknown: "unknown",
};

export { acquireFence, leaseHeld };

// Every fenced write repeats these predicates so a row the lock did not
// cover (or a concurrent epoch bump) can never be written by a stale
// attempt, independently of the application-level check.
function fencedSession(fence: WorkerFence) {
  return and(
    eq(sessions.id, fence.sessionId),
    eq(sessions.leaseEpoch, fence.leaseEpoch),
    eq(sessions.executionGeneration, fence.executionGeneration),
    eq(sessions.authRevision, fence.authRevision),
  );
}

function ownedAttempt(fence: WorkerFence) {
  return and(
    eq(attempts.id, fence.attemptId),
    eq(attempts.sessionId, fence.sessionId),
    eq(attempts.leaseEpoch, fence.leaseEpoch),
    eq(attempts.executionGeneration, fence.executionGeneration),
    eq(attempts.authRevision, fence.authRevision),
    notInArray(attempts.state, ENDED_ATTEMPT_STATES),
  );
}

// `at` is the database time the lease was last judged held at. Re-reading
// the clock inside the write would let the lease end between the check and
// the write, turning an ordinary expiry into a zero-row internal error.
function fencedAttempt(fence: WorkerFence, at: Date) {
  return and(ownedAttempt(fence), gt(attempts.leaseExpiresAt, at));
}

function expectFenced(rows: unknown[], what: string) {
  if (rows.length !== 1) {
    throw new Error(`Fenced ${what} write affected ${rows.length} rows`);
  }
}

// The worker may only ever be told less than it has. `at` came through a
// Date, which drops the database's sub-millisecond part, so it may stand up
// to 1ms before the instant actually read: counted from the next whole
// millisecond instead.
/** On the receipt and the status event of a turn its worker's lost lease ended. */
const WORKER_OWNERSHIP_LOST_MESSAGE =
  "the worker lost its lease before the turn was finalized; the session goes on from its last checkpoint";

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

function leaseRemainingMs(leaseExpiresAt: Date, at: Date): number {
  return Math.max(0, leaseExpiresAt.getTime() - (at.getTime() + 1));
}

// The system event a restore that fell back to an earlier revision leaves.
export const CHECKPOINT_RESTORE_FALLBACK = "checkpoint_restore_fallback";

/**
 * The timeline line and the thread notice for paths a restore left out,
 * once per revision brought back: a ready report sent again, or another
 * attempt restoring the same checkpoint, finds the line already there.
 */
async function recordUnrestoredPaths(
  tx: Database,
  input: {
    sessionId: string;
    attemptId: string;
    restoredRevision: number;
    unrestored: { paths: readonly string[]; count: number };
    now: Date;
  },
): Promise<void> {
  const unrestored = {
    paths: [...input.unrestored.paths],
    count: Math.max(input.unrestored.count, input.unrestored.paths.length),
  };
  const [told] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.sessionId, input.sessionId),
        eq(events.type, "system"),
        sql`${events.payload}->>'subtype' = ${WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE}`,
        sql`${events.payload}->>'restored_revision' = ${String(input.restoredRevision)}`,
      ),
    )
    .limit(1);
  if (told === undefined) {
    // The attempt goes in the payload, as with a fallback: the event's own
    // attempt column numbers the worker's sourced stream.
    await recordEvent(tx, {
      sessionId: input.sessionId,
      type: "system",
      payload: {
        type: "system",
        subtype: WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
        attempt_id: input.attemptId,
        restored_revision: input.restoredRevision,
        ...unrestored,
      },
      turnRowId: null,
      now: input.now,
    });
  }
  await enqueueCheckpointUnrestoredNotices(tx, {
    sessionId: input.sessionId,
    restoredRevision: input.restoredRevision,
    unrestored,
  });
}

// Turns a checkpoint may be put on after they ended: the ones that ran.
// `outcome_unknown` waits on a recovery decision, and `cancelled` never ran.
const CHECKPOINTABLE_ENDED_STATUSES = ["completed", "failed", "interrupted"];

/**
 * The turn an event for no turn belongs to: the last this attempt ended,
 * while it has none open. Never another attempt's turn: an attempt that has
 * ended none of its own leaves its events on no turn, as before.
 */
async function turnEndedLastBy(
  tx: Database,
  fence: WorkerFence,
): Promise<number | null> {
  const [last] = await tx
    .select({ id: turns.id, status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, fence.sessionId),
        eq(turns.attemptId, fence.attemptId),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined || OPEN_TURN_STATUSES.includes(last.status)) {
    return null;
  }
  return last.id;
}

/** The stored row of exactly this commit, when it has already landed. */
async function committedOutsideTurn(
  tx: Database,
  input: PeekCheckpointCommitInput,
): Promise<PeekCheckpointCommitResult> {
  const sequence = parseTurnSequence(input.turnId);
  if (!sequence) return { outcome: "open" };
  const [stored] = await tx
    .select({ revision: checkpoints.revision })
    .from(checkpoints)
    .innerJoin(turns, eq(turns.id, checkpoints.turnId))
    .where(
      and(
        eq(checkpoints.sessionId, input.fence.sessionId),
        eq(checkpoints.revision, input.checkpoint.revision),
        eq(checkpoints.manifestRef, input.checkpoint.manifest_ref),
        eq(checkpoints.manifestSha256, input.checkpoint.manifest_sha256),
        input.checkpoint.manifest_version === undefined
          ? isNull(checkpoints.manifestVersion)
          : eq(checkpoints.manifestVersion, input.checkpoint.manifest_version),
        eq(turns.sequence, sequence),
        eq(turns.attemptId, input.fence.attemptId),
      ),
    )
    .limit(1);
  return stored === undefined
    ? { outcome: "open" }
    : { outcome: "replayed", turnId: input.turnId, revision: stored.revision };
}

type OutsideTurnTarget =
  | { outcome: "ok"; turnRowId: number }
  | { outcome: "turn_not_found" }
  | { outcome: "turn_refused"; reason: string };

/**
 * The turn a commit outside a turn names, while a checkpoint may still be
 * put on it: the last turn this attempt finalized, and only until the next
 * one starts. That turn's finalize commits what covers both, and a capture
 * from before it must not land over it. A turn still queued has not started.
 */
async function outsideTurnTarget(
  tx: Database,
  fence: WorkerFence,
  turnId: string,
  lock: boolean,
): Promise<OutsideTurnTarget> {
  const sequence = parseTurnSequence(turnId);
  if (!sequence) return { outcome: "turn_not_found" };
  const named = tx
    .select({
      id: turns.id,
      status: turns.status,
      sequence: turns.sequence,
      attemptId: turns.attemptId,
    })
    .from(turns)
    .where(
      and(eq(turns.sessionId, fence.sessionId), eq(turns.sequence, sequence)),
    )
    .limit(1);
  const [turn] = await (lock ? named.for("update") : named);
  if (!turn || turn.attemptId !== fence.attemptId) {
    return { outcome: "turn_not_found" };
  }
  if (!CHECKPOINTABLE_ENDED_STATUSES.includes(turn.status)) {
    return {
      outcome: "turn_refused",
      reason: OPEN_TURN_STATUSES.includes(turn.status)
        ? "the turn is still open; its finalize commits its checkpoint"
        : `a turn that ended ${turn.status} takes no checkpoint`,
    };
  }
  const [later] = await tx
    .select({ status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, fence.sessionId),
        gt(turns.sequence, turn.sequence),
        or(isNotNull(turns.attemptId), isNotNull(turns.deliveryStartedAt)),
      ),
    )
    .orderBy(asc(turns.sequence))
    .limit(1);
  if (later !== undefined) {
    return {
      outcome: "turn_refused",
      reason: OPEN_TURN_STATUSES.includes(later.status)
        ? "a later turn has started"
        : "it is not the last turn this attempt finalized",
    };
  }
  return { outcome: "ok", turnRowId: turn.id };
}

// Two submissions of one source_sequence are the same event only if every
// stored field matches: a reused sequence that moved to another turn or
// another time is a different event wearing the same number. The time stored
// is the one sent raised to `floor`, the stream's clock when it was written.
function sameEvent(
  stored: {
    type: string;
    payload: unknown;
    turnId: number | null;
    occurredAt: Date | null;
  },
  event: WorkerEvent,
  turnRowId: number | null,
  floor: Date | null = null,
): boolean {
  return (
    stored.type === event.event &&
    stored.turnId === turnRowId &&
    stored.occurredAt?.getTime() ===
      notBefore(new Date(event.occurred_at), floor).getTime() &&
    payloadHash(stored.payload) === payloadHash(event.data)
  );
}

// The worker drops its local buffer up to this number, so it must be the end
// of the unbroken run that starts at sequence 1: a run found further along
// says nothing about the events before it. A row with no successor ends a
// run, and the first such row ends the first run.
// Reads how a finalize stands: already committed (a replay, or a different
// body wearing the same key), or still open and waiting for this request.
// finalizeAtomic locks the row; the read-only peek does not.
async function probeFinalize(
  tx: Database,
  fence: WorkerFence,
  input: PeekFinalizeInput,
  lock: boolean,
): Promise<
  | { state: "open"; turn: typeof turns.$inferSelect; terminalHash: string }
  | { state: "settled"; result: FinalizeResult }
> {
  const sequence = parseTurnSequence(input.turnId);
  const query = sequence
    ? tx
        .select()
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, fence.sessionId),
            eq(turns.sequence, sequence),
          ),
        )
        .limit(1)
    : null;
  const rows = query ? await (lock ? query.for("update") : query) : [];
  const [turn] = rows;
  if (!turn || turn.attemptId !== fence.attemptId) {
    return { state: "settled", result: { outcome: "turn_not_found" } };
  }
  // The checkpoint and the event tail are part of what finalize commits, so a
  // retry that changes either is a different request wearing the same key —
  // and a replay must not let a different tail past the gate that only runs
  // on the first commit.
  const terminalHash = payloadHash({
    terminal: input.terminal,
    checkpoint: input.checkpoint,
    final_source_sequence: input.finalSourceSequence,
  });
  if (OPEN_TURN_STATUSES.includes(turn.status)) {
    return { state: "open", turn, terminalHash };
  }
  const stored = (turn.resultJson ?? {}) as {
    finalize_key?: unknown;
    finalize_hash?: unknown;
  };
  // A replay carries the same key and the same body; anything else would
  // report a terminal the stored turn does not have.
  if (
    stored.finalize_key !== input.finalizeKey ||
    stored.finalize_hash !== terminalHash
  ) {
    return { state: "settled", result: { outcome: "finalize_conflict" } };
  }
  const [checkpoint] = await tx
    .select({ revision: max(checkpoints.revision) })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, fence.sessionId),
        eq(checkpoints.turnId, turn.id),
      ),
    );
  return {
    state: "settled",
    result: {
      outcome: "replayed",
      result: {
        turnId: input.turnId,
        status: workerTerminalSchema.parse(turn.status),
        checkpointRevision: checkpoint?.revision ?? null,
      },
    },
  };
}

function ownEvents(fence: WorkerFence) {
  return and(
    eq(events.sessionId, fence.sessionId),
    eq(events.attemptId, fence.attemptId),
  );
}

// How far the attempt's own sequences run from 1 without a hole, as one SQL
// value: whoever asks sends it in one statement, since each round trip here
// is made under the session row lock. A stream that does not start at 1 has
// nothing durable, and the CASE keeps its successors from being computed at
// all, as the two separate queries this replaced did.
function durableThrough(tx: Database, fence: WorkerFence) {
  const own = ownEvents(fence);
  const first = tx
    .select({ sequence: sql`min(${events.sourceSequence})` })
    .from(events)
    .where(own);
  const end = tx
    .select({ sequence: sql`min(${events.sourceSequence})` })
    .from(events)
    .where(
      and(
        own,
        sql`NOT EXISTS (
          SELECT 1 FROM ${events} next
          WHERE next.session_id = ${fence.sessionId}
            AND next.attempt_id = ${fence.attemptId}
            AND next.source_sequence = ${events.sourceSequence} + 1
        )`,
      ),
    );
  return sql<number | null>`CASE WHEN (${first}) = 1 THEN (${end}) END`;
}

/**
 * What the engine said on the turn. The control plane's rows carry no source
 * sequence, and the worker's own `status` rows (an interrupt it took) are not
 * the engine's.
 */
async function turnWroteEvents(tx: Database, turnRowId: number) {
  const [row] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.turnId, turnRowId),
        isNotNull(events.sourceSequence),
        ne(events.type, "status"),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function contiguousThrough(
  tx: Database,
  fence: WorkerFence,
): Promise<number> {
  const [row] = await tx
    .select({ through: durableThrough(tx, fence) })
    .from(sql`(SELECT 1) AS one`);
  return row?.through ?? 0;
}

// What an append answers with: how far the attempt's sequences run without a
// hole, and its newest event id.
async function attemptStream(
  tx: Database,
  fence: WorkerFence,
): Promise<{ through: number; latestId: number }> {
  const latest = tx
    .select({ id: max(events.id) })
    .from(events)
    .where(ownEvents(fence));
  const [row] = await tx
    .select({
      through: durableThrough(tx, fence),
      // The driver hands a raw bigint back as text; the column's own mapping
      // makes it the number a cursor is built from.
      latestId: sql<number | null>`(${latest})`.mapWith(events.id),
    })
    .from(sql`(SELECT 1) AS one`);
  return { through: row?.through ?? 0, latestId: row?.latestId ?? 0 };
}

/**
 * What the claim tells the worker to restore: the trusted pointer, the same
 * checkpoint the context verdict was judged against — not the newest row,
 * which a blocker or a start_fresh decision may have left untrusted.
 */
async function restoreRef(
  tx: Database,
  session: SessionRow,
): Promise<CheckpointRef | null> {
  if (!hasRestorePoint(session)) return null;
  const pointer = await readCheckpointPointer(tx, session);
  if (pointer === null) return null;
  return {
    revision: pointer.revision,
    manifest_ref: pointer.manifestRef,
    manifest_sha256: pointer.manifestSha256,
    ...(pointer.manifestVersion === null
      ? {}
      : { manifest_version: pointer.manifestVersion }),
  };
}

/**
 * The one place the checkpoint pointer advances. A turn's finalize comes
 * through here, inside its fenced transaction, so there is a single answer to
 * which revision is the session's truth: the row's current pointer plus one,
 * exactly — the server handed that number out (checkpointStateAtomic), and a
 * manifest claiming a later one was written against a pointer that no longer
 * stands.
 *
 * Committing clears a blocking pending reason only when the reason came
 * from another attempt. The runtime latches a mirror failure for its whole
 * run, so a checkpoint from the attempt that reported it was captured before
 * the failure at best and says nothing about the transcript since; a fresh
 * run that re-mirrored from the local file is what a valid checkpoint
 * proves. An advisory reason (the run was not quiescent) is cleared by any
 * commit: a checkpoint that committed is exactly what it was missing. An
 * exhausted one (a transcript past the limits) is cleared like a blocking
 * one: the attempt that reported it cannot shrink its transcript.
 *
 * The first commit since start_fresh that takes the transcript past the
 * warning threshold says so on the event stream, once.
 */
/**
 * What the committing attempt's state was built on: the fallback's revision
 * when the row records one for this very attempt, the pointer otherwise.
 * Another attempt's fallback says nothing about what this one restored. A
 * base at or below the revision a start_fresh decision retired is
 * no base at all: the engine session started empty, and a fallback past this
 * checkpoint must not restore the history the operator gave up.
 */
function parentRevisionOf(session: SessionRow, attemptId: string) {
  const base =
    (session.checkpointRestoreAttemptId === attemptId
      ? session.checkpointFallbackRevision
      : null) ?? session.checkpointRevision;
  return base !== null &&
    session.contextResetCheckpointRevision !== null &&
    base <= session.contextResetCheckpointRevision
    ? CHECKPOINT_ROOT_PARENT
    : base;
}

const OUTPUT_ROWS_PER_INSERT = 5_000;

/**
 * Whether this checkpoint's out/ list is new evidence: it differs from the
 * parent revision's, path by path, or the session's latest judgment could not
 * read out/ and gave up.
 */
async function outputsAreEvidence(
  tx: Database,
  sessionId: string,
  parentRevision: number | null,
  digest: string | null,
): Promise<boolean> {
  const [parent] =
    parentRevision === null
      ? []
      : await tx
          .select({
            digest: checkpoints.outputsDigest,
            recorded: checkpoints.outputsRecorded,
          })
          .from(checkpoints)
          .where(
            and(
              eq(checkpoints.sessionId, sessionId),
              eq(checkpoints.revision, parentRevision),
            ),
          );
  // A parent that recorded no list is read as differing.
  if (parent !== undefined && !parent.recorded) return true;
  if ((parent?.digest ?? null) !== digest) return true;
  const [latest] = await tx
    .select({
      status: achievementJudgments.status,
      errorCode: achievementJudgments.errorCode,
    })
    .from(achievementJudgments)
    .where(eq(achievementJudgments.sessionId, sessionId))
    .orderBy(desc(achievementJudgments.createdAt))
    .limit(1);
  return (
    latest?.status === "failed" && latest.errorCode === "outputs_unavailable"
  );
}

export async function advanceCheckpointPointer(
  tx: Database,
  input: {
    fence: WorkerFence;
    session: SessionRow;
    checkpoint: CheckpointRef;
    turnRowId: number | null;
    now: Date;
    versionsHeld: boolean;
    transcriptBytes?: number;
    runtime?: RuntimeFingerprint;
    // Absent when the verifier did not read the manifest's outputs; the row
    // then stays outputs_recorded = false and usage reports itself partial.
    outputs?: readonly { key: string; bytes: number }[];
    /** checkpointOutputsDigest of the same list. */
    outputsDigest?: string | null;
  },
): Promise<
  | { outcome: "committed"; revision: number }
  | { outcome: "not_next"; currentRevision: number | null }
> {
  const next = (input.session.checkpointRevision ?? -1) + 1;
  if (input.checkpoint.revision !== next) {
    return {
      outcome: "not_next",
      currentRevision: input.session.checkpointRevision,
    };
  }
  // The attempt committing ran on what its restore handed it.
  const parentRevision = parentRevisionOf(input.session, input.fence.attemptId);
  await tx.insert(checkpoints).values({
    sessionId: input.fence.sessionId,
    revision: input.checkpoint.revision,
    manifestRef: input.checkpoint.manifest_ref,
    manifestSha256: input.checkpoint.manifest_sha256,
    manifestVersion: input.checkpoint.manifest_version ?? null,
    versionsHeld: input.versionsHeld,
    parentRevision,
    turnId: input.turnRowId,
    committedAt: input.now,
    // The runtime fingerprint in the manifest was computed from the model
    // this attempt claimed, which the session may have moved from since.
    model: sql`(SELECT ${attempts.model} FROM ${attempts} WHERE ${attempts.id} = ${input.fence.attemptId})`,
    transcriptBytes: input.transcriptBytes ?? null,
    ...runtimeColumns(input.runtime),
    // The claim held the worker to its launch's combination, so the
    // launch's scheme is the one the manifest's digest was computed under.
    runtimeProfileScheme: sql`(SELECT ${workerLaunches.runtimeProfileScheme} FROM ${workerLaunches} WHERE ${workerLaunches.claimedAttemptId} = ${input.fence.attemptId})`,
    outputsRecorded: input.outputs !== undefined,
    outputsDigest:
      input.outputs === undefined ? null : (input.outputsDigest ?? null),
  });
  // A manifest may name up to DEFAULT_MAX_MANIFEST_OBJECTS objects; one
  // statement for all of them would pass PostgreSQL's 65,535 bind parameters.
  const outputs = input.outputs ?? [];
  for (let start = 0; start < outputs.length; start += OUTPUT_ROWS_PER_INSERT) {
    await tx.insert(checkpointOutputs).values(
      outputs
        .slice(start, start + OUTPUT_ROWS_PER_INSERT)
        .map(({ key, bytes }) => ({
          sessionId: input.fence.sessionId,
          revision: input.checkpoint.revision,
          objectKey: key,
          bytes,
        })),
    );
  }
  if (
    input.outputs !== undefined &&
    (await outputsAreEvidence(
      tx,
      input.fence.sessionId,
      parentRevision,
      input.outputsDigest ?? null,
    ))
  ) {
    await queueAchievementJudgment(tx, input.fence.sessionId);
  }
  if (input.transcriptBytes !== undefined) {
    await warnNearTranscriptLimit(tx, input, input.transcriptBytes);
  }
  const pending = storedPendingReason(input.session.checkpointPendingReason);
  const resolvesPending =
    pending !== null &&
    (!checkpointReasonHoldsWork(pending) ||
      input.session.checkpointPendingAttemptId !== input.fence.attemptId);
  expectFenced(
    await tx
      .update(sessions)
      .set({
        checkpointRevision: input.checkpoint.revision,
        checkpointCommittedAt: input.now,
        // Whatever an earlier fallback restored, this commit now stands for
        // the session's state.
        checkpointFallbackRevision: null,
        checkpointRestoreAttemptId: null,
        updatedAt: input.now,
        ...sessionRuntimeOnce(input.runtime),
        ...(resolvesPending
          ? { checkpointPendingReason: null, checkpointPendingAttemptId: null }
          : {}),
      })
      .where(fencedSession(input.fence))
      .returning({ id: sessions.id }),
    "session pointer",
  );
  return { outcome: "committed", revision: input.checkpoint.revision };
}

/**
 * Crash park: the execution went while its turn waited on a person, and the
 * approval-wait checkpoint taken there still holds. Every condition below has
 * to hold, or the turn stays for the caller to record unknown as before:
 *
 * - the session takes work, or is pausing for the platform's own park of
 *   this wait (which then completes), and the turn is its only one in
 *   flight, asked by an attempt the session still names, with no interrupt
 *   waiting on it;
 * - (i) the turn has open requests, (ii) every one of them is bound to the
 *   same checkpoint and none has expired;
 * - (iii) no answer reached the worker past the one it had applied when it
 *   captured: the engine may have acted on that one, so neither the open
 *   rows nor any settled row of the turn may have such a delivery;
 * - (iv) no tool was admitted after the capture, and it is the revision
 *   the pointer would accept next.
 *
 * Then, in the caller's transaction, the checkpoint becomes the pointer, the
 * turn is interrupted to park (TURN_INPUT_WAIT_PARKED_REASON) and its
 * requests are parked, an answer given but never delivered included: it is
 * what resumes the turn. Returns whether it parked.
 */
async function parkOnApprovalCheckpoint(
  tx: Database,
  input: { session: SessionRow; executionId: string; now: Date },
): Promise<boolean> {
  const { session, now } = input;
  const systemPark =
    session.admissionState === "pausing" &&
    session.pauseReason === "awaiting_input";
  if (session.admissionState !== "active" && !systemPark) return false;
  const open = await tx
    .select({
      id: turns.id,
      sequence: turns.sequence,
      attemptId: turns.attemptId,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        inArray(turns.status, OPEN_TURN_STATUSES),
      ),
    );
  const [turn] = open;
  if (open.length !== 1 || turn === undefined || turn.attemptId === null) {
    return false;
  }
  const [attempt] = await tx
    .select()
    .from(attempts)
    .where(
      and(
        eq(attempts.id, turn.attemptId),
        eq(attempts.executionId, input.executionId),
        notInArray(attempts.state, ENDED_ATTEMPT_STATES),
      ),
    )
    .limit(1);
  // Still the session's own binding: until the epoch moves, collection
  // keeps this attempt's checkpoint directory.
  if (
    attempt === undefined ||
    attempt.leaseEpoch !== session.leaseEpoch ||
    attempt.executionGeneration !== session.executionGeneration ||
    attempt.authRevision !== session.authRevision
  ) {
    return false;
  }
  if (await turnInterruptPending(tx, turn.id)) return false;
  const rows = await tx
    .select({
      checkpointRef: pendingRequests.checkpointRef,
      deliveredAt: pendingRequests.deliveredAt,
      expiresAt: pendingRequests.expiresAt,
    })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.sessionId, session.id),
        eq(pendingRequests.turnId, turn.id),
        isNull(pendingRequests.settledAt),
        isNull(pendingRequests.parkedAt),
      ),
    )
    .for("update");
  const refs = new Set(rows.map((row) => row.checkpointRef));
  const [ref] = refs;
  if (
    rows.length === 0 ||
    refs.size !== 1 ||
    ref == null ||
    rows.some(
      (row) =>
        row.deliveredAt !== null || row.expiresAt.getTime() <= now.getTime(),
    )
  ) {
    return false;
  }
  const [checkpoint] = await tx
    .select()
    .from(approvalCheckpoints)
    .where(eq(approvalCheckpoints.manifestRef, ref))
    .limit(1)
    .for("update");
  if (
    checkpoint === undefined ||
    checkpoint.invalidatedAt !== null ||
    checkpoint.promotedAt !== null ||
    checkpoint.attemptId !== attempt.id ||
    checkpoint.turnId !== turn.id ||
    checkpoint.revision !== (session.checkpointRevision ?? -1) + 1
  ) {
    return false;
  }
  const [delivered] = await tx
    .select({ one: sql`1` })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.sessionId, session.id),
        eq(pendingRequests.turnId, turn.id),
        isNotNull(pendingRequests.deliveredAt),
        gt(pendingRequests.answerSequence, checkpoint.answersThrough),
      ),
    )
    .limit(1);
  if (delivered !== undefined) return false;

  const fence: WorkerFence = {
    sessionId: session.id,
    attemptId: attempt.id,
    leaseEpoch: attempt.leaseEpoch,
    executionGeneration: attempt.executionGeneration,
    authRevision: attempt.authRevision,
  };
  const promotedRuntime = runtimeOfColumns(checkpoint);
  const advanced = await advanceCheckpointPointer(tx, {
    fence,
    session,
    checkpoint: {
      revision: checkpoint.revision,
      manifest_ref: checkpoint.manifestRef,
      manifest_sha256: checkpoint.manifestSha256,
      ...(checkpoint.manifestVersion === null
        ? {}
        : { manifest_version: checkpoint.manifestVersion }),
    },
    turnRowId: turn.id,
    now,
    versionsHeld: checkpoint.versionsHeld,
    ...(checkpoint.transcriptBytes === null
      ? {}
      : { transcriptBytes: checkpoint.transcriptBytes }),
    ...(promotedRuntime === null ? {} : { runtime: promotedRuntime }),
  });
  if (advanced.outcome !== "committed") return false;
  // No out/ list is kept for an approval checkpoint, so whether it changed is
  // unknown; the judge reads the pointer's own and counts nothing twice.
  await queueAchievementJudgment(tx, session.id);
  await tx
    .update(approvalCheckpoints)
    .set({ promotedAt: now })
    .where(eq(approvalCheckpoints.manifestRef, checkpoint.manifestRef));
  await tx
    .update(turns)
    .set({
      status: "interrupted",
      endedAt: now,
      terminalReason: TURN_INPUT_WAIT_PARKED_REASON,
      outcomeUnknown: false,
    })
    .where(eq(turns.id, turn.id));
  // Its thread's status is the Slack role's to set back.
  await wakeSlack(tx, "turn_ended");
  // The receipt a finalize of the same park would settle: a park waits for a
  // person and is no failure.
  await tx
    .update(receipts)
    .set({ status: "succeeded", error: null, updatedAt: now })
    .where(
      and(
        inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
        eq(receipts.status, "accepted"),
        sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
        sql`${receipts.targetRef}->>'turn_id' = ${String(turn.sequence)}`,
      ),
    );
  await tx
    .delete(queueMessages)
    .where(
      and(
        eq(queueMessages.sessionId, session.id),
        eq(queueMessages.turnId, turn.id),
      ),
    );
  const parked = await parkTurnRequests(tx, {
    sessionId: session.id,
    turnRowId: turn.id,
    now,
  });
  await recordInputWaitStage(tx, {
    sessionId: session.id,
    stage: "parked",
    requestIds: parked,
    turnRowId: turn.id,
    now,
  });
  await tx
    .update(sessions)
    .set({ status: "idle", lastTurnAt: now, updatedAt: now })
    .where(eq(sessions.id, session.id));
  if (session.status !== "idle") {
    await recordStatus(tx, {
      sessionId: session.id,
      phase: publicStatus(
        "idle",
        await awaitingInputAt(tx, session.id, await dbNow(tx)),
      ),
      turnRowId: turn.id,
      now,
    });
  }
  return true;
}

async function warnNearTranscriptLimit(
  tx: Database,
  input: {
    fence: WorkerFence;
    session: SessionRow;
    checkpoint: CheckpointRef;
    turnRowId: number | null;
    now: Date;
  },
  bytes: number,
): Promise<void> {
  const warn = transcriptWarnBytes();
  if (bytes < warn) return;
  // Any earlier checkpoint past the threshold, not just the pointer: a
  // fallback restore resumes a smaller one without the warning becoming news
  // again. Revisions start_fresh retired belong to the engine session it gave up.
  const retired = input.session.contextResetCheckpointRevision;
  const [warned] = await tx
    .select({ revision: checkpoints.revision })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, input.fence.sessionId),
        lt(checkpoints.revision, input.checkpoint.revision),
        retired === null ? undefined : gt(checkpoints.revision, retired),
        gte(checkpoints.transcriptBytes, warn),
      ),
    )
    .limit(1);
  if (warned) return;
  await recordEvent(tx, {
    sessionId: input.fence.sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: "transcript_near_limit",
      transcript_bytes: bytes,
      warn_bytes: warn,
      limit_bytes: TRANSCRIPT_LIMITS.totalBytes,
      checkpoint_revision: input.checkpoint.revision,
    },
    turnRowId: input.turnRowId,
    attemptId: input.fence.attemptId,
    now: input.now,
  });
}

function storedPendingReason(
  value: string | null,
): CheckpointBlockReason | null {
  return value === null ? null : checkpointBlockReasonSchema.parse(value);
}

/**
 * The pointer as the session row states it, read inside the caller's
 * transaction so it belongs to the same snapshot as the fence. A row that
 * points at a revision with no checkpoint row is corruption, not a state, and
 * is reported rather than read around as "no checkpoint".
 */
export async function readCheckpointPointer(
  tx: Database,
  session: Pick<
    SessionRow,
    "id" | "checkpointRevision" | "checkpointCommittedAt"
  >,
): Promise<CheckpointPointer | null> {
  if (session.checkpointRevision === null) return null;
  const [checkpoint] = await tx
    .select({
      manifestRef: checkpoints.manifestRef,
      manifestSha256: checkpoints.manifestSha256,
      manifestVersion: checkpoints.manifestVersion,
      versionsHeld: checkpoints.versionsHeld,
      parentRevision: checkpoints.parentRevision,
      committedAt: checkpoints.committedAt,
      turnSequence: turns.sequence,
    })
    .from(checkpoints)
    .leftJoin(turns, eq(turns.id, checkpoints.turnId))
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, session.checkpointRevision),
      ),
    )
    .limit(1);
  if (!checkpoint) {
    throw new Error(
      `Session ${session.id} points at checkpoint revision ${session.checkpointRevision}, which has no row`,
    );
  }
  return {
    committedAt: session.checkpointCommittedAt ?? checkpoint.committedAt,
    manifestRef: checkpoint.manifestRef,
    manifestSha256: checkpoint.manifestSha256,
    manifestVersion: checkpoint.manifestVersion,
    parentRevision: checkpoint.parentRevision,
    revision: session.checkpointRevision,
    versionsHeld: checkpoint.versionsHeld,
    turnId:
      checkpoint.turnSequence === null ? null : String(checkpoint.turnSequence),
  };
}

function sessionRepositoryOf(
  session: Pick<
    SessionRow,
    "id" | "repositoryMode" | "repositoryId" | "repoUrl" | "branch"
  >,
): { id: string | null; url: string; branch: string } | null {
  if (session.repositoryMode === "none") return null;
  // sessions_repository_mode_check rules this out.
  if (session.repoUrl === null || session.branch === null) {
    throw new Error(`Session ${session.id} has a repository but no URL`);
  }
  return {
    id: session.repositoryId,
    url: session.repoUrl,
    branch: session.branch,
  };
}

type RunnableFields = Pick<
  SessionRow,
  | "runtimeSpec"
  | "model"
  | "repositoryMode"
  | "repositoryId"
  | "repoUrl"
  | "branch"
>;

/** The connection the session's spec names; null without a spec. */
function specConnectionId(session: {
  runtimeSpec: Record<string, unknown> | null;
}): string | null {
  const id = (session.runtimeSpec?.connection as { id?: unknown } | undefined)
    ?.id;
  return typeof id === "string" ? id : null;
}

function specRuntime(session: {
  runtimeSpec: Record<string, unknown> | null;
}): { kind: string; version: string } | null {
  const runtime = session.runtimeSpec?.runtime as
    | { kind?: unknown; version?: unknown }
    | undefined;
  return typeof runtime?.kind === "string" &&
    typeof runtime.version === "string"
    ? { kind: runtime.kind, version: runtime.version }
    : null;
}

function describeSpecRuntime(session: {
  runtimeSpec: Record<string, unknown> | null;
}): string {
  const runtime = specRuntime(session);
  return runtime === null ? "(none)" : `${runtime.kind} ${runtime.version}`;
}

/** The session row as `placementRefusal` reads it. */
function placementOf(session: RunnableFields): SessionPlacement {
  return {
    connectionId: specConnectionId(session),
    model: session.model,
    runtime: specRuntime(session),
    repository:
      session.repositoryMode === "none"
        ? null
        : {
            id: session.repositoryId,
            url: session.repoUrl,
            branch: session.branch,
          },
  };
}

/**
 * Whether this host runs the session as it was created, with no model move
 * applied. `runnableCondition` is its SQL form.
 */
export function runsHere(
  session: RunnableFields,
  runnable: ClaimCatalog,
): boolean {
  return placementRefusal(placementOf(session), runnable) === null;
}

/**
 * Whether this host runs the session's runtime as its stored spec names it,
 * and, once a checkpoint named its engine, that engine.
 */
function runtimeRunsHere(
  session: SessionRow,
  runnable: ClaimCatalog,
  installed: readonly InstalledEngine[] | undefined,
): boolean {
  const runtime = specRuntime(session);
  if (runtime === null || !runtimeShipped(runnable, runtime)) return false;
  return (
    installed === undefined ||
    session.runtimeEngine === null ||
    installed.some((each) => each.engine === session.runtimeEngine)
  );
}

async function engineUninstalled(
  tx: Database,
  fenced: { session: SessionRow; attempt: AttemptRow },
  installed: readonly InstalledEngine[] | undefined,
): Promise<boolean> {
  if (installed === undefined) return false;
  // Read raw from the stored spec: a session of a removed runtime has no
  // engine on its row or launch until its first checkpoint.
  const runtime = specRuntime(fenced.session);
  if (
    runtime !== null &&
    !installed.some((each) => each.runtime === runtime.kind)
  ) {
    return true;
  }
  const known = (engine: string | null) =>
    engine === null || installed.some((each) => each.engine === engine);
  if (!known(fenced.session.runtimeEngine)) return true;
  const [launch] = await tx
    .select({ engine: workerLaunches.runtimeEngine })
    .from(workerLaunches)
    .where(eq(workerLaunches.claimedAttemptId, fenced.attempt.id))
    .limit(1);
  return launch !== undefined && !known(launch.engine);
}

function replayableBinding(
  session: SessionRow,
  attempt: AttemptRow,
  launch: Pick<
    typeof workerLaunches.$inferSelect,
    "executionId" | "generation"
  >,
): boolean {
  return (
    LAUNCHABLE_ADMISSION_STATES.includes(session.admissionState) &&
    // An operator's revocation must not see a token rotated in
    // after it, whatever state it left the session in.
    session.executionRevokedAt === null &&
    session.podId === launch.executionId &&
    session.executionId === launch.executionId &&
    session.executionGeneration === launch.generation &&
    attempt.executionId === launch.executionId &&
    session.leaseEpoch === attempt.leaseEpoch &&
    session.executionGeneration === attempt.executionGeneration &&
    session.authRevision === attempt.authRevision
  );
}

// A row of mode repository with no repository id predates the catalog and
// matches nothing: the SQL tuple holds a NULL. The same predicate as runsHere.
export function runnableCondition(runnable: ClaimCatalog): SQL {
  const pairs = runnable.connections.flatMap((connection) =>
    connection.models.map((model) => sql`(${connection.id}, ${model})`),
  );
  if (pairs.length === 0) return sql`false`;
  const onConnection = sql`(${sessions.runtimeSpec} -> 'connection' ->> 'id', ${sessions.model}) IN (${sql.join(pairs, sql`, `)})`;
  const versions = runnable.runtimeVersions;
  // `->>` reads a JSON number as text; runsHere takes strings only.
  const runtimeNamed = sql`jsonb_typeof(${sessions.runtimeSpec} -> 'runtime' -> 'kind') = 'string' AND jsonb_typeof(${sessions.runtimeSpec} -> 'runtime' -> 'version') = 'string'`;
  const kinds = runnable.runtimeKinds;
  const ofKind =
    kinds === undefined
      ? runtimeNamed
      : kinds.length === 0
        ? sql`false`
        : sql`${runtimeNamed} AND ${sessions.runtimeSpec} -> 'runtime' ->> 'kind' IN (${sql.join(
            kinds.map((kind) => sql`${kind}`),
            sql`, `,
          )})`;
  const onRuntime =
    versions === null
      ? ofKind
      : versions.length === 0
        ? sql`false`
        : sql`${ofKind} AND (${sessions.runtimeSpec} -> 'runtime' ->> 'kind', ${sessions.runtimeSpec} -> 'runtime' ->> 'version') IN (${sql.join(
            versions.map(({ kind, version }) => sql`(${kind}, ${version})`),
            sql`, `,
          )})`;
  const repositories = runnable.repositories.map(
    (repository) =>
      sql`(${repository.repositoryId}, ${repository.url}, ${repository.branch})`,
  );
  const onRepository =
    repositories.length === 0
      ? sql`${sessions.repositoryMode} = 'none'`
      : sql`(${sessions.repositoryMode} = 'none' OR (${sessions.repositoryMode} = 'repository' AND (${sessions.repositoryId}, ${sessions.repoUrl}, ${sessions.branch}) IN (${sql.join(repositories, sql`, `)})))`;
  return sql`(${onConnection} AND ${onRuntime} AND ${onRepository})`;
}

/**
 * The proxy refuses a spent session's calls, and the engine reports that as
 * whatever the refusal looked like to it: a 403 it calls an authentication
 * failure, or a connection error when the regrant cut the exchange. The
 * session's own spend is what says the budget ended the turn, so the reason
 * and the receipt follow it.
 */
function budgetEnded(
  terminal: FinalizeInput["terminal"],
  session: SessionRow,
  budget: SessionBudget,
): FinalizeInput["terminal"] {
  return budgetExceeded(session, budget)
    ? budgetEndedTerminal(terminal)
    : terminal;
}

/**
 * A launch reserved for one session whose pair the catalog has since dropped
 * would wait out the worker's claim timeout, exit unclaimed, and be rebuilt
 * until the scheduler's failure limit gave it up — holding a slot
 * the whole time for an answer that is already known here. When the pinned
 * session is otherwise claimable and only the pair stands in the way, the
 * launch is given up on now, in the claim's transaction and under its launch
 * row lock. Anything else — the session bound, paused, spent, or
 * the launch already asked to go — is left to the ordinary "nothing to claim".
 *
 * With several API replicas, the one that answers could fail a session
 * another would run. So only a host that has read the database's settings
 * generation gives up; any other answers "nothing to claim" and writes
 * nothing, leaving the existing failure count as the net. A blocked ceiling
 * is the exception: its row says the same to every replica.
 */
/**
 * A session with a pod keeps its model until its turn ends, and the proxy's
 * cut stays what it was. The config it ran is kept, so a checkpoint made on
 * it still restores. A locked row is left to its holder unless `wait`.
 * Returns how many moved.
 */
export async function moveSessionsToSuccessors(
  tx: Database,
  launch: { partition: string; sessionId: string | null },
  input: Pick<ClaimInput, "modelMoves" | "now" | "engines">,
  wait = false,
): Promise<number> {
  let moved = 0;
  // A session of a runtime no engine here runs (one an older replica made)
  // is left as it is: no pin of this build could follow its model.
  const runtimes = input.engines?.map((each) => each.runtime);
  if (runtimes?.length === 0) return 0;
  for (const move of input.modelMoves ?? []) {
    const rows = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .innerJoin(
        unassignedSessions,
        eq(unassignedSessions.sessionId, sessions.id),
      )
      .where(
        and(
          eq(unassignedSessions.partition, launch.partition),
          eq(sessions.partition, launch.partition),
          sql`${sessions.runtimeSpec} -> 'connection' ->> 'id' = ${move.connectionId}`,
          eq(sessions.model, move.from),
          ...(runtimes === undefined
            ? []
            : [
                sql`${sessions.runtimeSpec} -> 'runtime' ->> 'kind' IN (${sql.join(
                  runtimes.map((kind) => sql`${kind}`),
                  sql`, `,
                )})`,
              ]),
          isNull(sessions.podId),
          inArray(sessions.admissionState, LAUNCHABLE_ADMISSION_STATES),
          isNull(sessions.executionRevokedAt),
          isNull(sessions.sourceDeletedAt),
          isNull(sessions.takeoverRequiredAt),
          sql`NOT EXISTS (
            SELECT 1 FROM ${agentReleases} AS r
            JOIN ${agents} AS a ON a.id = r.agent_id
            WHERE r.id = ${sessions.agentReleaseId}
              AND a.auto_model_migration = false
          )`,
          ...(launch.sessionId === null
            ? []
            : [eq(sessions.id, launch.sessionId)]),
        ),
      )
      .orderBy(asc(sessions.id))
      .for(
        "update",
        wait ? { of: sessions } : { of: sessions, skipLocked: true },
      );
    for (const { id } of rows) {
      // A share lock on the agent row orders this move against the switch's
      // update: a switch committed after the filter above is seen here.
      const held = rowsOf<{ on: boolean }>(
        await tx.execute(sql`
        SELECT a.auto_model_migration AS "on"
        FROM ${sessions} AS s
        JOIN ${agentReleases} AS r ON r.id = s.agent_release_id
        JOIN ${agents} AS a ON a.id = r.agent_id
        WHERE s.id = ${id}
        FOR SHARE OF a`),
      );
      if (held.some((row) => row.on === false)) continue;
      // The spec pin follows the model in the same statement, so a replica
      // that reads the pin never sees the old model next to the new one. A
      // pin this build cannot build leaves the model where it is.
      const pin = await movedSessionPin(tx, id, move.to);
      if (pin === null) continue;
      moved += 1;
      await tx
        .update(sessions)
        .set({
          model: move.to,
          updatedAt: input.now,
          ...pin,
          legacyRuntimeConfigs: await earlierConfigs(tx, id),
        })
        .where(eq(sessions.id, id));
      await recordEvent(tx, {
        sessionId: id,
        type: "system",
        payload: {
          type: "system",
          subtype: "model_migrated",
          from: move.from,
          to: move.to,
        },
        turnRowId: null,
        now: await dbNow(tx),
      });
      await enqueueSessionModelMoveNotices(tx, {
        sessionId: id,
        from: move.from,
        to: move.to,
      });
    }
  }
  return moved;
}

/**
 * The session's configs before its model moves: the one it ran, then the
 * ones kept before, as a claim offers them for a restore (without the
 * credential, MCP servers and variables a claim sets itself).
 */
async function earlierConfigs(tx: Database, sessionId: string) {
  const [held] = await tx
    .select({
      specSource: sessions.specSource,
      platformPrompt: sessions.platformPrompt,
      repositoryMode: sessions.repositoryMode,
      legacy: sessions.legacyRuntimeConfigs,
      callerLimit: sessions.callerLimit,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  const source = specSourceSchema.safeParse(held?.specSource);
  if (held === undefined || !source.success) return held?.legacy ?? null;
  const config = runtimeConfigOfSpec(
    source.data,
    LEGACY_CONFIG_TOKEN,
    held.repositoryMode === "repository",
  );
  // The limit is pinned when the session is made, so every checkpoint it
  // wrote was digested over the list the limit left: keep that list, not the
  // spec's whole one.
  const limited = {
    ...config,
    tools: withoutDeniedTools(
      config.tools,
      builtinToolsDenyOf(held.callerLimit),
    ),
  };
  const ran =
    held.platformPrompt === null
      ? limited
      : { ...limited, platform_prompt: held.platformPrompt };
  // A digest scheme 1 checkpoint hashed the mode the spec recorded, which a
  // claim no longer runs; it is kept next to the one the session runs.
  const recorded = source.data.permission_mode;
  const kept =
    recorded === ran.permission_mode
      ? held.legacy
      : withEarlierConfig(held.legacy, { ...ran, permission_mode: recorded });
  return withEarlierConfig(kept, ran);
}

function versionUnknownHere(
  session: RunnableFields,
  runnable: ClaimCatalog,
): boolean {
  const runtime = specRuntime(session);
  return runtime !== null && !runtimeShipped(runnable, runtime);
}

async function giveUpOnCatalogMismatch(
  tx: Database,
  launch: typeof workerLaunches.$inferSelect,
  sessionId: string,
  input: Pick<
    ClaimInput,
    | "runnable"
    | "settingsGeneration"
    | "unsettledRepositoryIds"
    | "unsettledConnectionIds"
    | "budget"
  >,
  now: Date,
): Promise<"catalog_mismatch" | "context_gap" | null> {
  const { runnable } = input;
  const [session] = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1)
    .for("update");
  if (
    !session ||
    session.podId !== null ||
    session.partition !== launch.partition ||
    !LAUNCHABLE_ADMISSION_STATES.includes(session.admissionState) ||
    // Reserved for this launch and no later one.
    session.executionId !== launch.executionId ||
    budgetExceeded(session, input.budget) ||
    runsHere(session, runnable) ||
    // A runtime version this image does not ship is a newer replica's
    // session during a rolling upgrade, not a catalog mismatch: it is left
    // for a replica that runs it.
    versionUnknownHere(session, runnable) ||
    input.unsettledConnectionIds.has(specConnectionId(session) ?? "") ||
    (session.repositoryId !== null &&
      input.unsettledRepositoryIds.has(session.repositoryId))
  ) {
    return null;
  }
  // Held until the claim commits: a settings write waits for this give-up
  // rather than committing a row the claim judged without. Never waited
  // for: the give-up yields and the claim is asked again.
  const [settings] =
    input.settingsGeneration === null
      ? []
      : await tx
          .select({ generation: settingsGeneration.generation })
          .from(settingsGeneration)
          .limit(1)
          .for("share", { skipLocked: true });
  if (input.settingsGeneration !== null && settings === undefined) {
    return null;
  }
  const behind =
    settings === undefined ||
    (input.settingsGeneration ?? 0) < settings.generation;
  if (behind) return null;
  // Skipped when locked, as the candidate query does: another claim holding
  // it is binding the session and waits on the row lock taken above, so
  // waiting for it here would deadlock, and failing the session under it
  // would be wrong.
  const [signal] = await tx
    .select({ sessionId: unassignedSessions.sessionId })
    .from(unassignedSessions)
    .where(
      and(
        eq(unassignedSessions.sessionId, session.id),
        eq(unassignedSessions.partition, launch.partition),
      ),
    )
    .limit(1)
    .for("update", { skipLocked: true });
  if (!signal) return null;
  const ref = {
    executionId: launch.executionId,
    generation: launch.generation,
  };
  const [execution] = await tx
    .select({ desiredState: executions.desiredState })
    .from(executions)
    .where(
      and(
        eq(executions.id, ref.executionId),
        eq(executions.generation, ref.generation),
        eq(executions.sessionId, session.id),
      ),
    )
    .limit(1);
  if (execution?.desiredState !== "running") return null;
  // A context gap is the operator's call before the catalog's: it
  // holds the queued input for start_fresh, where a catalog give-up would
  // fail it and leave the gap to be found only at the next claim.
  const coverage = await contextCoverage(tx, session);
  if (contextGap(session, coverage)) {
    await raiseContextGap(tx, { session, coverage, detectedAt: "claim", now });
    await tx
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, launch.executionId));
    return "context_gap";
  }
  const refusal = placementRefusal(placementOf(session), runnable);
  const removed = refusal === "model_removed" ? session.model : null;
  // Names ids only: the stored URL may embed a credential.
  const connectionId = specConnectionId(session);
  const detail =
    removed !== null
      ? `model ${removed} was taken off the model list of connection ${connectionId}`
      : refusal === "connection_missing"
        ? `connection ${connectionId ?? "(none)"} is not in this host's catalog`
        : refusal === "repository_moved"
          ? `repository ${session.repositoryId ?? "(none)"} at the session's URL and branch is not in this host's catalog`
          : `runtime ${describeSpecRuntime(session)} of the session is not shipped by this host's worker images`;
  await countLaunchGiveUp(tx, launch.executionId, detail);
  // The stream and the DMs say which model left, as they do for an attempt
  // cut while running; the session's own lock is held.
  if (removed !== null) {
    await writeModelCut(tx, {
      sessionId: session.id,
      attemptId: null,
      model: removed,
      cause: "model_removed",
    });
  }
  await quarantineLaunch(tx, ref, session.id, catalogMismatchCause(detail));
  return "catalog_mismatch";
}

/**
 * Fails a session whose variable snapshot the claim refuses, in the claim's
 * transaction: one receipt that names the cause, the launch counted as given
 * up, the session failed and its execution asked to go.
 */
async function refuseSessionVariables(
  tx: Database,
  launch: { executionId: string; generation: number },
  session: { id: string; ownerId: string },
  reason: EnvRefusal,
): Promise<void> {
  const cause = variablesRefusedCause(reason);
  await recordEnvRefusal(tx, {
    ownerId: session.ownerId,
    actor: null,
    requestId: null,
    reason,
    target: { sessionId: session.id },
  });
  await countLaunchGiveUp(tx, launch.executionId, cause.detail);
  await quarantineLaunch(
    tx,
    { executionId: launch.executionId, generation: launch.generation },
    session.id,
    cause,
  );
}

/**
 * As `recordLaunchFailure` gives a launch up: counted, the credential
 * revoked, nothing left to rebuild.
 */
async function countLaunchGiveUp(
  tx: Database,
  executionId: string,
  detail: string,
): Promise<void> {
  await tx
    .update(workerLaunches)
    .set({
      launchFailureCount: sql`${workerLaunches.launchFailureCount} + 1`,
      launchAttempts: sql`${workerLaunches.launchAttempts} + 1`,
      lastLaunchError: detail,
      launchRetryAt: null,
      nonceHash: null,
      replacementReason: null,
    })
    .where(eq(workerLaunches.executionId, executionId));
}

async function drainRequested(
  tx: Database,
  attempt: Pick<AttemptRow, "executionId" | "executionGeneration">,
): Promise<boolean> {
  const [launch] = await tx
    .select({ drainRequestedAt: workerLaunches.drainRequestedAt })
    .from(workerLaunches)
    .where(
      and(
        eq(workerLaunches.executionId, attempt.executionId),
        eq(workerLaunches.generation, attempt.executionGeneration),
      ),
    )
    .limit(1);
  return launch?.drainRequestedAt != null;
}

function launchRuntimeOf(
  launch: typeof workerLaunches.$inferSelect,
): ImageRuntime | undefined {
  if (
    launch.runtimeEngine === null ||
    launch.runtimeSdkVersion === null ||
    launch.runtimeCliVersion === null ||
    launch.runtimeProfileScheme === null
  ) {
    return undefined;
  }
  return {
    engine: launch.runtimeEngine,
    sdkVersion: launch.runtimeSdkVersion,
    cliVersion: launch.runtimeCliVersion,
    profileDigestScheme: launch.runtimeProfileScheme,
  };
}

function withLaunchRuntime(
  binding: WorkerBinding,
  launch: typeof workerLaunches.$inferSelect,
): WorkerBinding {
  const launchRuntime = launchRuntimeOf(launch);
  return launchRuntime === undefined ? binding : { ...binding, launchRuntime };
}

/**
 * Records the refusal and gives the launch's slot back the way a kill does:
 * the bootstrap door shut and the execution asked to go. Its failure count
 * is left alone, and so is the session, which stays waiting for a launch.
 */
async function refuseWorkerImage(
  tx: Database,
  launch: typeof workerLaunches.$inferSelect,
  assumed: ImageRuntime,
  claimed: ImageRuntime,
): Promise<void> {
  const image = launch.image ?? "(unpinned)";
  await tx
    .insert(workerImageRefusals)
    .values({
      image,
      assumedEngine: assumed.engine,
      assumedSdkVersion: assumed.sdkVersion,
      assumedCliVersion: assumed.cliVersion,
      assumedProfileScheme: assumed.profileDigestScheme,
      claimed,
      executionId: launch.executionId,
    })
    .onConflictDoNothing();
  await tx
    .update(workerLaunches)
    .set({
      nonceHash: null,
      launchRetryAt: null,
      replacementReason: null,
      lastLaunchError: `worker image ${image} runs ${JSON.stringify(claimed)}, not the configured ${JSON.stringify(assumed)}`,
    })
    .where(eq(workerLaunches.executionId, launch.executionId));
  await tx
    .update(executions)
    .set({ desiredState: "terminated" })
    .where(
      and(
        eq(executions.id, launch.executionId),
        eq(executions.generation, launch.generation),
      ),
    );
}

// `at` is a database instant read after the worker sent its request, which
// is what lets the worker count the remainder from its own send time.
// The binding's `env`, or nothing: a session without variables binds as before.
function envOf(session: SessionRow): { env?: Record<string, string> } {
  const env = plainEnvOf(session.envStart);
  return env === undefined ? {} : { env };
}

// The first claim that leaves a retired catalog server out says so in the
// session's events; the notice row keeps a claim again from saying it twice.
// The claim holds the session row, as every events writer must.
async function noteRetiredCatalogMcp(
  tx: Database,
  input: {
    sessionId: string;
    attemptId: string;
    server: string | null;
    now: Date;
  },
): Promise<void> {
  if (input.server === null) return;
  const [noted] = await tx
    .insert(retiredCatalogMcpNotices)
    .values({ sessionId: input.sessionId, server: input.server })
    .onConflictDoNothing()
    .returning({ sessionId: retiredCatalogMcpNotices.sessionId });
  if (noted === undefined) return;
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "system",
    payload: catalogMcpSkippedEventDataSchema.parse({
      type: "system",
      subtype: "catalog_mcp_skipped",
      server: input.server,
    }),
    turnRowId: null,
    attemptId: input.attemptId,
    now: input.now,
  });
}

async function bindingOf(
  tx: Database,
  session: SessionRow,
  attempt: AttemptRow,
  at: Date,
  restore?: CheckpointRef | null,
): Promise<WorkerBinding> {
  return {
    sessionId: session.id,
    attemptId: attempt.id,
    leaseEpoch: attempt.leaseEpoch,
    executionGeneration: attempt.executionGeneration,
    authRevision: attempt.authRevision,
    leaseExpiresAt: attempt.leaseExpiresAt,
    leaseRemainingMs: leaseRemainingMs(attempt.leaseExpiresAt, at),
    ...sessionSpecOf(session),
    unmetered: session.unmetered,
    ownerScope: session.ownerId,
    repository: sessionRepositoryOf(session),
    ...(await withRestoreConfigs(
      session,
      restore === undefined ? await restoreRef(tx, session) : restore,
    )),
    costUsd: session.costUsd,
    providerTokens: session.providerTokens,
    workspaceMcp: await sessionWorkspaceMcpOf(tx, session),
    githubMcp: await sessionGitHubMcpOf(tx, session),
    ...(await releaseRunOf(tx, session)),
    skipWebFetchPreflight: await webFetchPreflightSkipped(tx, session),
    platformPrompt: session.platformPrompt,
    ...envOf(session),
    ...(await claimedExtensionsOfSession(tx, session)),
    grants: await unspentGrants(tx, session.id, attempt.id),
  };
}

/**
 * The plugin names the engine is given apart from the stored ones, worked out
 * again from the versions the session pinned: their rows are never updated,
 * so every claim gives the names its create receipt recorded.
 */
async function extensionPluginNamesOf(
  tx: Database,
  session: Pick<SessionRow, "extensions">,
): Promise<Map<string, string>> {
  const pinned = pinnedExtensionsOf(session);
  if (pinned.length < 2) return new Map();
  const byId = await pinnedPluginSourcesOf(
    tx,
    pinned.map((pin) => pin.bundle_id),
  );
  return pluginNamesApart(
    pinned.map((pin) => {
      const row = byId.get(pin.bundle_id);
      // Versions are never deleted: a missing one is a broken row, and a
      // name worked out without it could differ from the receipt's.
      if (row === undefined) {
        throw new Error(
          `session pins extension bundle ${pin.bundle_id}, which has no row`,
        );
      }
      return { name: pin.name, ...row };
    }),
  );
}

async function claimedExtensionsOfSession(
  tx: Database,
  session: Pick<SessionRow, "extensions">,
): Promise<Pick<WorkerBinding, "extensions">> {
  const pinned = pinnedExtensionsOf(session);
  if (pinned.length === 0) return {};
  const apart = await extensionPluginNamesOf(tx, session);
  return {
    extensions: pinned.map((pin) => {
      const pluginName = apart.get(pin.name);
      return pluginName === undefined ? pin : { ...pin, pluginName };
    }),
  };
}

function pinsQualifiedName(session: Pick<SessionRow, "extensions">): boolean {
  return pinnedExtensionsOf(session).some((pin) => pin.name.includes(":"));
}

// A row from before extensions holds null; one created with none holds `[]`.
function pinnedExtensionsOf(
  session: Pick<SessionRow, "extensions">,
): SessionExtension[] {
  return (session.extensions as SessionExtension[] | null) ?? [];
}

/**
 * The session's spec, verified against its digests: what a claim runs. A
 * live session always holds one (`sessions_pin_required`), and the claim
 * binds only a session whose spec names a connection and model it runs, so
 * one that does not verify here is a broken row, never a guess.
 */
function sessionSpecOf(
  session: Pick<
    SessionRow,
    | "id"
    | "model"
    | "specSource"
    | "runtimeSpec"
    | "specSourceDigest"
    | "specDigest"
  >,
): Pick<WorkerBinding, "spec" | "specDigest" | "model"> {
  const verdict = verifyReleaseSpec({
    spec_source: session.specSource,
    runtime_spec: session.runtimeSpec,
    spec_source_digest: session.specSourceDigest,
    spec_digest: session.specDigest,
  });
  if (!verdict.ok) {
    throw new Error(`session ${session.id} has no spec that verifies`);
  }
  return {
    spec: verdict.record.spec_source,
    specDigest: verdict.record.spec_digest,
    model: verdict.record.spec_source.model,
  };
}

async function releaseRunOf(
  tx: Database,
  session: SessionRow,
): Promise<Pick<WorkerBinding, "releaseLanguage" | "callerToolsDeny">> {
  const callerToolsDeny = builtinToolsDenyOf(session.callerLimit);
  if (session.agentReleaseId === null) {
    return { callerToolsDeny, releaseLanguage: null };
  }
  const [release] = await tx
    .select({ snapshot: agentReleases.runtimeConfigSnapshot })
    .from(agentReleases)
    .where(eq(agentReleases.id, session.agentReleaseId))
    .limit(1);
  return {
    callerToolsDeny,
    releaseLanguage: responseLanguageOf(release?.snapshot),
  };
}

// Anything but a stored `false` keeps the check on, as before the setting.
async function webFetchPreflightSkipped(
  tx: Database,
  session: SessionRow,
): Promise<boolean> {
  if (session.workspaceId === null) return false;
  const [row] = await tx
    .select({
      skipped: sql<boolean>`coalesce(${workspaces.settings} -> 'web_fetch_preflight' = 'false'::jsonb, false)`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, session.workspaceId))
    .limit(1);
  return row?.skipped === true;
}

// `follow-user`, a value this image does not know and a release made before
// the field all ask for nothing, so no session is refused over a language.
export function responseLanguageOf(
  snapshot: unknown,
): (typeof RESPONSE_LANGUAGE_VALUES)[number] | null {
  const language = (snapshot as { language?: unknown } | undefined)?.language;
  return RESPONSE_LANGUAGE_VALUES.find((value) => value === language) ?? null;
}

// Only for a turn not yet finished: a grant outlives nothing past the turn
// it was left for. Each is marked as handed to the claiming attempt, which
// is how nextInput knows an attempt claimed before a grant existed.
async function unspentGrants(
  tx: Database,
  sessionId: string,
  attemptId: string,
): Promise<PermissionGrant[]> {
  const rows = await tx
    .select({
      requestId: permissionGrants.requestId,
      sequence: turns.sequence,
      tool: pendingRequests.tool,
      payload: pendingRequests.payload,
      answer: pendingRequests.answer,
      inputHash: pendingRequests.inputHash,
    })
    .from(permissionGrants)
    .innerJoin(turns, eq(turns.id, permissionGrants.turnId))
    .innerJoin(
      pendingRequests,
      eq(pendingRequests.requestId, permissionGrants.requestId),
    )
    .where(
      and(
        eq(permissionGrants.sessionId, sessionId),
        isNull(permissionGrants.consumedAt),
        isNull(pendingRequests.settledAt),
        inArray(turns.status, UNFINISHED_TURN_STATUSES),
      ),
    )
    .orderBy(asc(permissionGrants.requestId));
  if (rows.length > 0) {
    await tx
      .update(permissionGrants)
      .set({ attemptId })
      .where(
        inArray(
          permissionGrants.requestId,
          rows.map((row) => row.requestId),
        ),
      );
  }
  // An allow for a call auto mode refused is the refusing run's to spend,
  // never a resumed turn's.
  return rows.flatMap((row) => {
    const payload = row.payload as {
      tool?: string;
      classifier?: unknown;
      policy_digest?: unknown;
    };
    if (payload.classifier !== undefined) return [];
    const offer = rememberedOffer(row.payload, row.answer);
    const digest = sha256HexSchema.safeParse(payload.policy_digest).data;
    return [
      {
        request_id: row.requestId,
        turn_id: String(row.sequence),
        tool: payload.tool ?? row.tool ?? "",
        input_hash: row.inputHash,
        ...(offer === undefined ? {} : { remember_offer: offer }),
        ...(digest === undefined ? {} : { policy_digest: digest }),
      },
    ];
  });
}

// The rules a person agreed to keep for the session: the offer the row was
// registered with, only when the stored answer asked to remember it.
function rememberedOffer(
  payload: unknown,
  answer: unknown,
): PendingRememberRule[] | undefined {
  if ((answer as { remember?: unknown } | null)?.remember !== "session") {
    return undefined;
  }
  const offer = rememberRuleSchema
    .array()
    .min(1)
    .safeParse((payload as { remember_offer?: unknown }).remember_offer);
  return offer.success ? offer.data : undefined;
}

async function grantMissedBy(
  tx: Database,
  turnRowId: number,
  attemptId: string,
): Promise<boolean> {
  // Only a grant a claim would carry: one whose request a cancel settled
  // goes to no worker, and waiting for it would hold the queue for good.
  const [missed] = await tx
    .select({ requestId: permissionGrants.requestId })
    .from(permissionGrants)
    .innerJoin(
      pendingRequests,
      eq(pendingRequests.requestId, permissionGrants.requestId),
    )
    .where(
      and(
        eq(permissionGrants.turnId, turnRowId),
        isNull(permissionGrants.consumedAt),
        isNull(pendingRequests.settledAt),
        sql`${permissionGrants.attemptId} IS DISTINCT FROM ${attemptId}`,
      ),
    )
    .limit(1);
  return missed !== undefined;
}

// The configs the session ran before its model moved, for a restore that
// lands on a checkpoint made on one of them. Nothing without a restore.
function withRestoreConfigs(
  session: Pick<SessionRow, "legacyRuntimeConfigs">,
  restore: CheckpointRef | null,
): Pick<WorkerBinding, "restore" | "legacyRuntimeConfigs"> {
  return restore === null
    ? { restore }
    : { restore, legacyRuntimeConfigs: session.legacyRuntimeConfigs ?? null };
}

async function issueCredentials(
  tx: Database,
  input: Pick<ClaimInput, "credentialHash" | "credentialTtlMs" | "egress">,
  attemptId: string,
  session: Pick<
    SessionRow,
    | "id"
    | "model"
    | "specSource"
    | "runtimeSpec"
    | "specSourceDigest"
    | "specDigest"
    | "repositoryMode"
    | "repositoryId"
    | "agentReleaseId"
    | "githubPolicySource"
    | "workspaceId"
    | "workspaceMcpStart"
  >,
) {
  const expiresAt = fromDbNow(input.credentialTtlMs);
  const { spec, specDigest, model } = sessionSpecOf(session);
  const bindings = input.egress.bindingsOf({
    id: session.id,
    connectionId: spec.connection.id,
    specDigest,
    model,
    repositoryMode: session.repositoryMode,
    repositoryId: session.repositoryId,
    githubPolicySource: session.githubPolicySource,
    workspaceMcp: await sessionWorkspaceMcpOf(tx, session),
    githubMcp: await sessionGitHubMcpOf(tx, session),
  });
  await tx.insert(workerCredentials).values([
    {
      tokenHash: input.credentialHash,
      attemptId,
      purpose: "gateway",
      expiresAt,
    },
    {
      tokenHash: input.egress.providerHash,
      attemptId,
      purpose: "provider",
      binding: bindings.provider,
      expiresAt,
    },
    ...(bindings.repository === null
      ? []
      : [
          {
            tokenHash: input.egress.repositoryHash,
            attemptId,
            purpose: "repository" as const,
            binding: bindings.repository,
            expiresAt,
          },
        ]),
    {
      tokenHash: input.egress.objectStoreHash,
      attemptId,
      purpose: "object_store",
      binding: bindings.object_store,
      expiresAt,
    },
    ...(bindings.mcp === undefined || input.egress.mcpHash === undefined
      ? []
      : [
          {
            tokenHash: input.egress.mcpHash,
            attemptId,
            purpose: "mcp",
            binding: bindings.mcp,
            expiresAt,
          },
        ]),
    ...(bindings.packages === undefined ||
    input.egress.packagesHash === undefined
      ? []
      : [
          {
            tokenHash: input.egress.packagesHash,
            attemptId,
            purpose: "packages",
            binding: bindings.packages,
            expiresAt,
          },
        ]),
    ...(input.egress.reportHash === undefined
      ? []
      : [
          {
            tokenHash: input.egress.reportHash,
            attemptId,
            purpose: "egress_report",
            // Names the session only: the token reaches no route.
            binding: session.id,
            expiresAt,
          },
        ]),
  ]);
}

async function revokeCredentials(tx: Database, attemptId: string, now: Date) {
  await deleteAttemptEgressDenials(tx, attemptId);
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

// The attempt's own numbers as the fence: what has to hold is that the
// session still names this attempt and its lease has not run out, not merely
// that the token is unexpired. A token outlives a lost lease until the
// reconciler gets to it; the proxy must not.
function attemptFence(attempt: AttemptRow): WorkerFence {
  return {
    sessionId: attempt.sessionId,
    attemptId: attempt.id,
    leaseEpoch: attempt.leaseEpoch,
    executionGeneration: attempt.executionGeneration,
    authRevision: attempt.authRevision,
  };
}

function egressGrant(
  binding: string,
  session: SessionRow,
  attempt: AttemptRow,
): EgressAuthorization {
  return {
    outcome: "ok",
    sessionId: session.id,
    attemptId: attempt.id,
    binding,
    // The session's connection, and the model the attempt claimed: a move on
    // the session since reaches the next attempt, not the turn this one is
    // running.
    connectionId: specConnectionId(session),
    model: attempt.model ?? session.model,
    repository: sessionRepositoryOf(session),
    githubPolicySource: session.githubPolicySource,
    costUsd: session.costUsd,
    providerTokens: session.providerTokens,
  };
}

// Fenced in, but the turn the attempt was handed last was stopped: the one
// answer both egress checks give for it.
function turnStoppedRefusal(
  purpose: EgressPurpose,
  turn: LastHandedTurn,
  owner: { session: SessionRow; attempt: AttemptRow },
): EgressAuthorization | null {
  if (!egressTurnStopped(purpose, turn)) return null;
  return {
    outcome: "turn_stopped",
    sessionId: owner.session.id,
    attemptId: owner.attempt.id,
  };
}

// The egress check under the session row lock, for the call that moves an
// attempt out of `allocated`.
function authorizeEgressLocked(
  db: Database,
  input: { tokenHash: Uint8Array; purpose: EgressPurpose },
): Promise<EgressAuthorization> {
  return db.transaction(async (tx) => {
    const [token] = await tx
      .select({ binding: workerCredentials.binding, attempt: attempts })
      .from(workerCredentials)
      .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
      .where(
        and(
          eq(workerCredentials.tokenHash, input.tokenHash),
          eq(workerCredentials.purpose, input.purpose),
          isNull(workerCredentials.revokedAt),
          gt(workerCredentials.expiresAt, DB_NOW),
        ),
      )
      .limit(1);
    if (!token || token.binding === null) return { outcome: "invalid_token" };
    const fenced = await acquireFence(tx, attemptFence(token.attempt));
    if (fenced.outcome !== "ok") return fenced;
    const [handed] = await tx
      .select({
        lastTurn: lastHandedTurn(fenced.session.id, fenced.attempt.id),
      })
      .from(sessions)
      .where(eq(sessions.id, fenced.session.id));
    return (
      turnStoppedRefusal(input.purpose, handed?.lastTurn ?? null, fenced) ??
      egressGrant(token.binding, fenced.session, fenced.attempt)
    );
  });
}

/** The surface's part a worker's side of a session reads sources through. */
export type WorkerSources = InputSources &
  ContinuationSources &
  Pick<SessionPlaceParticipation, "place">;

/**
 * The worker's side of a session, with the surface's part in sources: what
 * a delivered turn's input reads of where it came from, and what a parked
 * turn carried on is stored with. Refused without it.
 */
export function createPostgresWorkerUnitOfWork(
  db: Database,
  sources: WorkerSources,
  options: { logger?: StructuredLogger } = {},
): WorkerUnitOfWork {
  refuseWithoutSources(sources, [
    "lockedDeletedSource",
    "inputReadable",
    "continuedSources",
  ]);
  // Without it a turn's memory access could not be judged on its place.
  if (typeof sources.place !== "function") {
    throw new Error("the session runtime needs its surface's part in sources");
  }
  return {
    claimAtomic(input: ClaimInput): Promise<ClaimResult> {
      return db.transaction(async (tx) => {
        const [launch] = await tx
          .select()
          .from(workerLaunches)
          .where(eq(workerLaunches.nonceHash, input.nonceHash))
          .limit(1)
          .for("update");
        // The lease and the token start on the database clock once this row
        // is locked, so a claim that waited out its own TTL on the lock does
        // not answer "claimed" with a binding that is already dead. Audit
        // stamps keep the caller's clock: they record the request, not the
        // ownership window.
        const leaseExpiresAt = fromDbNow(input.leaseTtlMs);
        const credentialTtlMs = input.credentialTtlMs;
        // The nonce deadline was written on the database clock, so it is
        // judged there too, once the row lock is held: a claim that waited
        // out the nonce window on the lock is refused, whatever this
        // replica's clock says.
        const at = await dbNow(tx);
        if (
          !launch ||
          launch.executionId !== input.executionId ||
          launch.generation !== input.executionGeneration ||
          // The backend already observed this execution end and took its slot
          // back, so a straggler must not claim a session with its nonce.
          launch.slotReleasedAt !== null ||
          // A reservation that never had a container created for it holds no
          // credential at all; the lookup above cannot match one, and this
          // says so rather than reading a null expiry.
          launch.nonceExpiresAt === null ||
          // Applies to the replay path too: after the nonce lifetime the
          // bootstrap door is shut, and re-entering it would revoke the
          // session token of the worker that is still running.
          launch.nonceExpiresAt.getTime() <= at.getTime()
        ) {
          return { outcome: "invalid_credential" };
        }
        // The attempt this launch already claimed, locked to the end of the
        // transaction so the worker's first accepted call and this replay
        // cannot both go through. It is the row the launch names, never the
        // session's current one. Session first, then attempt, the order
        // acquireFence locks them in: the other way round the two deadlock.
        const [bound] =
          launch.claimedAttemptId === null
            ? []
            : await tx
                .select({ session: sessions, attempt: attempts })
                .from(sessions)
                .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
                .where(eq(attempts.id, launch.claimedAttemptId))
                .limit(1)
                .for("update");
        // "allocated" is what the claim itself wrote: any later state
        // means the worker already used its token, so this is not a lost
        // response but a second holder trying to rotate it away. Judged
        // before the image check below, which writes: whoever reads the
        // nonce out of the container's environ after the engine started
        // must not be able to end the execution and have its image refused.
        if (
          launch.claimedAttemptId !== null &&
          (!bound || bound.attempt.state !== "allocated")
        ) {
          return { outcome: "invalid_credential" };
        }
        // Before anything is bound, so the session is left as it was: a
        // worker that is not what its launch assumed proves the image's
        // configured runtime wrong, not the session.
        const assumed = launchRuntimeOf(launch);
        if (
          assumed !== undefined &&
          input.imageRuntime !== undefined &&
          !sameCombination(assumed, input.imageRuntime)
        ) {
          await refuseWorkerImage(tx, launch, assumed, input.imageRuntime);
          return { outcome: "image_mismatch", assumed };
        }
        // A worker runs one engine: only sessions of its kinds bind here.
        const runnable = runnableOfEngine(
          input.runnable,
          input.imageRuntime?.engine ?? launch.runtimeEngine,
          input.engines,
        );

        // A retry of a claim whose response was lost gets the same binding
        // and a fresh session token; it never selects a second session.
        // Earlier tokens for the attempt are revoked so that, if the nonce
        // leaked to a second worker, only the latest claimant can write.
        if (bound) {
          // Terminate, close, a pause with nothing to drain and the lease
          // sweep fence this attempt by moving the session on, but leave it
          // `allocated` until the execution is seen gone. A replay
          // is therefore judged as a new claim and the fence would judge it:
          // still the session's binding, on its epoch, and claimable
          // . Refused before anything is written, so the tokens and
          // lease stay as the exit observation expects to find them.
          if (!replayableBinding(bound.session, bound.attempt, launch)) {
            return { outcome: "invalid_credential" };
          }
          // Before anything below writes: a binding an older replica gave a
          // session no engine here runs is handed back by no replica of this
          // build, and refusing its variables would fail it for nothing.
          if (!runtimeRunsHere(bound.session, runnable, input.engines)) {
            return { outcome: "connection_unavailable" };
          }
          // The retry is judged like a new claim: a replica whose reserved
          // names grew since the first answer was lost must not hand the same
          // binding back.
          const replayRefusal = envStartRefusal(
            bound.session.envStart,
            await dbNow(tx),
          );
          if (replayRefusal !== null) {
            // The first answer may have reached a worker: its token, fence
            // and epoch die with the refusal, like a release. pod/execution
            // stay until the backend confirms the execution gone.
            await tx
              .update(attempts)
              .set({
                state: "exited",
                endedAt: input.now,
                endReason: "variables_refused",
              })
              .where(eq(attempts.id, bound.attempt.id));
            await revokeCredentials(tx, bound.attempt.id, input.now);
            await tx
              .update(sessions)
              .set({
                leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
                authRevision: sql`${sessions.authRevision} + 1`,
                updatedAt: input.now,
              })
              .where(eq(sessions.id, bound.session.id));
            await refuseSessionVariables(
              tx,
              launch,
              bound.session,
              replayRefusal,
            );
            return { outcome: "variables_refused" };
          }
          // Before anything rotates: a worker that cannot carry the variables
          // changes nothing and is told so.
          if (
            input.userEnv !== true &&
            plainEnvOf(bound.session.envStart) !== undefined
          ) {
            return { outcome: "user_env_unsupported" };
          }
          const workspaceServers = (
            await sessionWorkspaceMcpOf(tx, bound.session)
          ).length;
          if (input.workspaceMcp !== true && workspaceServers > 0) {
            return { outcome: "workspace_mcp_unsupported" };
          }
          if (
            input.workspaceMcpWide !== true &&
            workspaceServers > AGENT_WORKSPACE_MCP_SERVERS_MAX
          ) {
            return { outcome: "workspace_mcp_wide_unsupported" };
          }
          if (
            input.qualifiedExtensionNames !== true &&
            pinsQualifiedName(bound.session)
          ) {
            return { outcome: "qualified_extension_names_unsupported" };
          }
          if (
            input.renamedExtensionPlugins !== true &&
            (await extensionPluginNamesOf(tx, bound.session)).size > 0
          ) {
            return { outcome: "renamed_extension_plugins_unsupported" };
          }
          // A retry can land on a replica whose catalog lost this
          // connection. Rotating the token first would revoke the old one,
          // bump the revision and then fail on the way out, leaving a
          // binding nobody holds a token for and a retry that mutates again.
          if (!runsHere(bound.session, runnable)) {
            return { outcome: "connection_unavailable" };
          }
          await revokeCredentials(tx, bound.attempt.id, input.now);
          await issueCredentials(
            tx,
            { ...input, credentialTtlMs },
            bound.attempt.id,
            bound.session,
          );
          // Revoking the old token does not stop a request that authenticated
          // before it: the auth revision moves so anything already in flight
          // fails its fence, and only the new holder can write.
          const [session] = await tx
            .update(sessions)
            .set({
              authRevision: sql`${sessions.authRevision} + 1`,
              updatedAt: input.now,
            })
            .where(eq(sessions.id, bound.session.id))
            .returning();
          if (!session) return { outcome: "invalid_credential" };
          const [attempt] = await tx
            .update(attempts)
            // The attempt has not started, so the replay gets a whole lease:
            // handing back the expired one would answer "claimed" and then
            // refuse every call the worker makes with it.
            // It has run nothing yet either, so it takes the model the
            // session names now, as the tokens just issued do.
            .set({
              authRevision: session.authRevision,
              leaseExpiresAt,
              model: session.model,
            })
            .where(eq(attempts.id, bound.attempt.id))
            .returning();
          if (!attempt) return { outcome: "invalid_credential" };
          return {
            outcome: "replayed",
            binding: withLaunchRuntime(
              await bindingOf(tx, session, attempt, at, undefined),
              launch,
            ),
          };
        }
        await moveSessionsToSuccessors(tx, launch, input);
        // Server-side selection: the worker never names a session. It is
        // either the one the launch reserved or the partition's head; SKIP
        // LOCKED lets concurrent claims in one partition pick different heads
        // instead of serialising on the oldest signal.
        const selectCandidate = async () => {
          const [found] = await tx
            .select({ sessionId: unassignedSessions.sessionId })
            .from(unassignedSessions)
            .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
            .where(
              and(
                eq(unassignedSessions.partition, launch.partition),
                // The signal carries a copy; the session's own partition is
                // the one that says which pool may run it.
                eq(sessions.partition, launch.partition),
                isNull(sessions.podId),
                inArray(sessions.admissionState, LAUNCHABLE_ADMISSION_STATES),
                isNull(sessions.executionRevokedAt),
                isNull(sessions.sourceDeletedAt),
                isNull(sessions.takeoverRequiredAt),
                runnableCondition(runnable),
                withinBudget(input.budget),
                restoreRetryDue(),
                ...(launch.sessionId === null
                  ? []
                  : [eq(sessions.id, launch.sessionId)]),
              ),
            )
            .orderBy(asc(unassignedSessions.signaledAt), asc(sessions.id))
            .limit(1)
            .for("update", { of: unassignedSessions, skipLocked: true });
          return found;
        };
        let candidate = await selectCandidate();
        // The move above skips a row another transaction holds (an input
        // being appended), and the candidate query then finds the dropped
        // model unrunnable. The reserved session is waited for once, so a
        // session that has a successor is not given up on for a lock.
        if (
          !candidate &&
          launch.sessionId !== null &&
          (await moveSessionsToSuccessors(tx, launch, input, true)) > 0
        ) {
          candidate = await selectCandidate();
        }
        if (!candidate) {
          const givenUp =
            launch.sessionId === null
              ? null
              : await giveUpOnCatalogMismatch(
                  tx,
                  launch,
                  launch.sessionId,
                  { ...input, runnable },
                  input.now,
                );
          return { outcome: givenUp ?? "no_session" };
        }

        // The candidate query locked only the signal; the context verdict
        // below must be read under the session's own lock, or a checkpoint
        // committing alongside could make it stale before it is acted on.
        const [locked] = await tx
          .select()
          .from(sessions)
          .where(eq(sessions.id, candidate.sessionId))
          .limit(1)
          .for("update");
        // A terminate can commit between the candidate read and this lock,
        // and so can an exit that starts a restore backoff.
        if (
          !locked ||
          !runsHere(locked, runnable) ||
          locked.podId !== null ||
          !LAUNCHABLE_ADMISSION_STATES.includes(locked.admissionState) ||
          locked.executionRevokedAt !== null ||
          locked.sourceDeletedAt !== null ||
          locked.takeoverRequiredAt !== null ||
          (locked.restoreRetryAt !== null &&
            locked.restoreRetryAt > (await dbNow(tx)))
        ) {
          return { outcome: "no_session" };
        }
        // A worker bound now would start an engine session without turns it
        // has no checkpoint for, and the user would never be told.
        // The session goes to an operator instead, and the launch is asked to
        // go so the scheduler reclaims it rather than rebuilding it.
        const coverage = await contextCoverage(tx, locked);
        if (contextGap(locked, coverage)) {
          await raiseContextGap(tx, {
            session: locked,
            coverage,
            detectedAt: "claim",
            now: input.now,
          });
          await tx
            .update(executions)
            .set({ desiredState: "terminated" })
            .where(eq(executions.id, launch.executionId));
          return { outcome: "context_gap" };
        }

        // The snapshot the session took at accept is judged again under the
        // names the platform reserves now. A refusal fails the session here, in
        // this transaction, as a catalog give-up does; the next input signals it
        // again and meets the same refusal until the variables are fixed.
        const envRefusal = envStartRefusal(locked.envStart, await dbNow(tx));
        if (envRefusal !== null) {
          await refuseSessionVariables(tx, launch, locked, envRefusal);
          return { outcome: "variables_refused" };
        }
        // A worker that did not announce `user_env` cannot carry them. Nothing
        // is bound or written, so another worker claims the session later; it
        // never runs without the values it was accepted with.
        if (
          input.userEnv !== true &&
          plainEnvOf(locked.envStart) !== undefined
        ) {
          return { outcome: "user_env_unsupported" };
        }
        // Same for the workspace servers it started with, and for more of
        // them than an older worker's claim schema takes.
        const workspaceServers = (await sessionWorkspaceMcpOf(tx, locked))
          .length;
        if (input.workspaceMcp !== true && workspaceServers > 0) {
          return { outcome: "workspace_mcp_unsupported" };
        }
        if (
          input.workspaceMcpWide !== true &&
          workspaceServers > AGENT_WORKSPACE_MCP_SERVERS_MAX
        ) {
          return { outcome: "workspace_mcp_wide_unsupported" };
        }
        // And for a repository skill's `<source>:<name>`, which an older
        // worker's claim schema refuses.
        if (
          input.qualifiedExtensionNames !== true &&
          pinsQualifiedName(locked)
        ) {
          return { outcome: "qualified_extension_names_unsupported" };
        }
        // And for two pinned sources whose plugin names the engine would
        // show alike, which an older worker hands over unrenamed.
        if (
          input.renamedExtensionPlugins !== true &&
          (await extensionPluginNamesOf(tx, locked)).size > 0
        ) {
          return { outcome: "renamed_extension_plugins_unsupported" };
        }

        // Read once: the binding hands the worker exactly the restore the
        // session holds this attempt to reporting ready from.
        const restore = await restoreRef(tx, locked);
        // Every claim is on trial until its worker is ready for input
        // one with nothing to restore can still fail preparing
        // the workspace, over and over.
        const [session] = await tx
          .update(sessions)
          .set({
            leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
            executionGeneration: launch.generation,
            executionId: launch.executionId,
            podId: launch.executionId,
            restoreAttemptId: input.attemptId,
            updatedAt: input.now,
          })
          .where(
            and(
              eq(sessions.id, candidate.sessionId),
              isNull(sessions.podId),
              // The candidate query saw it launchable, but a terminate can
              // commit between that read and this row lock; the write is the
              // check.
              inArray(sessions.admissionState, LAUNCHABLE_ADMISSION_STATES),
            ),
          )
          .returning();
        if (!session) return { outcome: "no_session" };

        const [attempt] = await tx
          .insert(attempts)
          .values({
            id: input.attemptId,
            sessionId: session.id,
            executionId: launch.executionId,
            leaseEpoch: session.leaseEpoch,
            executionGeneration: session.executionGeneration,
            authRevision: session.authRevision,
            state: "allocated",
            leaseExpiresAt,
            startedAt: input.now,
            model: session.model,
          })
          .returning();
        if (!attempt) throw new Error("Failed to insert attempt");
        await tx
          .insert(executions)
          .values({
            id: launch.executionId,
            sessionId: session.id,
            backend: launch.backend,
            generation: launch.generation,
            desiredState: "running",
            observedState: "running",
            observedAt: input.now,
          })
          .onConflictDoUpdate({
            target: executions.id,
            set: {
              sessionId: session.id,
              observedState: "running",
              observedAt: input.now,
            },
          });
        await issueCredentials(tx, input, attempt.id, session);
        await tx
          .update(workerLaunches)
          .set({ claimedAttemptId: attempt.id })
          .where(eq(workerLaunches.executionId, launch.executionId));
        await tx
          .delete(unassignedSessions)
          .where(eq(unassignedSessions.sessionId, session.id));
        const binding = await bindingOf(tx, session, attempt, at, restore);
        await noteRetiredCatalogMcp(tx, {
          sessionId: session.id,
          attemptId: attempt.id,
          server: await retiredCatalogServerOfSession(tx, session),
          now: input.now,
        });
        return {
          outcome: "claimed",
          binding: withLaunchRuntime(binding, launch),
        };
      });
    },

    async resolveCredential(
      tokenHash: Uint8Array,
    ): Promise<ResolvedCredential> {
      const [session] = await db
        .select({
          attemptId: attempts.id,
          sessionId: attempts.sessionId,
          leaseEpoch: attempts.leaseEpoch,
          executionGeneration: attempts.executionGeneration,
          authRevision: attempts.authRevision,
          runtimeKind: sql<
            string | null
          >`${sessions.runtimeSpec} -> 'runtime' ->> 'kind'`,
        })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
        .where(
          and(
            eq(workerCredentials.tokenHash, tokenHash),
            // An egress token authorizes the proxy's routes and nothing
            // here, whatever else about it is valid.
            eq(workerCredentials.purpose, "gateway"),
            isNull(workerCredentials.revokedAt),
            gt(workerCredentials.expiresAt, DB_NOW),
            notInArray(attempts.state, ENDED_ATTEMPT_STATES),
          ),
        )
        .limit(1);
      if (session) return { kind: "session", ...session };
      const [launch] = await db
        .select({ executionId: workerLaunches.executionId })
        .from(workerLaunches)
        .where(eq(workerLaunches.nonceHash, tokenHash))
        .limit(1);
      return launch ? { kind: "bootstrap" } : null;
    },

    async authorizeEgressAtomic(input: {
      tokenHash: Uint8Array;
      purpose: EgressPurpose;
    }): Promise<EgressAuthorization> {
      // One statement, no lock: token, attempt, session and the database
      // clock from one snapshot, judged as acquireFence judges them. Nothing
      // is written, and the proxy acts on the answer after it is returned
      // whichever way it is read, so waiting on the session row lock would
      // only order this read after a writer that already holds it. A fence
      // change committed before the statement starts is seen and refused.
      const [row] = await db
        .select({
          binding: workerCredentials.binding,
          session: sessions,
          attempt: attempts,
          leaseHeld: sql<boolean>`${attempts.leaseExpiresAt} > clock_timestamp()`,
          lastTurn: lastHandedTurn(sessions.id, attempts.id),
        })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
        .where(
          and(
            eq(workerCredentials.tokenHash, input.tokenHash),
            eq(workerCredentials.purpose, input.purpose),
            isNull(workerCredentials.revokedAt),
            gt(workerCredentials.expiresAt, DB_NOW),
          ),
        )
        .limit(1);
      if (!row || row.binding === null) return { outcome: "invalid_token" };
      const { session, attempt } = row;
      const rejected = fenceRejection(
        { session, attempt },
        attemptFence(attempt),
        row.leaseHeld,
      );
      if (rejected?.outcome === "lease_expired") {
        // A renewal may hold the row with its commit still to come; under
        // the lock the clock is read after it lands, as it always was.
        return authorizeEgressLocked(db, input);
      }
      if (rejected) return rejected;
      // The first accepted call closes the claim replay, a write: that one
      // takes the row lock and judges again under it, the turn too.
      if (attempt.state === "allocated")
        return authorizeEgressLocked(db, input);
      return (
        turnStoppedRefusal(input.purpose, row.lastTurn, row) ??
        egressGrant(row.binding, session, attempt)
      );
    },

    recordModelCutAtomic(input: {
      sessionId: string;
      attemptId: string;
      model: string;
      cause: ModelCutCause;
    }): Promise<{ recorded: boolean }> {
      return db.transaction(async (tx) => {
        // The session first, as every stream write does: a later event id
        // must not commit before an earlier one a reader already passed.
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, input.sessionId))
          .for("update");
        // Then the attempt row, which serializes the exchanges the proxy
        // refuses at once, so the check below and the insert see each other.
        const [attempt] = await tx
          .select({ id: attempts.id })
          .from(attempts)
          .where(
            and(
              eq(attempts.id, input.attemptId),
              eq(attempts.sessionId, input.sessionId),
            ),
          )
          .limit(1)
          .for("update");
        if (!attempt) return { recorded: false };
        const [seen] = await tx
          .select({ id: events.id })
          .from(events)
          .where(
            and(
              eq(events.sessionId, input.sessionId),
              eq(events.attemptId, input.attemptId),
              eq(events.type, "error"),
              sql`${events.payload}->>'code' = ${MODEL_NOT_ALLOWED_EVENT_CODE}`,
            ),
          )
          .limit(1);
        if (seen) return { recorded: false };
        await writeModelCut(tx, input);
        return { recorded: true };
      });
    },

    recordProviderUsageAtomic(
      input: ProviderUsageInput,
    ): Promise<ProviderUsageResult> {
      return db.transaction(async (tx) => {
        // First, before any row lock: the exchange's ledger row is opened
        // under the same lock, so an open never lands after this report.
        await lockProviderExchange(tx, input.exchangeId);
        // Session and attempt locked in the order every fenced write takes
        // them. No fence beyond the pair: an attempt that has lost its
        // session since the call still made it.
        const [pair] = await tx
          .select({ unmetered: sessions.unmetered })
          .from(sessions)
          .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
          .where(
            and(
              eq(sessions.id, input.sessionId),
              eq(attempts.id, input.attemptId),
            ),
          )
          .limit(1)
          .for("update");
        if (!pair) return { outcome: "unknown_attempt" };
        // What the call's open reserved for, while its row is still there:
        // the settlement below deletes it.
        const reserved = await reservedCallOf(tx, input);
        const priced = input.priceFor({
          unmetered: pair.unmetered,
          requestModel: reserved?.requestModel ?? null,
        });
        // What makes two reports the same call. The price is left out: it
        // may have moved between them.
        const call = {
          exchangeId: input.exchangeId,
          sessionId: input.sessionId,
          attemptId: input.attemptId,
          model: input.usage.model,
          inputTokens: input.usage.inputTokens,
          outputTokens: input.usage.outputTokens,
          cacheCreationInputTokens: input.usage.cacheCreationInputTokens,
          cacheCreation1hInputTokens: input.usage.cacheCreation1hInputTokens,
          cacheReadInputTokens: input.usage.cacheReadInputTokens,
          speed: input.usage.speed,
          inferenceGeo: input.usage.inferenceGeo,
          webSearchRequests: input.usage.webSearchRequests,
          webFetchRequests: input.usage.webFetchRequests,
          codeExecutionRequests: input.usage.codeExecutionRequests,
          estimated: input.usage.estimated,
        };
        // Rounded up to the column's micro-dollar, or a stream of tiny calls
        // would each round away to nothing; clamped to the column, so a
        // runaway figure saturates the budget instead of failing the report.
        const [inserted] = await tx
          .insert(providerUsage)
          .values({
            ...call,
            costUsd: sql`LEAST(ceil(${priced.costUsd}::numeric * 1000000) / 1000000, ${MAX_SESSION_COST_USD})`,
            pricedBy: priced.pricedBy,
            requestModel: reserved?.requestModel ?? null,
            priceVersion: input.priceVersion ?? null,
            priceUnknown: priced.pricedBy === "unknown",
          })
          .onConflictDoNothing({ target: providerUsage.exchangeId })
          .returning({
            costUsd: providerUsage.costUsd,
            pricedBy: providerUsage.pricedBy,
          });
        if (inserted === undefined) {
          const [stored] = await tx
            .select({
              exchangeId: providerUsage.exchangeId,
              sessionId: providerUsage.sessionId,
              attemptId: providerUsage.attemptId,
              model: providerUsage.model,
              inputTokens: providerUsage.inputTokens,
              outputTokens: providerUsage.outputTokens,
              cacheCreationInputTokens: providerUsage.cacheCreationInputTokens,
              cacheCreation1hInputTokens:
                providerUsage.cacheCreation1hInputTokens,
              cacheReadInputTokens: providerUsage.cacheReadInputTokens,
              speed: providerUsage.speed,
              inferenceGeo: providerUsage.inferenceGeo,
              webSearchRequests: providerUsage.webSearchRequests,
              webFetchRequests: providerUsage.webFetchRequests,
              codeExecutionRequests: providerUsage.codeExecutionRequests,
              estimated: providerUsage.estimated,
              costUsd: providerUsage.costUsd,
              pricedBy: providerUsage.pricedBy,
            })
            .from(providerUsage)
            .where(eq(providerUsage.exchangeId, input.exchangeId));
          if (stored === undefined) return { outcome: "conflict" };
          const { costUsd, pricedBy, ...was } = stored;
          if (payloadHash(was) !== payloadHash(call)) {
            return { outcome: "conflict" };
          }
          const ledger = await settleProviderExchange(tx, {
            ...input,
            actual: { costUsd, tokens: reservationTokens(input.usage) },
          });
          return {
            outcome: "replayed",
            costUsd,
            pricedBy,
            ...(ledger.foreignRow ? { ledgerForeignRow: true as const } : {}),
          };
        }
        await tx
          .update(sessions)
          .set({
            costUsd: sql`LEAST(${sessions.costUsd} + ${inserted.costUsd}::numeric, ${MAX_SESSION_COST_USD})`,
          })
          .where(eq(sessions.id, input.sessionId));
        const ledger = await settleProviderExchange(tx, {
          ...input,
          actual: {
            costUsd: inserted.costUsd,
            tokens: reservationTokens(input.usage),
          },
        });
        const reservedWith = reserved?.priceVersion ?? null;
        return {
          outcome: "recorded",
          costUsd: inserted.costUsd,
          pricedBy: inserted.pricedBy,
          ...(ledger.foreignRow ? { ledgerForeignRow: true as const } : {}),
          ...(reservedWith !== null &&
          input.priceVersion !== undefined &&
          reservedWith !== input.priceVersion
            ? { reservedWithPriceVersion: reservedWith }
            : {}),
        };
      });
    },

    nextInputAtomic(input: NextInputInput): Promise<NextInputResult> {
      const { fence, now } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const leaseExpiresAt = fenced.attempt.leaseExpiresAt;
        // A draining attempt is on its way out. Handing it a queued turn
        // would both walk its state back to running and leave that turn
        // unfinished once the execution goes, which costs the session a
        // recovery decision it never needed.
        // So is one the scheduler asked to drain, under the session lock
        // `requestDrain` and `requestIdleStop` take before they judge it:
        // told so on a poll that hands it nothing, an idle worker stops
        // the way an idle timeout stops it, its room free for another.
        const draining =
          fenced.attempt.state === "draining" ||
          (await drainRequested(tx, fenced.attempt));
        // The session's model moved after this attempt claimed it: it
        // finishes what it holds on its own model and goes, and the next
        // claim runs the new one.
        const modelMoved =
          fenced.attempt.model !== null &&
          fenced.attempt.model !== fenced.session.model;

        const [head] = await tx
          .select({ message: queueMessages, turn: turns })
          .from(queueMessages)
          .innerJoin(turns, eq(turns.id, queueMessages.turnId))
          .where(
            and(
              eq(queueMessages.sessionId, fence.sessionId),
              eq(queueMessages.kind, "message"),
            ),
          )
          .orderBy(asc(queueMessages.id))
          .limit(1)
          .for("update");
        // Whoever held that row may have held it past this lease. Handing the
        // turn over now would start work on a session this attempt no longer
        // owns, which is the one thing the fence exists to prevent.
        const at = await dbNow(tx);
        if (!leaseHeld(fenced.attempt, at)) return { outcome: "lease_expired" };
        // A worker asks for input only once it has started up, restore or
        // not, and every worker version does: its later exit is not
        // a failed startup, and the ones before it no longer count. Only an
        // answered poll says so; one refused here may be the last it sends.
        if (fenced.session.restoreAttemptId === fence.attemptId) {
          await tx
            .update(sessions)
            .set(RESTORE_FAILURES_CLEARED)
            .where(eq(sessions.id, fence.sessionId));
        }
        // Read under the session lock the fence holds, and finalize adds to
        // it under the same lock, so a turn cannot start on a stale total.
        const overBudget = budgetExceeded(fenced.session, input.budget);
        const none = {
          outcome: "ok" as const,
          input: null,
          leaseExpiresAt,
          ...(draining || modelMoved ? { draining: true as const } : {}),
          ...(overBudget ? { blocked: "BUDGET_EXCEEDED" as const } : {}),
        };
        // An older replica bound this attempt to an engine this build does
        // not run: it is handed nothing, not even a turn it already holds.
        if (await engineUninstalled(tx, fenced, input.engines)) {
          return { ...none, draining: true as const };
        }
        if (!head) return none;
        const { message, turn } = head;

        // The head was delivered to an earlier attempt and never finalized:
        // its outcome is unknown, and only the reconciler may
        // decide; a fresh delivery here would re-run its side effects.
        const redelivery =
          turn.attemptId === fence.attemptId &&
          OPEN_TURN_STATUSES.includes(turn.status);
        if (turn.status !== "queued" && !redelivery) return none;
        if ((draining || modelMoved) && !redelivery) return none;
        // The turn carries a grant this attempt's claim never had: the
        // engine would ask again for what was already allowed. It goes, and
        // the next claim takes the grant.
        if (
          !redelivery &&
          (await grantMissedBy(tx, turn.id, fence.attemptId))
        ) {
          return { ...none, draining: true as const };
        }
        // Pausing (or any state but active) admits nothing new; the turn
        // this attempt already holds is still its to finish.
        if (fenced.session.admissionState !== "active" && !redelivery) {
          return none;
        }
        // A turn this attempt already holds is finished whatever it costs;
        // only a new one is refused.
        if (overBudget && !redelivery) return none;
        if (fenced.session.takeoverRequiredAt !== null && !redelivery) {
          return none;
        }
        // Nor one of a session a deleted source stopped: the turn this
        // attempt holds finishes, and the session drains to paused.
        if (fenced.session.sourceDeletedAt !== null && !redelivery) {
          return none;
        }
        // Nor a turn queued before the session stopped taking new ones (a
        // transcript past the limits, or a mirror failure that outranked
        // it): it would run on a session no checkpoint can carry.
        if (
          checkpointReasonHoldsWork(
            storedPendingReason(fenced.session.checkpointPendingReason),
          ) &&
          !redelivery
        ) {
          return none;
        }
        // Reading the input may wait on a delete's source mark locks: the
        // lease is judged again after it, before anything is handed over.
        const delivered = await deliveredTurnInput(
          tx,
          { turn, workspaceId: fenced.session.workspaceId, redelivery },
          sources,
        );
        // Judged once, when first handed out: a redelivery keeps it.
        const memoryAccess = redelivery
          ? null
          : await memoryAccessAtHandOut(
              tx,
              { session: fenced.session, turn },
              sources,
            );
        if (!leaseHeld(fenced.attempt, await dbNow(tx))) {
          return { outcome: "lease_expired" };
        }
        const deliveryStartedAt = turn.deliveryStartedAt ?? now;
        if (!redelivery) {
          await recordCutOff(tx, turn.id, delivered.record);
          await tx
            .update(queueMessages)
            .set({
              claimedBy: fence.attemptId,
              claimToken: crypto.randomUUID(),
              visibleAt: now,
            })
            .where(eq(queueMessages.id, message.id));
          await tx
            .update(turns)
            .set({
              status: "running",
              attemptId: fence.attemptId,
              startedAt: now,
              deliveryStartedAt,
              ...(memoryAccess === null ? {} : { memoryAccess }),
            })
            .where(and(eq(turns.id, turn.id), eq(turns.status, "queued")));
          const [continued] = await tx
            .select({ parkedTurnId: turnContinuations.parkedTurnId })
            .from(turnContinuations)
            .where(eq(turnContinuations.turnId, turn.id));
          if (continued) {
            await settleContinuationInputs(tx, {
              parkedTurnRowId: continued.parkedTurnId,
              at: now,
            });
          }
          expectFenced(
            await tx
              .update(sessions)
              .set({ status: "running", updatedAt: now })
              .where(fencedSession(fence))
              .returning({ id: sessions.id }),
            "session",
          );
          // The turn boundary is on the stream too. A turn just
          // handed over has asked nothing yet, so it reads as running.
          await recordStatus(tx, {
            sessionId: fence.sessionId,
            phase: "running",
            turnRowId: turn.id,
            now,
          });
          expectFenced(
            await tx
              .update(attempts)
              .set({ state: "running" })
              .where(fencedAttempt(fence, at))
              .returning({ id: attempts.id }),
            "attempt",
          );
        }
        return {
          outcome: "ok",
          leaseExpiresAt,
          input: {
            turnId: String(turn.sequence),
            inputId: String(message.id),
            message: delivered.message,
            deliveryStartedAt,
            actorId: turn.actorId,
            traceContext: turn.traceContext,
            // A turn an older API handed out was never judged: its place is
            // not known, so the folder stays closed to it.
            memoryAccess:
              memoryAccess ??
              memoryAccessSchema.nullable().parse(turn.memoryAccess) ??
              "off",
          },
        };
      });
    },

    async nextInputPending(input: NextInputPendingInput): Promise<boolean> {
      const { fence } = input;
      // One statement, no lock, as authorizeEgressAtomic reads its fence. A
      // waiting poll asks this many times for each answer it gives, and a
      // session row locked that often is one every writer of the session
      // queues behind. A turn queued or a drain asked for after this
      // snapshot notifies the session, and the poll asks again.
      const [row] = await db
        .select({
          session: {
            leaseEpoch: sessions.leaseEpoch,
            executionGeneration: sessions.executionGeneration,
            authRevision: sessions.authRevision,
            model: sessions.model,
            costUsd: sessions.costUsd,
            providerTokens: sessions.providerTokens,
          },
          attempt: {
            leaseEpoch: attempts.leaseEpoch,
            executionGeneration: attempts.executionGeneration,
            authRevision: attempts.authRevision,
            state: attempts.state,
            model: attempts.model,
          },
          leaseHeld: sql<boolean>`${attempts.leaseExpiresAt} > clock_timestamp()`,
          drainRequested: sql<boolean>`EXISTS (
            SELECT 1 FROM ${workerLaunches}
            WHERE ${workerLaunches.executionId} = ${attempts.executionId}
              AND ${workerLaunches.generation} = ${attempts.executionGeneration}
              AND ${workerLaunches.drainRequestedAt} IS NOT NULL
          )`,
          // The head nextInputAtomic reads: still queued, or a turn this
          // attempt already holds.
          headDeliverable: sql<boolean | null>`(
            SELECT ${turns.status} = 'queued' OR ${turns.attemptId} = ${attempts.id}
            FROM ${queueMessages}
            INNER JOIN ${turns} ON ${turns.id} = ${queueMessages.turnId}
            WHERE ${queueMessages.sessionId} = ${sessions.id}
              AND ${queueMessages.kind} = 'message'
            ORDER BY ${queueMessages.id}
            LIMIT 1
          )`,
        })
        .from(sessions)
        .innerJoin(attempts, eq(attempts.sessionId, sessions.id))
        .where(
          and(
            eq(sessions.id, fence.sessionId),
            eq(attempts.id, fence.attemptId),
          ),
        )
        .limit(1);
      if (!row || fenceRejection(row, fence, row.leaseHeld)) return true;
      return (
        row.attempt.state === "draining" ||
        row.drainRequested ||
        (row.attempt.model !== null &&
          row.attempt.model !== row.session.model) ||
        budgetExceeded(row.session, input.budget) ||
        row.headDeliverable === true
      );
    },

    async heartbeatAtomic(input: HeartbeatInput): Promise<HeartbeatResult> {
      const { fence, now } = input;
      let beganDraining = false;
      const result: HeartbeatResult = await db.transaction(async (tx) => {
        // A beat stuck behind another transaction's session row would spend
        // the worker's whole lease budget waiting; failing fast lets it send
        // the next beat while a renewal can still land.
        await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const reported = ATTEMPT_PHASE_ORDER[input.attemptState] ?? -1;
        const current = ATTEMPT_PHASE_ORDER[fenced.attempt.state] ?? -1;
        // Overlapping heartbeats can commit out of order, and the loser must
        // not shorten a lease the winner already extended, so every clock
        // here only moves forward.
        const updated = await tx
          .update(attempts)
          .set({
            leaseExpiresAt: sql`GREATEST(${attempts.leaseExpiresAt}, ${fromDbNow(input.leaseTtlMs)})`,
            lastHeartbeatAt: sql`GREATEST(${attempts.lastHeartbeatAt}, ${now})`,
            state:
              reported > current ? input.attemptState : fenced.attempt.state,
          })
          .where(fencedAttempt(fence, fenced.at))
          .returning({ leaseExpiresAt: attempts.leaseExpiresAt });
        expectFenced(updated, "attempt");
        beganDraining = reported > current && input.attemptState === "draining";
        const [beat] = updated;
        if (!beat) throw new Error("Fenced attempt write returned no row");
        const persistedAt = input.transcript?.persistedAt ?? null;
        const mirrorError = input.transcript?.mirrorError ?? null;
        // A mirror that has written nothing yet reports nulls on every beat
        // until its first batch lands; there is nothing to record, and an
        // empty SET is an error in drizzle.
        if (persistedAt !== null || mirrorError !== null) {
          // A late heartbeat cannot walk the mirror mark backwards, and an
          // error only sets the reason: clearing is a checkpoint's to do.
          expectFenced(
            await tx
              .update(sessions)
              .set({
                ...(persistedAt === null
                  ? {}
                  : {
                      lastTranscriptPersistedAt: sql`GREATEST(${sessions.lastTranscriptPersistedAt}, ${persistedAt})`,
                    }),
                ...(mirrorError === null
                  ? {}
                  : {
                      checkpointPendingReason: "mirror_error",
                      checkpointPendingAttemptId: fence.attemptId,
                    }),
              })
              .where(fencedSession(fence))
              .returning({ id: sessions.id }),
            "session transcript",
          );
        }
        await tx
          .update(executions)
          .set({
            observedAt: sql`GREATEST(${executions.observedAt}, ${now})`,
            observedState: "running",
          })
          .where(eq(executions.id, fenced.attempt.executionId));
        await tx
          .update(workerCredentials)
          .set({
            expiresAt: sql`GREATEST(${workerCredentials.expiresAt}, ${fromDbNow(input.credentialTtlMs)})`,
          })
          .where(
            and(
              eq(workerCredentials.attemptId, fence.attemptId),
              isNull(workerCredentials.revokedAt),
            ),
          );
        // The legacy orphan reconciler keys on workers by pod_id and judges
        // the deadline written here, never a TTL of its own.
        await tx
          .insert(workers)
          .values({
            podId: fenced.attempt.executionId,
            lastSeen: now,
            leaseExpiresAt: beat.leaseExpiresAt,
          })
          .onConflictDoUpdate({
            target: workers.podId,
            set: {
              lastSeen: sql`GREATEST(${workers.lastSeen}, ${now})`,
              leaseExpiresAt: sql`GREATEST(${workers.leaseExpiresAt}, ${beat.leaseExpiresAt})`,
            },
          });
        return {
          outcome: "ok",
          leaseExpiresAt: beat.leaseExpiresAt,
          leaseRemainingMs: leaseRemainingMs(beat.leaseExpiresAt, fenced.at),
          authRevision: fenced.session.authRevision,
        };
      });
      // A stopping worker beats `draining` and then waits for the answer to
      // the nextInput it has out: that poll is told now, not at its next
      // interval. After the renewal has committed, neither part of it nor
      // waited for: a notification that cannot be raised costs the lease
      // and this beat's answer nothing, and the poll's interval is what
      // covers one that is missed.
      if (result.outcome === "ok" && beganDraining) {
        void db
          .execute(sql`SELECT pg_notify('session_events', ${fence.sessionId})`)
          .catch(() => {});
      }
      return result;
    },

    commitEventsAtomic(input: CommitEventsInput): Promise<CommitEventsResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;

        // One batch must not carry two different events under one sequence:
        // which of them survived would then depend on insert order.
        const batch = new Map<number, WorkerEvent>();
        for (const event of input.events) {
          const twin = batch.get(event.source_sequence);
          if (
            twin &&
            (twin.event !== event.event ||
              twin.occurred_at !== event.occurred_at ||
              payloadHash(twin.data) !== payloadHash(event.data))
          ) {
            return { outcome: "event_conflict" };
          }
          batch.set(event.source_sequence, event);
        }

        let turnRowId: number | null = null;
        let turnSequence: number | null = null;
        let turnStatus: string | null = null;
        if (input.turnId !== null) {
          const sequence = parseTurnSequence(input.turnId);
          turnSequence = sequence ?? null;
          // Only the turn this attempt is running: the fence alone would let
          // a live worker write history onto a queued or foreign turn.
          const [turn] = sequence
            ? await tx
                .select({ id: turns.id, status: turns.status })
                .from(turns)
                .where(
                  and(
                    eq(turns.sessionId, fence.sessionId),
                    eq(turns.sequence, sequence),
                    eq(turns.attemptId, fence.attemptId),
                  ),
                )
                .limit(1)
            : [];
          if (!turn) return { outcome: "turn_not_found" };
          turnRowId = turn.id;
          turnStatus = turn.status;
        }
        // What the engine says between turns (a background task ended and
        // it answers) continues the turn that started the work, so it is
        // stored on that turn and marked as having come after it.
        const afterTurn =
          input.turnId === null ? await turnEndedLastBy(tx, fence) : null;
        if (afterTurn !== null) turnRowId = afterTurn;

        // Everything is checked before anything is written: a batch that is
        // rejected must leave the stream exactly as it was, which an
        // insert-then-inspect order cannot promise.
        const existing = await tx
          .select({
            id: events.id,
            type: events.type,
            payload: events.payload,
            neutral: events.neutral,
            turnId: events.turnId,
            occurredAt: events.occurredAt,
            sourceSequence: events.sourceSequence,
          })
          .from(events)
          .where(
            and(
              eq(events.sessionId, fence.sessionId),
              eq(events.attemptId, fence.attemptId),
              inArray(events.sourceSequence, [...batch.keys()]),
            ),
          );
        const stored = new Map(
          existing.map((row) => [row.sourceSequence, row]),
        );
        const fresh: WorkerEvent[] = [];
        for (const [sequence, event] of batch) {
          const row = stored.get(sequence);
          if (!row) {
            fresh.push(event);
            continue;
          }
          // A replay of what is already stored is a no-op; anything else
          // would leave the worker holding a cursor for data the stream
          // does not contain. An event sent for no turn is compared on the
          // turn it was stored on: which turn that is was decided here, and
          // may read differently once a later turn has started. Only an
          // event this path put on a turn, though: one stored for a turn it
          // named is not the same event sent again for none.
          const storedOn = input.turnId === null ? row.turnId : turnRowId;
          if (
            input.turnId === null &&
            row.turnId !== null &&
            (row.neutral as Record<string, unknown> | null)?.[
              AFTER_TURN_FIELD
            ] !== true
          ) {
            return { outcome: "event_conflict" };
          }
          if (
            !sameEvent(row, event, storedOn) &&
            !sameEvent(
              row,
              event,
              storedOn,
              await streamClock(tx, fence.sessionId, row.id),
            )
          ) {
            return { outcome: "event_conflict" };
          }
        }
        // A finalized turn's history is closed: only exact replays of what it
        // already holds are still answered.
        if (
          fresh.length > 0 &&
          turnStatus !== null &&
          !OPEN_TURN_STATUSES.includes(turnStatus)
        ) {
          return { outcome: "turn_finalized" };
        }
        // Events are published in insertion order, so one may only be written
        // once its predecessor is durable: a hole here would be permanent in
        // the order every subscriber reads.
        fresh.sort((a, b) => a.source_sequence - b.source_sequence);
        const stream = await attemptStream(tx, fence);
        const durable = stream.through;
        for (const [index, event] of fresh.entries()) {
          if (event.source_sequence !== durable + 1 + index) {
            return { outcome: "sequence_gap", acceptedThrough: durable };
          }
        }
        if (fresh.length > 0 && !leaseHeld(fenced.attempt, await dbNow(tx))) {
          return { outcome: "lease_expired" };
        }
        if (fresh.length > 0) {
          let floor = await streamClock(tx, fence.sessionId);
          const rows = fresh.map((event) => {
            floor = notBefore(new Date(event.occurred_at), floor);
            return {
              sessionId: fence.sessionId,
              type: event.event,
              payload: event.data,
              neutral:
                afterTurn === null
                  ? (input.neutral?.(event) ?? null)
                  : { ...input.neutral?.(event), [AFTER_TURN_FIELD]: true },
              turnId: turnRowId,
              attemptId: fence.attemptId,
              sourceSequence: event.source_sequence,
              occurredAt: floor,
            };
          });
          await tx.insert(events).values(rows);
          if (afterTurn === null && turnRowId !== null) {
            await recordFirstReply(tx, turnRowId, rows, input.now);
          }
        }
        // Written here, not after the commit: a failure of this insert rolls
        // the events back too and the worker resends the same batch.
        const toolAudit =
          input.toolAudits !== undefined &&
          input.toolAudits.length > 0 &&
          turnRowId !== null &&
          turnSequence !== null
            ? await insertToolCallAudits(tx, {
                session: fenced.session,
                attemptId: fence.attemptId,
                turn: { id: turnRowId, sequence: turnSequence },
                now: fenced.at,
                reports: input.toolAudits,
              })
            : undefined;
        // A replay wrote nothing, and every writer of this stream holds the
        // session lock this transaction has: what was read above still stands.
        const written =
          fresh.length > 0 ? await attemptStream(tx, fence) : stream;
        await tx.execute(
          sql`SELECT pg_notify('session_events', ${fence.sessionId})`,
        );
        return {
          outcome: "ok",
          acceptedThrough: written.through,
          cursor: encodeEventCursor(written.latestId),
          ...(toolAudit === undefined ? {} : { toolAudit }),
        };
      });
    },

    // Deliberately unfenced: this only reads back what the attempt itself
    // already committed. A retry that arrives after the lease lapsed still
    // has to learn whether its finalize landed — answering LEASE_EXPIRED
    // there turns a settled turn into an unknown outcome. Nothing is written
    // here, and an open turn still goes through the fenced commit below.
    peekFinalizeAtomic(input: PeekFinalizeInput): Promise<PeekFinalizeResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const probe = await probeFinalize(tx, fence, input, false);
        if (probe.state !== "open") return probe.result;
        // Only a settled turn is readable without the fence. An open one
        // belongs to whoever holds the lease, and saying "open" to anyone
        // else would have the gateway verify a checkpoint on their behalf.
        const fenced = await acquireFence(tx, fence);
        // Waiting for that lock is exactly when a competing finalize commits,
        // so the turn is read again before this one is called open.
        const settled = await probeFinalize(tx, fence, input, false);
        if (settled.state !== "open") return settled.result;
        return fenced.outcome === "ok" ? { outcome: "open" } : fenced;
      });
    },

    finalizeAtomic(input: FinalizeInput): Promise<FinalizeResult> {
      const { fence, now } = input;
      const controlResults: ControlResultEvent[] = [];
      const transaction = db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;

        const probe = await probeFinalize(tx, fence, input, true);
        if (probe.state !== "open") return probe.result;
        const { turn, terminalHash } = probe;
        // `interrupted` is only ever recorded together with the
        // checkpoint that makes it consistent; without one the worker has to
        // say outcome_unknown. A replay above is still answered as stored.
        // An interrupt before the input reached the engine is the exception:
        // nothing ran for a checkpoint to be consistent with, and the turn
        // counts as never run (context-gap).
        if (
          input.terminal.status === "interrupted" &&
          !input.checkpoint &&
          input.terminal.reason !== TURN_INTERRUPTED_BEFORE_INPUT_REASON
        ) {
          return {
            outcome: "checkpoint_rejected",
            reason: "an interrupted turn must commit a checkpoint with it",
          };
        }
        // A turn that wrote events reached the engine, whatever the worker
        // says: claiming it never did would have context-gap and the cut-off
        // input skip a turn that ran. The worker answers outcome_unknown.
        if (
          (BEFORE_INPUT_TURN_REASONS as readonly (string | null)[]).includes(
            input.terminal.reason ?? null,
          ) &&
          (await turnWroteEvents(tx, turn.id))
        ) {
          return {
            outcome: "checkpoint_rejected",
            reason: "a turn that wrote events reached the engine",
          };
        }
        if (!leaseHeld(fenced.attempt, await dbNow(tx))) {
          return { outcome: "lease_expired" };
        }
        // Appends take the same session lock, so this read cannot race one:
        // either the tail landed before this transaction or it arrives after
        // a refusal and the worker finalizes again.
        const durable = await contiguousThrough(tx, fence);
        if (durable !== input.finalSourceSequence) {
          return { outcome: "events_incomplete", acceptedThrough: durable };
        }

        // A session the platform cannot checkpoint must not report a turn
        // as durably finished: the SDK's success is not enough on its own.
        // The other terminals record what happened and are never held back.
        const pendingReason = storedPendingReason(
          fenced.session.checkpointPendingReason,
        );
        if (
          input.terminal.status === "completed" &&
          !input.checkpoint &&
          checkpointReasonBlocks(pendingReason)
        ) {
          return { outcome: "checkpoint_required", reason: pendingReason };
        }

        let checkpointRevision: number | null = null;
        if (input.checkpoint) {
          const advanced = await advanceCheckpointPointer(tx, {
            fence,
            session: fenced.session,
            checkpoint: input.checkpoint,
            turnRowId: turn.id,
            now,
            versionsHeld: input.checkpointVersionsHeld === true,
            ...(input.checkpointTranscriptBytes === undefined
              ? {}
              : { transcriptBytes: input.checkpointTranscriptBytes }),
            ...(input.checkpointOutputs === undefined
              ? {}
              : { outputs: input.checkpointOutputs }),
            ...(input.checkpointOutputsDigest === undefined
              ? {}
              : { outputsDigest: input.checkpointOutputsDigest }),
            ...(input.checkpointRuntime === undefined
              ? {}
              : { runtime: input.checkpointRuntime }),
          });
          if (advanced.outcome === "not_next") {
            // An interrupt has no second capture to wait for: its checkpoint
            // cannot commit, so the worker records the turn unknown instead.
            if (input.terminal.status === "interrupted") {
              return {
                outcome: "checkpoint_rejected",
                reason: `revision ${input.checkpoint.revision} is not next after ${advanced.currentRevision ?? "none"}`,
              };
            }
            return {
              outcome: "checkpoint_conflict",
              currentRevision: advanced.currentRevision,
            };
          }
          checkpointRevision = advanced.revision;
        }

        const ended = budgetEnded(input.terminal, fenced.session, input.budget);
        const unknownOutcome = input.terminal.status === "outcome_unknown";
        const [terminal] = await tx
          .update(turns)
          .set({
            status: input.terminal.status,
            endedAt: now,
            terminalReason: ended.reason,
            outcomeUnknown: unknownOutcome,
            resultJson: {
              finalize_key: input.finalizeKey,
              finalize_hash: terminalHash,
              result: ended.result,
              usage: input.terminal.usage,
              // Only when reported, so a turn that said nothing reads as
              // before and not as a cost of zero.
              ...(input.terminal.cost_usd == null
                ? {}
                : { cost_usd: input.terminal.cost_usd }),
              ...(input.terminal.context == null
                ? {}
                : { context: input.terminal.context }),
              ...(input.terminal.phases_ms === undefined
                ? {}
                : { phases_ms: input.terminal.phases_ms }),
            },
          })
          .where(
            and(
              eq(turns.id, turn.id),
              eq(turns.attemptId, fence.attemptId),
              inArray(turns.status, OPEN_TURN_STATUSES),
            ),
          )
          .returning({ id: turns.id, sequence: turns.sequence });
        expectFenced([terminal].filter(Boolean), "turn");
        if (terminal) {
          controlResults.push(
            ...(await settleTurnInterrupts(tx, {
              sessionId: fence.sessionId,
              turnRowId: terminal.id,
              turnSequence: terminal.sequence,
              terminal: input.terminal.status,
              terminalReason: ended.reason,
              at: now,
            })),
          );
          // Its thread's answer and status are the Slack role's to post.
          await wakeSlack(tx, "turn_ended");
        }

        // A turn interrupted to park leaves its requests answerable and the
        // session idle on them; the answer resumes it from this checkpoint.
        const parked =
          terminal !== undefined &&
          input.terminal.status === "interrupted" &&
          input.terminal.reason === TURN_INPUT_WAIT_PARKED_REASON
            ? await parkTurnRequests(tx, {
                sessionId: fence.sessionId,
                turnRowId: terminal.id,
                now,
              })
            : [];
        // A park waits for a person and is no failure; the turn that carries
        // on is a turn of its own.
        const receiptStatus =
          parked.length > 0
            ? "succeeded"
            : RECEIPT_STATUS_BY_TERMINAL[input.terminal.status];
        const succeeded = receiptStatus === "succeeded";
        // `result` stays the acceptance response (receiptSchema.result); the
        // turn's own result is read through target_ref.turn_id.
        await tx
          .update(receipts)
          .set({
            status: receiptStatus,
            error: succeeded
              ? null
              : {
                  code: unknownOutcome
                    ? "RECOVERY_REQUIRED"
                    : input.terminal.status === "failed" &&
                        ended.reason === TURN_BUDGET_EXCEEDED_REASON
                      ? "BUDGET_EXCEEDED"
                      : input.terminal.status === "failed" &&
                          ended.reason === TURN_WORKSPACE_QUOTA_EXCEEDED_REASON
                        ? "WORKSPACE_QUOTA_EXCEEDED"
                        : "INTERNAL_ERROR",
                  message: ended.reason ?? ended.status,
                },
            updatedAt: now,
          })
          .where(
            and(
              inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
              eq(receipts.status, "accepted"),
              sql`${receipts.targetRef}->>'session_id' = ${fence.sessionId}`,
              sql`${receipts.targetRef}->>'turn_id' = ${input.turnId}`,
            ),
          );
        // An unknown outcome keeps its queue head: the input stays blocked
        // until an operator recovery decision, never redelivered.
        if (!unknownOutcome) {
          await tx
            .delete(queueMessages)
            .where(
              and(
                eq(queueMessages.sessionId, fence.sessionId),
                eq(queueMessages.turnId, turn.id),
              ),
            );
        }
        await recordInputWaitStage(tx, {
          sessionId: fence.sessionId,
          stage: "parked",
          requestIds: parked,
          turnRowId: turn.id,
          now,
        });
        const settled =
          parked.length > 0
            ? "idle"
            : SESSION_STATUS_BY_TERMINAL[input.terminal.status];
        expectFenced(
          await tx
            .update(sessions)
            .set({
              status: settled,
              lastTurnAt: now,
              updatedAt: now,
              ...(unknownOutcome
                ? { admissionState: "recovery_required" as const }
                : {}),
            })
            .where(fencedSession(fence))
            .returning({ id: sessions.id }),
          "session",
        );
        // Intents the turn left deferred are pinned to the checkpoint this
        // finalize just advanced to, or cancelled when the turn left none.
        // A parked turn keeps them: the answer starts a turn that takes
        // them over (continueParkedTurn).
        if (terminal !== undefined && parked.length === 0) {
          await settleTurnPushIntents(tx, {
            turnRowId: terminal.id,
            completedRevision:
              input.terminal.status === "completed" ? checkpointRevision : null,
          });
        }
        // A parked turn resumes later and may still open the pull request;
        // an unknown outcome puts the session in recovery, which keeps holds.
        if (terminal !== undefined && parked.length === 0 && !unknownOutcome) {
          await queuePushFollowUps(tx, { session: fenced.session });
        }
        // The Nth turn's end is when an every_n_turns judgment is due.
        await queueAchievementJudgment(tx, fence.sessionId, {
          trigger: "turns",
          turn: turn.sequence,
        });
        // After every event of the turn, which the check above found
        // durable: the stream ends the turn where the session now reads
        // . Only an open turn holds a question, so the stored
        // status is the public one.
        const recovering =
          unknownOutcome &&
          fenced.session.admissionState !== "recovery_required";
        if (settled !== fenced.session.status || recovering) {
          await recordStatus(tx, {
            sessionId: fence.sessionId,
            phase:
              parked.length > 0
                ? publicStatus(
                    settled,
                    await awaitingInputAt(tx, fence.sessionId, await dbNow(tx)),
                  )
                : settled,
            ...(recovering
              ? { extra: { admission_state: "recovery_required" } }
              : {}),
            turnRowId: turn.id,
            now,
          });
        }
        const drain = drainOf(fenced.session.admissionState);
        if (unknownOutcome && drain !== undefined) {
          // recovery_required takes the session out of its drain, so the
          // pause or close it was draining for can no longer complete.
          await tx
            .update(receipts)
            .set({
              status: "failed",
              error: {
                code: "RECOVERY_REQUIRED",
                message: `turn ${input.turnId} ended with an unknown outcome while the ${drain.operation} was draining`,
              },
              updatedAt: now,
            })
            .where(openDrainReceipt(fence.sessionId));
        }
        // The attempt's first turn was told them in its input.
        await clearToldDroppedPaths(tx, fence.sessionId, fence.attemptId);
        return {
          outcome: "finalized",
          result: {
            turnId: input.turnId,
            status: input.terminal.status,
            checkpointRevision,
          },
        };
      }) as Promise<FinalizeResult>;
      return transaction.then((result) => {
        for (const controlResult of controlResults) {
          logControlResult(options.logger, controlResult);
        }
        return result;
      });
    },

    // Unfenced, as peekFinalizeAtomic is: it reads back a commit this
    // attempt already made, which a retry after the lease lapsed must learn,
    // and otherwise what the turn alone already refuses. The commit judges
    // the turn again under the fence.
    async peekCheckpointCommitAtomic(
      input: PeekCheckpointCommitInput,
    ): Promise<PeekCheckpointCommitResult> {
      const settled = await committedOutsideTurn(db, input);
      if (settled.outcome !== "open") return settled;
      const target = await outsideTurnTarget(
        db,
        input.fence,
        input.turnId,
        false,
      );
      return target.outcome === "ok" ? { outcome: "open" } : target;
    },

    commitCheckpointAtomic(
      input: CommitCheckpointInput,
    ): Promise<CommitCheckpointResult> {
      const { fence, now } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        // Waiting for the fence is when an earlier send of this commit lands.
        const replay = await committedOutsideTurn(tx, input);
        if (replay.outcome !== "open") return replay;
        const target = await outsideTurnTarget(tx, fence, input.turnId, true);
        if (target.outcome !== "ok") return target;
        // Judged after the wait for the turn's row.
        if (!leaseHeld(fenced.attempt, await dbNow(tx))) {
          return { outcome: "lease_expired" };
        }
        const advanced = await advanceCheckpointPointer(tx, {
          fence,
          session: fenced.session,
          checkpoint: input.checkpoint,
          turnRowId: target.turnRowId,
          now,
          versionsHeld: input.checkpointVersionsHeld === true,
          ...(input.checkpointTranscriptBytes === undefined
            ? {}
            : { transcriptBytes: input.checkpointTranscriptBytes }),
          ...(input.checkpointOutputs === undefined
            ? {}
            : { outputs: input.checkpointOutputs }),
          ...(input.checkpointOutputsDigest === undefined
            ? {}
            : { outputsDigest: input.checkpointOutputsDigest }),
          ...(input.checkpointRuntime === undefined
            ? {}
            : { runtime: input.checkpointRuntime }),
        });
        if (advanced.outcome === "not_next") {
          return {
            outcome: "checkpoint_conflict",
            currentRevision: advanced.currentRevision,
          };
        }
        // The session's durability changed with no turn event to say so.
        await tx.execute(
          sql`SELECT pg_notify('session_events', ${fence.sessionId})`,
        );
        return {
          outcome: "committed",
          turnId: input.turnId,
          revision: advanced.revision,
        };
      });
    },

    checkpointStateAtomic(
      input: CheckpointStateInput,
    ): Promise<CheckpointStateResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        let pendingReason = storedPendingReason(
          fenced.session.checkpointPendingReason,
        );
        // A verdict on a manifest captured outside a turn is the session's
        // only while that turn still takes a checkpoint: once the next turn
        // has started, that turn's own end says what holds.
        const stale =
          input.outsideTurnId !== undefined &&
          (await outsideTurnTarget(tx, fence, input.outsideTurnId, true))
            .outcome !== "ok";
        // A blocking reason outranks an advisory one and stays, attempt
        // included: the attempt decides who may clear it.
        if (
          !stale &&
          input.pendingReason !== undefined &&
          nextPendingReason(pendingReason, input.pendingReason) ===
            input.pendingReason
        ) {
          // Announced when it is first recorded, not on every turn that
          // reports it again.
          if (
            pendingReason !== input.pendingReason &&
            (input.pendingReason === "transcript_too_large" ||
              input.pendingReason === "transcript_part_too_large")
          ) {
            await recordEvent(tx, {
              sessionId: fence.sessionId,
              type: "system",
              payload: transcriptLimitReachedEvent(input.pendingReason),
              turnRowId: null,
              attemptId: fence.attemptId,
              now: input.now,
            });
          }
          if (
            pendingReason !== input.pendingReason &&
            input.pendingReason === "workspace_too_large" &&
            input.workspaceLimitBytes !== undefined
          ) {
            await enqueueCheckpointStorageLimitNotices(tx, {
              sessionId: fence.sessionId,
              pointerRevision: fenced.session.checkpointRevision ?? -1,
              limitBytes: input.workspaceLimitBytes,
            });
          }
          expectFenced(
            await tx
              .update(sessions)
              .set({
                checkpointPendingReason: input.pendingReason,
                checkpointPendingAttemptId: fence.attemptId,
                updatedAt: input.now,
              })
              .where(fencedSession(fence))
              .returning({ id: sessions.id }),
            "session pending reason",
          );
          pendingReason = input.pendingReason;
        }
        return {
          outcome: "ok",
          pointer: await readCheckpointPointer(tx, fenced.session),
          restorable: hasRestorePoint({
            ...fenced.session,
            checkpointPendingReason: pendingReason,
          }),
          pendingReason,
        };
      });
    },

    extensionsStateAtomic(
      input: ExtensionsStateInput,
    ): Promise<ExtensionsStateResult> {
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, input.fence);
        if (fenced.outcome !== "ok") return fenced;
        return {
          outcome: "ok",
          ownerScope: fenced.session.ownerId,
          extensions: pinnedExtensionsOf(fenced.session),
        };
      });
    },

    /**
     * The fallback is a fact about the session, not about one response: it
     * goes on the row, where pause and recovery read what the session's
     * state is actually based on, and on the event stream, where the owner
     * learns their session resumed from an older generation. Both happen
     * before the worker is given the plan, under the same fence and against
     * the same pointer the plan was judged on.
     *
     * Every served plan pins its attempt to the base it names, the pointer
     * included, so asking again for the same base is a retry and being
     * handed a different one is refused: the object store can change
     * between two requests, and a worker holding two plans for one pointer
     * may restore either while the row describes only one.
     */
    recordRestoreBaseAtomic(
      input: RestoreBaseInput,
    ): Promise<RestoreBaseResult> {
      const { fence } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const { session } = fenced;
        if (session.checkpointRevision !== input.pointerRevision) {
          return {
            outcome: "pointer_moved",
            currentRevision: session.checkpointRevision,
          };
        }
        const base = input.fallback?.revision ?? input.pointerRevision;
        // A pointer advance clears the attempt column, so a match here
        // means this attempt was served a plan on this very pointer.
        if (session.checkpointRestoreAttemptId === fence.attemptId) {
          const recorded =
            session.checkpointFallbackRevision ?? input.pointerRevision;
          return recorded === base
            ? { outcome: "ok" }
            : { outcome: "base_changed", recordedRevision: recorded };
        }
        expectFenced(
          await tx
            .update(sessions)
            .set({
              checkpointFallbackRevision: input.fallback?.revision ?? null,
              checkpointRestoreAttemptId: fence.attemptId,
              updatedAt: input.now,
            })
            .where(fencedSession(fence))
            .returning({ id: sessions.id }),
          "session restore base",
        );
        if (input.fallback === null) return { outcome: "ok" };
        // The attempt goes in the payload, not the event's attempt column:
        // that column numbers the worker's own sourced stream, and this row
        // is the server's.
        await recordEvent(tx, {
          sessionId: fence.sessionId,
          type: "system",
          payload: {
            type: "system",
            subtype: CHECKPOINT_RESTORE_FALLBACK,
            attempt_id: fence.attemptId,
            pointer_revision: input.pointerRevision,
            restored_revision: base,
            skipped: input.fallback.skipped.map((skip) => ({
              revision: skip.revision,
              reason: skip.reason,
            })),
          },
          turnRowId: null,
          now: input.now,
        });
        await enqueueCheckpointFallbackNotices(tx, {
          sessionId: fence.sessionId,
          pointerRevision: input.pointerRevision,
          restoredRevision: base,
        });
        return { outcome: "ok" };
      });
    },

    releaseAtomic(input: ReleaseInput): Promise<ReleaseResult> {
      const { fence, now } = input;
      return db.transaction(async (tx) => {
        // An expired lease on the current epoch may still release: the
        // worker is giving the binding up, which only advances the fence.
        // A superseded epoch cannot; that binding is not its to release.
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome === "stale_epoch") return { released: false };
        const pause = input.pauseControlId;
        if (pause !== undefined) {
          // Committing a pause is a decision taken under the lease, not the
          // giving up of one; an attempt refused here keeps both.
          if (fenced.outcome !== "ok") {
            return { released: false, refused: "lease_expired" };
          }
          // A close drains through the same control, so the receipt it
          // names may be either.
          const [open] =
            drainOf(fenced.session.admissionState) !== undefined
              ? await tx
                  .select({ id: receipts.id })
                  .from(receipts)
                  .where(openDrainReceipt(fence.sessionId))
                  .limit(1)
              : [];
          if (open?.id !== pause) {
            return { released: false, refused: "pause_stale" };
          }
          const blocker = await drainBlocker(tx, fenced.session);
          if (blocker !== null) {
            return {
              released: false,
              refused: "pause_blocked",
              reason: blocker,
            };
          }
          if (!leaseHeld(fenced.attempt, await dbNow(tx))) {
            return { released: false, refused: "lease_expired" };
          }
        }
        const [attempt] = await tx
          .update(attempts)
          .set({
            state: "exited",
            endedAt: now,
            endReason: boundedReason(input.reason),
          })
          .where(ownedAttempt(fence))
          .returning({ id: attempts.id, executionId: attempts.executionId });
        if (!attempt) return { released: false };
        await revokeCredentials(tx, fence.attemptId, now);
        // The epoch moves on so nothing from this attempt lands later, but
        // pod_id/execution_id stay: the session is not claimable until the
        // backend confirms the execution is gone (confirmExecutionGone).
        expectFenced(
          await tx
            .update(sessions)
            .set({
              leaseEpoch: sql`${sessions.leaseEpoch} + 1`,
              // A drain was asked of it, so a startup it cut short is not
              // counted; the failures before it still are.
              ...(input.drained
                ? {
                    restoreAttemptId: sql`NULLIF(${sessions.restoreAttemptId}, ${fence.attemptId})`,
                  }
                : {}),
              updatedAt: now,
            })
            .where(fencedSession(fence))
            .returning({ id: sessions.id }),
          "session",
        );
        await tx.delete(workers).where(eq(workers.podId, attempt.executionId));
        // The scheduler reclaims the execution and its slot once it sees the
        // worker gone, which follows this release closely.
        await wakeScheduler(tx, "released");
        if (pause !== undefined) {
          // The pause's stop intent, after the epoch discard above: the
          // scheduler removes the execution, and confirmExecutionGone settles
          // the session paused once it is seen gone.
          await tx
            .update(executions)
            .set({ desiredState: "terminated" })
            .where(eq(executions.id, attempt.executionId));
        }
        return { released: true };
      });
    },

    readyAtomic(input: ReadyInput): Promise<ReadyResult> {
      const { fence, now } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const { session } = fenced;
        const result = await (async (): Promise<ReadyResult> => {
          // The attempt restored the base its claim and plan handed it, so
          // the restores that failed before it no longer count.
          if (
            session.restoreAttemptId === fence.attemptId &&
            input.restoredRevision !== null &&
            input.restoredRevision === restoreBaseRevision(session)
          ) {
            await tx
              .update(sessions)
              .set(RESTORE_FAILURES_CLEARED)
              .where(eq(sessions.id, session.id));
          }
          // Only a resume from `paused` waits on this report; a fresh or a
          // stopped-resume claim is already active.
          if (session.admissionState !== "resuming") {
            return { outcome: "ok", activated: false };
          }
          // A draining attempt takes no input, so it cannot carry the
          // session on; its exit settles the resume instead.
          if (fenced.attempt.state === "draining") {
            return { outcome: "ok", activated: false };
          }
          if (!leaseHeld(fenced.attempt, await dbNow(tx))) {
            return { outcome: "lease_expired" };
          }
          if (
            !hasRestorePoint(session) ||
            session.checkpointRevision !== input.restoredRevision
          ) {
            await failResume(tx, {
              sessionId: session.id,
              error: {
                code: "CHECKPOINT_UNAVAILABLE",
                message: `the worker restored checkpoint revision ${input.restoredRevision ?? "none"}, but the session was resumed onto ${session.checkpointRevision ?? "none"}${session.checkpointPendingReason === null ? "" : ` (${session.checkpointPendingReason})`}`,
              },
              now,
            });
            return { outcome: "restore_mismatch" };
          }
          await completeResume(tx, session, now);
          return { outcome: "ok", activated: true };
        })();
        // Told only of a restore the session goes on from: one refused as
        // the wrong revision fails the resume instead.
        if (
          result.outcome === "ok" &&
          input.unrestoredPaths !== undefined &&
          input.unrestoredPaths.count > 0 &&
          input.restoredRevision !== null
        ) {
          await recordUnrestoredPaths(tx, {
            sessionId: session.id,
            attemptId: fence.attemptId,
            restoredRevision: input.restoredRevision,
            unrestored: input.unrestoredPaths,
            now,
          });
        }
        return result;
      });
    },

    failResumeAtomic(input: FailResumeInput): Promise<FailResumeResult> {
      const { fence, now } = input;
      return db.transaction(async (tx) => {
        const fenced = await acquireFence(tx, fence);
        if (fenced.outcome !== "ok") return fenced;
        const { session } = fenced;
        // The verdict was reached outside this transaction; it holds only
        // while the session is still resuming onto the pointer it judged.
        if (
          session.admissionState !== "resuming" ||
          session.checkpointRevision !== input.pointerRevision
        ) {
          return { outcome: "ok", failed: false };
        }
        await failResume(tx, {
          sessionId: session.id,
          error: input.error,
          now,
        });
        return { outcome: "ok", failed: true };
      });
    },

    async confirmExecutionGoneAtomic(
      input: ConfirmExecutionGoneInput,
    ): Promise<ConfirmExecutionGoneResult> {
      const { executionId, incarnation, now } = input;
      const controlResults: ControlResultEvent[] = [];
      const transaction = db.transaction(async (tx) => {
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
            (launch.nonceHash
              ? launchNonceFingerprint(launch.nonceHash)
              : null) !== incarnation.nonceFingerprint ||
            (incarnation.claimed !== undefined &&
              (launch.claimedAttemptId !== null) !== incarnation.claimed))
        ) {
          // Judged under the row lock a create's credential issue and a
          // claim both take, so the caller's resource either is still the
          // launch's incarnation here or has been succeeded by one it never
          // saw — whose binding is not the caller's to end.
          return {
            sessionReleased: false,
            slotReleased: false,
            superseded: true,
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
              deferred: true,
              sessionReleased: false,
              slotReleased: false,
            };
          }
        }
        // Every path takes its locks in the same order — launch, session,
        // attempt, execution — so a heartbeat and an exit observation that
        // overlap queue up instead of deadlocking each other.
        const [found] = await tx
          .select()
          .from(sessions)
          .where(eq(sessions.executionId, executionId))
          .limit(1)
          .for("update");
        // Before the slot and the binding go back: a worker that said it
        // lost its lease is judged only once that lease has run out too.
        const ownership = await ownershipLoss(tx, {
          executionId,
          sessionId: found?.id ?? null,
          said: input.endReason === WORKER_LEASE_LOST_END_REASON,
        });
        if (ownership === "waiting") {
          return {
            leasePending: true,
            sessionReleased: false,
            slotReleased: false,
          };
        }
        // One slot returns per launch, however many times the exit is seen.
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
        // Before anything below ends the attempt and moves the epoch it
        // judges by; re-read after, since it may have moved the pointer.
        const crashParked =
          found !== undefined &&
          (await parkOnApprovalCheckpoint(tx, {
            session: found,
            executionId,
            now,
          }));
        const [session] = crashParked
          ? await tx
              .select()
              .from(sessions)
              .where(eq(sessions.id, found.id))
              .limit(1)
          : [found];
        const [observed] = await tx
          .update(executions)
          .set({
            observedState: "terminated",
            desiredState: "terminated",
            observedAt: sql`GREATEST(${executions.observedAt}, ${now})`,
          })
          .where(eq(executions.id, executionId))
          .returning({ observedAt: executions.observedAt });
        await tx.delete(workers).where(eq(workers.podId, executionId));

        if (!session) {
          return { sessionReleased: false, slotReleased: slot.length === 1 };
        }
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

        // A worker that gave its lease up by itself wrote nothing after it,
        // and its lease has run out: its turn failed, and the session goes
        // on from its last checkpoint. Nothing runs the turn again; what it
        // did after that checkpoint is for a person to check.
        const lostTurns =
          ownership === "lost"
            ? await tx
                .update(turns)
                .set({
                  status: "failed",
                  endedAt: now,
                  terminalReason: WORKER_OWNERSHIP_LOST_REASON,
                })
                .where(
                  and(
                    eq(turns.sessionId, session.id),
                    inArray(turns.status, OPEN_TURN_STATUSES),
                  ),
                )
                .returning({ id: turns.id, sequence: turns.sequence })
            : [];
        for (const turn of lostTurns) {
          controlResults.push(
            ...(await settleTurnInterrupts(tx, {
              sessionId: session.id,
              turnRowId: turn.id,
              turnSequence: turn.sequence,
              terminal: "failed",
              terminalReason: WORKER_OWNERSHIP_LOST_REASON,
              at: now,
            })),
          );
          // The turn left no state to push.
          await settleTurnPushIntents(tx, {
            turnRowId: turn.id,
            completedRevision: null,
          });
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
                sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
                inArray(
                  sql`${receipts.targetRef}->>'turn_id'`,
                  lostTurns.map((turn) => String(turn.sequence)),
                ),
              ),
            );
        }
        // Any other turn that was handed to the execution and never finalized has no
        // knowable result now that the execution is gone. Saying nothing
        // would leave it looking like work in progress, so it is recorded as
        // unknown here and its input stays on the queue until an operator
        // decides. The judgement lives in the same transaction
        // that removes the binding.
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
              eq(turns.sessionId, session.id),
              inArray(turns.status, OPEN_TURN_STATUSES),
            ),
          )
          .returning({ id: turns.id, sequence: turns.sequence });
        for (const turn of unresolved) {
          controlResults.push(
            ...(await settleTurnInterrupts(tx, {
              sessionId: session.id,
              turnRowId: turn.id,
              turnSequence: turn.sequence,
              terminal: "outcome_unknown",
              terminalReason: "execution_gone",
              at: now,
            })),
          );
        }
        // Each thread's failure line is the Slack role's to post.
        if (lostTurns.length + unresolved.length > 0) {
          await wakeSlack(tx, "turn_ended");
        }
        // Requests the gone worker raised can never be answered by it; left
        // open they would keep the session reporting pending input forever.
        // A parked one was never the worker's to answer: it stays open.
        const closedRequests = await closeWorkerRequests(tx, session.id, now);
        await abandonUndeliveredAnswers(tx, session.id, now);
        await abandonUndeliveredParked(tx, session.id, now);
        await recordLostInputWait(tx, {
          sessionId: session.id,
          closed: closedRequests,
          now,
        });
        for (const turn of unresolved) {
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
                sql`${receipts.targetRef}->>'session_id' = ${session.id}`,
                sql`${receipts.targetRef}->>'turn_id' = ${String(turn.sequence)}`,
              ),
            );
        }

        // A session that asked for this kill (terminate, execution
        // revocation) lands in `stopped`. A turn the kill left unresolved
        // still holds it for a recovery decision, as after any other exit,
        // but its status says stopped: the operator asked for the stop, the
        // session did not fail. A session an operator already closed stays
        // closed: the unknown turn is recorded above, but nothing reopens
        // the session.
        const stopping = session.admissionState === "stopping";
        const unresolvedStatus = stopping ? "stopped" : "failed";
        const closed = session.admissionState === "closed";
        // A pause completes only here, on the observed absence, and only onto
        // a checkpoint that covers every turn that ran. One that cannot has
        // lost the only attempt that could still have committed it
        // the pause fails and the session is active again, as after any lost
        // worker, so a new one restores the last trusted checkpoint for the
        // queued input — unless that checkpoint leaves a turn behind, which
        // the context check below hands to an operator. A blocking pending reason (a dropped mirror batch, or
        // one this build does not know) cannot be carried on from, so that
        // one goes to an operator instead, as a cancel would.
        // A close drains and settles the same way, into closed.
        const drain = drainOf(session.admissionState);
        const pauseBlockedBy =
          drain !== undefined && unresolved.length === 0
            ? await drainBlocker(tx, session)
            : undefined;
        const drained = pauseBlockedBy === null;
        const paused = drained && drain?.settlesInto === "paused";
        const closedNow = drained && drain?.settlesInto === "closed";
        const pauseFailed =
          pauseBlockedBy !== undefined && pauseBlockedBy !== null;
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
        const contextLost = coverage !== null && contextGap(session, coverage);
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
                  and(
                    eq(turns.sessionId, session.id),
                    eq(turns.status, "queued"),
                  ),
                );
        const lostInto =
          waiting === undefined
            ? null
            : waiting.queued > 0
              ? ("queued" as const)
              : ("idle" as const);
        await tx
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
              : unresolved.length > 0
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
                    : closedNow
                      ? {
                          status: "stopped" as const,
                          admissionState: "closed" as const,
                        }
                      : pauseFailed
                        ? pauseFailedInto === "active"
                          ? { admissionState: "active" as const }
                          : {
                              status: "failed" as const,
                              admissionState: "recovery_required" as const,
                            }
                        : {}),
          })
          .where(eq(sessions.id, session.id));
        // The run ended with nothing left unknown: idle between turns,
        // paused or closed. A pause or close of a session with no run has
        // nothing running to stop, and its last run already queued this.
        if (
          unresolved.length === 0 &&
          !stopping &&
          (paused ||
            closedNow ||
            closed ||
            (session.admissionState === "active" && session.status === "idle"))
        ) {
          await queueAchievementJudgment(tx, session.id, { trigger: "idle" });
        }
        const startupOutcome =
          failedStartup === null
            ? null
            : await recordStartupFailure(tx, {
                session,
                attemptId: failedStartup,
                now,
              });
        if (resumeFailed && unresolved.length === 0) {
          await failResume(tx, {
            sessionId: session.id,
            error: {
              code: "RECOVERY_REQUIRED",
              message:
                resumeUnsupported ??
                `${RESUME_LAUNCH_LIMIT} executions restoring the checkpoint ended before any reported ready`,
            },
            now,
          });
        }
        // Stamped no earlier than the observation it rests on.
        const observedAt =
          observed?.observedAt && observed.observedAt > now
            ? observed.observedAt
            : now;
        if (paused) {
          await tx
            .update(receipts)
            .set({
              status: "succeeded",
              error: null,
              result: await pauseReceiptResult(tx, session),
              updatedAt: observedAt,
            })
            .where(openPauseReceipt(session.id));
        } else if (pauseFailed) {
          await tx
            .update(receipts)
            .set({
              status: "failed",
              error: {
                code:
                  pauseFailedInto === "active"
                    ? "CHECKPOINT_UNAVAILABLE"
                    : "RECOVERY_REQUIRED",
                message: `the execution ended before the ${drain?.operation} could commit (${pauseBlockedBy})`,
              },
              updatedAt: observedAt,
            })
            .where(openDrainReceipt(session.id));
        }
        // Every admission this exit settles is a status change the event
        // stream has to carry, or a client following it stays at stopping,
        // pausing or wherever the unknown turn left it. Written in
        // the transaction that settles the kill and pause receipts, so the
        // stream never reports stopped under an open terminate.
        const settledInto = closed
          ? null
          : unresolved.length > 0
            ? "recovery_required"
            : stopping
              ? "stopped"
              : drained
                ? (drain?.settlesInto ?? null)
                : pauseFailed
                  ? pauseFailedInto
                  : null;
        if (settledInto !== null) {
          await recordStatus(tx, {
            sessionId: session.id,
            phase:
              settledInto === "recovery_required"
                ? // A failed pause has no unresolved turn and is not stopping.
                  unresolved.length > 0
                  ? unresolvedStatus
                  : "failed"
                : settledInto === "stopped" || settledInto === "closed"
                  ? "stopped"
                  : // A park settles paused with its requests still open.
                    publicStatus(
                      session.status,
                      await awaitingInputAt(tx, session.id, await dbNow(tx)),
                    ),
            extra: {
              admission_state: settledInto,
              ...(pauseFailed
                ? {
                    [drain?.operation === "close"
                      ? "close_failed"
                      : "pause_failed"]: pauseBlockedBy,
                  }
                : {}),
            },
            turnRowId: null,
            now: observedAt,
          });
        }
        // A lost turn under an admission this exit does not settle: the
        // stream says why the turn ended and that the session stays.
        if (lostInto !== null && settledInto === null) {
          await recordStatus(tx, {
            sessionId: session.id,
            phase: lostInto,
            extra: {
              admission_state: session.admissionState,
              code: "WORKER_OWNERSHIP_LOST",
              message: WORKER_OWNERSHIP_LOST_MESSAGE,
              failed_turn_count: lostTurns.length,
            },
            turnRowId: null,
            now: observedAt,
          });
        }
        // Answers that came while the park was still draining could not
        // carry it on then; with the asker gone, the session can.
        if (!closed && !closedNow && unresolved.length === 0) {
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
        if (closedNow) {
          const [open] = await tx
            .select({ id: receipts.id, acceptedAt: receipts.createdAt })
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
            await recordDrainedTaskClose(tx, session, open.id);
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
        // A close with nothing to drain closed the session at once and
        // waited only on this absence.
        if (closed) {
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
        // After the pause's own outcome, so the stream ends on where the
        // session actually is.
        if (contextLost) {
          await raiseContextGap(tx, {
            session,
            coverage,
            detectedAt: "execution_gone",
            now: observedAt,
          });
        }
        if (drain !== undefined && unresolved.length > 0) {
          await tx
            .update(receipts)
            .set({
              status: "failed",
              error: {
                code: "RECOVERY_REQUIRED",
                message: `execution ended before the turn the ${drain.operation} was draining was finalized`,
              },
              updatedAt: observedAt,
            })
            .where(openDrainReceipt(session.id));
        }
        // The terminate receipt, and an execution revocation's
        // succeeds only here, on the observed absence;
        // one that already went `unknown` past its deadline is upgraded. The
        // turn it names is the earliest still unknown, whether it became so
        // just now or in an earlier exit the session is still recovering from.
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
          controlResults.push({
            acceptedAt: settled.acceptedAt,
            controlId: settled.controlId,
            effectiveAt: now,
            operation: "terminate",
            outcome: "succeeded",
            reasonCode: "execution_gone",
            sessionId: session.id,
          });
        }

        // Re-signal only when nothing is left unresolved: an unknown turn
        // must not be re-run by the next claim.
        const [queuedRow] = await tx
          .select({ queued: count() })
          .from(turns)
          .where(
            and(eq(turns.sessionId, session.id), eq(turns.status, "queued")),
          );
        const queued = queuedRow?.queued ?? 0;
        if (
          unresolved.length === 0 &&
          ((queued > 0 &&
            activeNow &&
            !contextLost &&
            startupOutcome !== "recovery_required") ||
            (session.admissionState === "resuming" && !resumeFailed))
        ) {
          await tx
            .insert(unassignedSessions)
            .values({
              sessionId: session.id,
              signaledAt: now,
              partition: session.partition,
            })
            .onConflictDoNothing({ target: unassignedSessions.sessionId });
        }
        return { sessionReleased: true, slotReleased: slot.length === 1 };
      }) as Promise<ConfirmExecutionGoneResult>;
      return transaction.then((result) => {
        for (const controlResult of controlResults) {
          logControlResult(options.logger, controlResult);
        }
        return result;
      });
    },
  };
}
