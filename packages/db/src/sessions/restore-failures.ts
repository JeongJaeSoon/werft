import {
  type ReplacedBase,
  type SessionAttention,
  type StashLeftOut,
  WORKSPACE_BASE_MISSING_SUBTYPE,
  WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
  WORKSPACE_STASH_NOT_RESTORED_SUBTYPE,
} from "@werft-ai/contracts";
import { admissionBy, launchRetryDelayMs } from "@werft-ai/platform";
import {
  isRestoreRefusedReason,
  isUnsupportedFeaturesReason,
  readRemoteBaseRefusal,
} from "@werft-ai/runtime-core";
import { and, eq, isNull, sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  checkpoints,
  events,
  receipts,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { launchRefusal } from "./launch-gate.ts";
import { hasRestorePoint, restoreBaseRevision } from "./pause-policy.ts";
import { openResumeReceipt } from "./resume-control.ts";
import { recordEvent, recordStatus } from "./session-events.ts";
import { startFailure, startupReasonShown } from "./start-failures.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

type SessionRow = typeof sessions.$inferSelect;

/**
 * Claimed launches an active session may spend on a worker that ends before
 * it is ready for input, as a resume may
 * (RESUME_LAUNCH_LIMIT). One such exit says little — a deploy's SIGTERM, a
 * read damaged in transit — so the next launch waits out the startup backoff
 * (30s, then 60s) and tries again; a startup that keeps failing, whether it
 * restores a checkpoint or clones the repository, is for an operator.
 */
export const RESTORE_FAILURE_LIMIT = 3;

/**
 * A deterministic runtime mismatch cannot succeed on another launch; nor can
 * an engine that lacks a feature the settings need
 * (`isUnsupportedFeaturesReason`), which keeps the worker's reason.
 */
export const INCOMPATIBLE_CHECKPOINT_REASON = "incompatible_checkpoint";

/**
 * Only a retracted worker image restores the checkpoint: it waits for an
 * image that does to be listed, or for start_fresh.
 */
export const RUNTIME_RETIRED_REASON = "runtime_retired";

/** No worker that can take the session on came in the time it waits for one. */
export const WORKER_OUTDATED_REASON = "worker_outdated";

/** Whether failed restores of its checkpoint are what stops the session. */
export const stoppedByRestores = (
  session: Pick<SessionRow, "restoreFailureCount" | "restoreFailureReason">,
): boolean =>
  session.restoreFailureCount >= RESTORE_FAILURE_LIMIT ||
  session.restoreFailureReason === INCOMPATIBLE_CHECKPOINT_REASON ||
  session.restoreFailureReason === RUNTIME_RETIRED_REASON ||
  session.restoreFailureReason === WORKER_OUTDATED_REASON ||
  isUnsupportedFeaturesReason(session.restoreFailureReason ?? "");

/** Leaves room for the worker's error while keeping it one line of a row. */
const REASON_MAX_CHARS = 500;

/** A worker ready for input, or a checkpoint given up: the count starts over. */
export const RESTORE_FAILURES_CLEARED = {
  restoreAttemptId: null,
  restoreFailureCount: 0,
  restoreRetryAt: null,
  restoreFailureReason: null,
  workerWaitSince: null,
} as const;

/**
 * The same for a worker that started, counted so that a refusal after it is
 * told anew. A first worker, which had nothing to restore, counts too.
 */
export const RESTORE_SUCCEEDED = {
  ...RESTORE_FAILURES_CLEARED,
  restoreSuccessCount: sql`${sessions.restoreSuccessCount} + 1`,
} as const;

/**
 * A session with a restore point hands every claim a checkpoint, so its
 * failed startups are failed restores; one without has only the workspace
 * and the engine to start. Judged on the row alone: a checkpoint commits
 * only from a worker that took input, which clears the count.
 */
export function startupFailure(
  session: Pick<
    SessionRow,
    | "checkpointPendingReason"
    | "checkpointRevision"
    | "contextResetCheckpointRevision"
  >,
): "restore" | "startup" {
  return hasRestorePoint(session) ? "restore" : "startup";
}

/**
 * Whether the attempt ended with a refusal that every later launch would
 * repeat: an engine without a feature the settings need.
 */
export async function endedUnsupported(
  tx: Database,
  attemptId: string,
): Promise<boolean> {
  const [attempt] = await tx
    .select({ endReason: attempts.endReason })
    .from(attempts)
    .where(eq(attempts.id, attemptId))
    .limit(1);
  return isUnsupportedFeaturesReason(attempt?.endReason ?? "");
}

/**
 * Counts the `attemptId` that ended before it was ready for input, in the
 * caller's gone transaction and after the session row there has cleared its
 * binding. Below the limit the session stays active and is signalled again
 * as usual, but not launched before its backoff ends. At the limit it waits
 * in recovery_required with its input kept, like a context gap: start_fresh
 * goes on (without the checkpoint, if there is one), close ends the session.
 */
export async function recordStartupFailure(
  tx: Database,
  input: { session: SessionRow; attemptId: string; now: Date },
): Promise<"backing_off" | "recovery_required"> {
  const { session, now } = input;
  const [attempt] = await tx
    .select({ endReason: attempts.endReason })
    .from(attempts)
    .where(eq(attempts.id, input.attemptId))
    .limit(1);
  const endReason = attempt?.endReason ?? "execution_gone";
  const restoring = startupFailure(session) === "restore";
  const incompatible =
    restoring &&
    (endReason === INCOMPATIBLE_CHECKPOINT_REASON ||
      isRestoreRefusedReason("INCOMPATIBLE_CHECKPOINT", endReason));
  const reason = incompatible
    ? INCOMPATIBLE_CHECKPOINT_REASON
    : boundedReason(endReason);
  const failures = session.restoreFailureCount + 1;
  const stopped =
    incompatible ||
    isUnsupportedFeaturesReason(endReason) ||
    failures >= RESTORE_FAILURE_LIMIT;
  const [updated] = await tx
    .update(sessions)
    .set({
      restoreFailureCount: failures,
      restoreFailureReason: reason,
      restoreRetryAt: stopped ? null : fromDbNow(launchRetryDelayMs(failures)),
      ...(stopped
        ? {
            status: "failed" as const,
            ...admissionBy("recovery_required", "worker_gone"),
          }
        : {}),
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id))
    .returning({ retryAt: sessions.restoreRetryAt });
  const failure = {
    type: "system",
    subtype: restoring ? "checkpoint_restore_failed" : "startup_failed",
    ...(restoring
      ? {
          // What the attempt was restoring: a fallback's base when
          // its plan fell back, the pointer otherwise.
          checkpoint_revision:
            session.checkpointRestoreAttemptId === input.attemptId
              ? restoreBaseRevision(session)
              : session.checkpointRevision,
        }
      : {}),
    failures,
    limit: RESTORE_FAILURE_LIMIT,
    reason: startupReasonShown(reason),
    retry_at: updated?.retryAt?.toISOString() ?? null,
  };
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: failure,
    attemptId: input.attemptId,
    turnRowId: null,
    now,
  });
  if (!stopped) return "backing_off";
  await tx
    .delete(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, session.id));
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "failed",
    extra: {
      admission_state: "recovery_required",
      reason: incompatible
        ? INCOMPATIBLE_CHECKPOINT_REASON
        : restoring
          ? "restore_failed"
          : "startup_failed",
    },
    turnRowId: null,
    now,
  });
  return "recovery_required";
}

/**
 * Tells the thread why a session stopped, when it was its repository refusing
 * the fetch its checkpoint needs; once per checkpoint until a restore succeeds.
 */
export async function noticeIfRefused(
  tx: Database,
  notices: SessionThreadNotices,
  sessionId: string,
  outcome: string | null,
): Promise<void> {
  if (outcome !== "recovery_required") return;
  const [session] = await tx
    .select({
      reason: sessions.restoreFailureReason,
      revision: sessions.checkpointRevision,
      restoreSuccessCount: sessions.restoreSuccessCount,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  const refusal = readRemoteBaseRefusal(session?.reason ?? "");
  if (!session || session.revision === null || !refusal) return;
  await notices.enqueueRemoteBaseRefusedNotices(tx, {
    sessionId,
    checkpointRevision: session.revision,
    restoreSuccessCount: session.restoreSuccessCount,
    ...refusal,
  });
}

/**
 * Holds in recovery_required, its input kept, a session no worker of this
 * installation can take on. The caller holds the session's row lock.
 */
export async function holdUnstarted(
  tx: Database,
  input: {
    session: SessionRow;
    reason:
      | typeof INCOMPATIBLE_CHECKPOINT_REASON
      | typeof RUNTIME_RETIRED_REASON
      | typeof WORKER_OUTDATED_REASON;
    now: Date;
  },
): Promise<void> {
  const { session, reason, now } = input;
  const failures = session.restoreFailureCount + 1;
  await tx
    .update(sessions)
    .set({
      restoreFailureCount: failures,
      restoreFailureReason: reason,
      restoreRetryAt: null,
      workerWaitSince: null,
      status: "failed",
      ...admissionBy("recovery_required", "launch_refused"),
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  await tx
    .delete(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, session.id));
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      ...(startupFailure(session) === "restore"
        ? {
            subtype: "checkpoint_restore_failed",
            checkpoint_revision: session.checkpointRevision,
          }
        : { subtype: "startup_failed" }),
      detected_at: "launch",
      failures,
      limit: RESTORE_FAILURE_LIMIT,
      reason,
      retry_at: null,
    },
    turnRowId: null,
    now,
  });
  // A resume from `paused` waits on its receipt, and no worker will ever
  // report on this one: it ends here, as it does when a worker refuses the
  // checkpoint.
  const resumeFailed =
    session.admissionState === "resuming"
      ? startFailure("CHECKPOINT_UNAVAILABLE")
      : null;
  if (resumeFailed !== null) {
    await tx
      .update(receipts)
      .set({ status: "failed", error: resumeFailed, updatedAt: now })
      .where(openResumeReceipt(session.id));
  }
  await recordStatus(tx, {
    sessionId: session.id,
    phase: "failed",
    extra: {
      admission_state: "recovery_required",
      reason,
      ...(resumeFailed === null ? {} : { resume_failed: resumeFailed }),
    },
    turnRowId: null,
    now,
  });
}

/**
 * What a restore refusing the checkpoint as incompatible records, before
 * anything is launched: no launchable worker image can resume it
 * (`runtime_retired` when a retracted one could). Stale when the session
 * left launchable admission, its pointer moved past `checkpointRevision`,
 * or a launch holds a slot for it.
 */
export async function holdIncompatibleBeforeLaunch(
  db: Database,
  notices: SessionThreadNotices,
  input: {
    sessionId: string;
    checkpointRevision: number;
    reason:
      | typeof INCOMPATIBLE_CHECKPOINT_REASON
      | typeof RUNTIME_RETIRED_REASON;
    detail: string;
    now: Date;
  },
): Promise<"held" | "stale"> {
  return transactionWithBindingRetry(db, async (tx) => {
    const [session] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, input.sessionId))
      .limit(1)
      .for("update");
    if (
      session === undefined ||
      (await launchRefusal("holdIncompatible", session)) !== null ||
      // start_fresh keeps the revision and retires the checkpoint instead.
      !hasRestorePoint(session) ||
      session.checkpointRevision !== input.checkpointRevision
    ) {
      return "stale";
    }
    const [open] = await tx
      .select({ executionId: workerLaunches.executionId })
      .from(workerLaunches)
      .where(
        and(
          eq(workerLaunches.sessionId, input.sessionId),
          isNull(workerLaunches.slotReleasedAt),
        ),
      )
      .limit(1);
    if (open !== undefined) return "stale";
    await holdUnstarted(tx, { session, reason: input.reason, now: input.now });
    // An incompatible checkpoint is the session's own state; a retracted
    // image is the installation's doing, which the creator would not see
    // coming.
    if (input.reason === RUNTIME_RETIRED_REASON) {
      await notices.enqueueRuntimeRetiredNotices(tx, {
        sessionId: input.sessionId,
        checkpointRevision: input.checkpointRevision,
      });
    }
    return "held";
  });
}

/**
 * RESTORE_FAILED, or STARTUP_FAILED for a session with nothing to restore,
 * while its startups are failing, backing off or given up on, and while it
 * waits for a worker that can take it on.
 */
export function startupFailedAttention(
  session: Pick<
    SessionRow,
    | "admissionState"
    | "checkpointPendingReason"
    | "checkpointRevision"
    | "contextResetCheckpointRevision"
    | "restoreFailureCount"
    | "restoreFailureReason"
    | "restoreRetryAt"
    | "status"
    | "workerWaitSince"
  >,
): SessionAttention | null {
  const code =
    startupFailure(session) === "startup" ? "STARTUP_FAILED" : "RESTORE_FAILED";
  if (
    session.workerWaitSince !== null &&
    (session.admissionState === "resuming" ||
      (session.admissionState === "active" && session.status !== "idle"))
  ) {
    return {
      code,
      reason: WORKER_OUTDATED_REASON,
      // A worker turned away spends no try, and the field takes no zero.
      failures: Math.max(1, session.restoreFailureCount),
      retry_at: session.restoreRetryAt?.toISOString() ?? null,
    };
  }
  if (
    session.restoreFailureCount === 0 ||
    (session.admissionState !== "active" &&
      session.admissionState !== "recovery_required")
  ) {
    return null;
  }
  const reason = session.restoreFailureReason ?? "execution_gone";
  const shown = {
    reason: startupReasonShown(reason),
    failures: session.restoreFailureCount,
    retry_at: session.restoreRetryAt?.toISOString() ?? null,
  };
  if (code === "STARTUP_FAILED") return { code, ...shown };
  const attachedId = readRemoteBaseRefusal(reason)?.attachedId;
  return {
    code,
    ...shown,
    ...(attachedId === undefined ? {} : { repository_id: attachedId }),
  };
}

/**
 * The timeline lines and thread notices for what a restore left out: the
 * paths .gitignore kept from the checkpoint, and the stash entries it did
 * not carry. Each once per revision brought back: a ready report sent
 * again, or another attempt restoring the same checkpoint, finds the line
 * already there.
 */
export async function recordRestoreLeftOut(
  tx: Database,
  notices: SessionThreadNotices,
  input: {
    sessionId: string;
    attemptId: string;
    /** Null for a workspace brought back alone, which may still be merged. */
    restoredRevision: number | null;
    unrestoredPaths?: { paths: readonly string[]; count: number } | undefined;
    stashLeftOut?: StashLeftOut | undefined;
    replacedBase?: (ReplacedBase & { revision: number }) | undefined;
    now: Date;
  },
): Promise<void> {
  const { sessionId } = input;
  const restoredRevision =
    input.restoredRevision ?? input.replacedBase?.revision;
  if (restoredRevision === undefined) return;
  const at = { ...input, restoredRevision };
  if (input.replacedBase !== undefined) {
    const { revision, ...replacedBase } = input.replacedBase;
    await recordOncePerRevision(
      tx,
      WORKSPACE_BASE_MISSING_SUBTYPE,
      { ...input, restoredRevision: revision },
      replacedBase,
    );
    // The merged files may be edited away: the checkpoint they came from is
    // kept from collection.
    await tx
      .update(checkpoints)
      .set({ contextRetiredAt: input.now })
      .where(
        and(
          eq(checkpoints.sessionId, sessionId),
          eq(checkpoints.revision, revision),
          isNull(checkpoints.contextRetiredAt),
        ),
      );
    await notices.enqueueWorkspaceReplacedNotices(tx, {
      sessionId,
      restoredRevision: revision,
      replacedBase,
    });
  }
  if (input.unrestoredPaths !== undefined && input.unrestoredPaths.count > 0) {
    const unrestored = {
      paths: [...input.unrestoredPaths.paths],
      count: Math.max(
        input.unrestoredPaths.count,
        input.unrestoredPaths.paths.length,
      ),
    };
    await recordOncePerRevision(
      tx,
      WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
      at,
      unrestored,
    );
    await notices.enqueueCheckpointUnrestoredNotices(tx, {
      sessionId,
      restoredRevision,
      unrestored,
    });
  }
  const left = input.stashLeftOut;
  if (left !== undefined && left.ignored + left.overLimit + left.skipped > 0) {
    await recordOncePerRevision(tx, WORKSPACE_STASH_NOT_RESTORED_SUBTYPE, at, {
      ignored: left.ignored,
      over_limit: left.overLimit,
      skipped: left.skipped,
    });
    await notices.enqueueCheckpointStashNotices(tx, {
      sessionId,
      restoredRevision,
      stashLeftOut: left,
    });
  }
}

async function recordOncePerRevision(
  tx: Database,
  subtype: string,
  input: {
    sessionId: string;
    attemptId: string;
    restoredRevision: number;
    now: Date;
  },
  fields: Record<string, unknown>,
): Promise<void> {
  const [told] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.sessionId, input.sessionId),
        eq(events.type, "system"),
        sql`${events.payload}->>'subtype' = ${subtype}`,
        sql`${events.payload}->>'restored_revision' = ${String(input.restoredRevision)}`,
      ),
    )
    .limit(1);
  if (told !== undefined) return;
  // The attempt goes in the payload, as with a fallback: the event's own
  // attempt column numbers the worker's sourced stream.
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype,
      attempt_id: input.attemptId,
      restored_revision: input.restoredRevision,
      ...fields,
    },
    turnRowId: null,
    now: input.now,
  });
}

/** A worker's release reason as the database keeps it: one line, bounded. */
export function boundedReason(reason: string): string {
  const line = reason.split(/[\r\n]/, 1)[0]?.trim() || "execution_gone";
  return line.length <= REASON_MAX_CHARS
    ? line
    : `${line.slice(0, REASON_MAX_CHARS - 1)}…`;
}
