import type { ApiErrorCode, SessionEventPayload } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type ReleaseInput,
  WORKER_LEASE_LOST_END_REASON,
} from "@werft-ai/platform";
import {
  isRestoreRefusedReason,
  isUnsupportedFeaturesReason,
  type RestoreRefusalCode,
  readRemoteBaseRefusal,
} from "@werft-ai/runtime-core";
import { INPUT_RECEIPT_OPERATIONS } from "../control-shared.ts";
import type { sessions, workerLaunches } from "../schema.ts";
import { RESUME } from "./drain.ts";

/**
 * What a reader is told of work that could not start: the kind and one fixed
 * sentence, whoever reads it. What the backend, the checkpoint or the worker
 * said goes to the server log, never here. Applied where a receipt or an event
 * is written and again where it is read, so a row of an earlier build says
 * the same without being changed.
 */
const START_FAILURES = {
  LAUNCH_FAILED:
    "The work environment did not start after several tries, so nothing ran. The server log has the reason. Ask an owner to look, then try again.",
  CATALOG_MISMATCH:
    "The session's model connection, model, repository or engine version is not available on this installation any more, so nothing ran. Once an owner makes it available again in the settings, try again.",
  CHECKPOINT_UNAVAILABLE:
    "The session could not be resumed from its checkpoint. The server log has the details. Ask an owner to look, or go on without the checkpoint.",
  RECOVERY_REQUIRED:
    "The session could not be resumed: no worker got ready to take it on. The server log has the details. Ask an owner to look, then decide how it goes on.",
} as const satisfies Partial<Record<ApiErrorCode, string>>;

/** Resume errors that are not a failed start, and say so in fixed words. */
export const CONTEXT_GAP_RECEIPT_ERROR = {
  code: "RECOVERY_REQUIRED",
  message:
    "The checkpoint does not cover the last turn that ran; an operator decides how to go on",
} as const;
export const LOST_CHECKPOINT_RECEIPT_ERROR = {
  code: "RECOVERY_REQUIRED",
  message:
    "the object store lost the session's checkpoints; an operator recovery decision is required",
} as const;
const OTHER_RESUME_ERRORS: readonly unknown[] = [
  CONTEXT_GAP_RECEIPT_ERROR.message,
  LOST_CHECKPOINT_RECEIPT_ERROR.message,
];

type StartFailureCode = keyof typeof START_FAILURES;

const isStartFailure = (code: unknown): code is StartFailureCode =>
  typeof code === "string" && Object.hasOwn(START_FAILURES, code);

export function startFailure<Code extends StartFailureCode>(code: Code) {
  return { code, message: START_FAILURES[code] };
}

/** What stopped a start, for the server's operator. */
export function logStartFailure(
  logger: StructuredLogger | undefined,
  /** The attempt, or a launch no attempt claimed. */
  start:
    | Pick<ReleaseInput["fence"], "sessionId" | "attemptId">
    | Pick<
        typeof workerLaunches.$inferSelect,
        "sessionId" | "executionId" | "launchAttempts"
      >,
  detail: string,
): void {
  logger?.warn("Session could not be started", {
    event: "session.start_failed",
    session_id: start.sessionId,
    ...("attemptId" in start
      ? { attempt_id: start.attemptId }
      : {
          execution_id: start.executionId,
          launch_attempts: start.launchAttempts + 1,
        }),
    detail,
  });
}

/** The same of a worker that released before it was ready, but for a drain. */
export function logCutStartup(
  logger: StructuredLogger | undefined,
  session: Pick<
    typeof sessions.$inferSelect,
    "admissionState" | "restoreAttemptId"
  >,
  { fence, drained, reason }: ReleaseInput,
): void {
  const starting =
    session.admissionState === "resuming" ||
    session.restoreAttemptId === fence.attemptId;
  if (starting && !drained) logStartFailure(logger, fence, reason);
}

/** A failed resume's error: another code than a failed start's stays. */
export function resumeErrorShown<E>(error: E): E {
  const { code, message } = (error ?? {}) as Record<string, unknown>;
  return isStartFailure(code) && !OTHER_RESUME_ERRORS.includes(message)
    ? { ...error, message: START_FAILURES[code] }
    : error;
}

/** A receipt's `error` as a reader is given it. */
export function receiptErrorShown(row: {
  readonly operation: string;
  readonly error: unknown;
}): unknown {
  if (row.operation === RESUME) return resumeErrorShown(row.error);
  const { code } = (row.error ?? {}) as Record<string, unknown>;
  return INPUT_RECEIPT_OPERATIONS.includes(row.operation) &&
    (code === "LAUNCH_FAILED" || code === "CATALOG_MISMATCH")
    ? { ...(row.error as object), message: START_FAILURES[code] }
    : row.error;
}

const REFUSED_RESTORES = {
  CHECKPOINT_DAMAGED: "checkpoint_damaged",
  CHECKPOINT_UNAVAILABLE: "checkpoint_unavailable",
  INCOMPATIBLE_CHECKPOINT: "incompatible_checkpoint",
  REMOTE_BASE_REFUSED: "remote_base_refused",
} as const satisfies Record<RestoreRefusalCode, string>;
const STARTUP_REASONS: readonly string[] = [
  ...Object.values(REFUSED_RESTORES),
  WORKER_LEASE_LOST_END_REASON,
  "execution_gone",
  "lease_expired",
  "requester_disabled",
  "runtime_retired",
  "unsupported_features",
  "worker_outdated",
];

/**
 * Why a worker ended before it was ready, as a word: the one it ended with
 * when that is one of Werft's, otherwise only that it ended.
 */
export function startupReasonShown(reason: string): string {
  if (STARTUP_REASONS.includes(reason)) return reason;
  if (isUnsupportedFeaturesReason(reason)) return "unsupported_features";
  if (readRemoteBaseRefusal(reason))
    return REFUSED_RESTORES.REMOTE_BASE_REFUSED;
  for (const [code, word] of Object.entries(REFUSED_RESTORES)) {
    if (isRestoreRefusedReason(code as RestoreRefusalCode, reason)) return word;
  }
  return "worker_failed";
}

const STARTUP_SUBTYPES: readonly unknown[] = [
  "checkpoint_restore_failed",
  "startup_failed",
];

/** An event's payload as a reader is given it. */
export function startFailureEventShown(
  payload: SessionEventPayload,
): SessionEventPayload {
  if (payload.event === "system") {
    if (!STARTUP_SUBTYPES.includes(payload.data.subtype)) return payload;
    const { detail: _, reason, ...told } = payload.data;
    return {
      event: "system",
      data: {
        ...told,
        reason: typeof reason === "string" ? startupReasonShown(reason) : null,
      },
    };
  }
  if (payload.event !== "status") return payload;
  const { code, resume_failed } = payload.data;
  const launch = code === "LAUNCH_FAILED" || code === "CATALOG_MISMATCH";
  if (!launch && resume_failed === undefined) return payload;
  return {
    event: "status",
    data: {
      ...payload.data,
      ...(launch && { message: START_FAILURES[code] }),
      ...(resume_failed !== undefined && {
        resume_failed: resumeErrorShown(resume_failed),
      }),
    },
  };
}
