import {
  type AdmissionState,
  type ApiErrorCode,
  MESSAGE_MAX_BYTES,
  TURN_AGENT_DELETED_REASON,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  ADMIN_TERMINATED,
  agentPrivateError,
  callerLimitedMessage,
  EXECUTION_REVOKED,
  NOT_FOUND,
  SESSION_VIEW_ONLY,
  SessionServiceError,
  WORKSPACE_RECLAIMING,
} from "../access-control/index.ts";
import type { CallerLimitDimension } from "../access-control/ports/agent-caller-limits-store.ts";
import type { ExtensionRefusal } from "../extensions/index.ts";
import { handedWorkError } from "./handed-work.ts";
import { agentBudgetZeroError, workspaceStoppedError } from "./not-runnable.ts";
import { PLAIN_ORIGIN_WORDS } from "./plain-origin-words.ts";
import type { OriginRefusal } from "./ports/origin-wording.ts";
import type { SessionServiceDeps } from "./session-service-deps.ts";

/** The `reason_code` of a draft that is not what its person was shown. */
export const DRAFT_CHANGED = "draft_changed";

export function extensionRefusalError(
  refusal: ExtensionRefusal,
): SessionServiceError {
  return new SessionServiceError(
    "UNSUPPORTED_CAPABILITY",
    refusal.message,
    undefined,
    { reason_code: refusal.code, bundle: refusal.name },
  );
}

export function selfApproval(error: unknown): boolean {
  return (
    error instanceof SessionServiceError &&
    (error.details as { reason_code?: unknown } | null)?.reason_code ===
      "self_approval"
  );
}

export function idempotencyConflict(): never {
  throw new SessionServiceError(
    "IDEMPOTENCY_CONFLICT",
    "Idempotency-Key was already used with a different payload",
  );
}

// Pausing/paused, resuming and closed each have their own code; stopped
// requires an explicit resume; recovery_required takes only a person's message
// that starts it over.
const ADMISSION_REJECTIONS: Record<
  Exclude<AdmissionState, "active">,
  { code: ApiErrorCode; message: string }
> = {
  pausing: { code: "SESSION_PAUSED", message: "Session is pausing" },
  paused: { code: "SESSION_PAUSED", message: "Session is paused" },
  resuming: { code: "SESSION_RESUMING", message: "Session is resuming" },
  stopping: {
    code: "SESSION_STOPPED",
    message: "Session is stopping; resume it before sending messages",
  },
  stopped: {
    code: "SESSION_STOPPED",
    message: "Session is stopped; resume it before sending messages",
  },
  recovery_required: {
    code: "RECOVERY_REQUIRED",
    message: "Session requires an operator recovery decision",
  },
  closing: { code: "SESSION_CLOSING", message: "Session is closing" },
  closed: { code: "SESSION_CLOSED", message: "Session is closed" },
};

// Resume from a state with nothing to resume: an active session is running
// already, a resuming one is on its way.
export const RESUME_REJECTIONS: Record<
  Exclude<
    AdmissionState,
    "stopped" | "stopping" | "recovery_required" | "paused" | "pausing"
  >,
  [ApiErrorCode, string]
> = {
  active: ["REQUEST_STALE", "Session is already active"],
  resuming: ["SESSION_RESUMING", "Session is already resuming"],
  closing: ["SESSION_CLOSING", "Session is closing"],
  closed: ["SESSION_CLOSED", "Session is closed"],
};

export const PAUSE_REJECTIONS: Record<
  Exclude<AdmissionState, "active">,
  [ApiErrorCode, string]
> = {
  pausing: ["SESSION_PAUSED", "Session is already pausing"],
  paused: ["SESSION_PAUSED", "Session is already paused"],
  resuming: ["SESSION_RESUMING", "Session is resuming"],
  stopping: ["SESSION_STOPPED", "Session is stopping"],
  stopped: ["SESSION_STOPPED", "Session is stopped"],
  recovery_required: [
    "RECOVERY_REQUIRED",
    "Session requires an operator recovery decision",
  ],
  closing: ["SESSION_CLOSING", "Session is closing"],
  closed: ["SESSION_CLOSED", "Session is closed"],
};

// The states a close does not take, each with the step that comes first.
export const CLOSE_REJECTIONS: Record<
  Exclude<
    AdmissionState,
    "active" | "paused" | "stopped" | "recovery_required"
  >,
  [ApiErrorCode, string]
> = {
  pausing: ["SESSION_PAUSED", "Session is pausing; close it once it is paused"],
  resuming: ["SESSION_RESUMING", "Session is resuming"],
  stopping: [
    "SESSION_STOPPED",
    "Session is stopping; close it once the terminate receipt has settled",
  ],
  closing: ["SESSION_CLOSING", "Session is already closing"],
  closed: ["SESSION_CLOSED", "Session is closed"],
};

const storageExhausted = (): SessionServiceError =>
  new SessionServiceError(
    "STORAGE_LIMIT_EXCEEDED",
    "The installation has no storage left for this message",
  );

export const fileUnavailable = (): SessionServiceError =>
  new SessionServiceError(
    "REQUEST_STALE",
    "A file of this message is no longer there to send, or went with another message; attach it again",
    undefined,
    { reason_code: "file_unavailable" },
  );

export function callerLimitedError(
  dimension: CallerLimitDimension,
): SessionServiceError {
  return new SessionServiceError(
    "FORBIDDEN",
    callerLimitedMessage(dimension),
    undefined,
    { reason_code: "caller_limited", dimension },
  );
}

/** 403 as for a stop, but for good: no one turns a deleted agent on again. */
export const agentDeletedError = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The agent of this session was deleted; the session takes no input and cannot go on",
    undefined,
    { reason_code: TURN_AGENT_DELETED_REASON },
  );

/** The session is frozen: its requester was disabled. */
export const requesterInactive = () =>
  new SessionServiceError(
    "FORBIDDEN",
    "The person who asked for this session is disabled; it takes no more input",
    undefined,
    { reason_code: "requester_inactive" },
  );

/** The errors a session write's refusals become, in the host's words. */
export function sessionRefusals(
  deps: Pick<SessionServiceDeps, "originWording">,
) {
  function originWords(refusal: OriginRefusal): string {
    return (deps.originWording ?? ((r) => PLAIN_ORIGIN_WORDS[r]))(refusal);
  }

  function revisionConflict(currentRevision: number): never {
    throw new SessionServiceError(
      "REVISION_CONFLICT",
      `expected_revision does not match the current revision ${currentRevision}`,
    );
  }

  function sessionSourceDeleted(): never {
    throw new SessionServiceError(
      "SOURCE_DELETED",
      originWords("session_source_deleted"),
    );
  }

  // 403 as for a revocation: only turning the channel on again changes it,
  // or, for a stop of the whole workspace, turning the workspace on.
  function sessionEmergencyStopped(
    result: { workspaceStopped?: true; receiptId?: string } = {},
  ): never {
    if (result.workspaceStopped) throw workspaceStoppedError(result.receiptId);
    throw new SessionServiceError(
      "FORBIDDEN",
      originWords("emergency_stopped"),
    );
  }

  function sourceDeleted() {
    return new SessionServiceError(
      "SOURCE_DELETED",
      originWords("source_deleted"),
    );
  }

  function previewRefused() {
    return new SessionServiceError(
      "FORBIDDEN",
      "Only a person who manages this agent, signed in to the console, feeds its preview session",
      undefined,
      { reason_code: "role" },
    );
  }

  // What each refusal a session write answers becomes, whichever write
  // answered it; a write that words one otherwise says so where it is called.
  const REFUSALS = {
    conflict: idempotencyConflict,
    not_found: NOT_FOUND,
    revision_conflict: (result: { currentRevision: number }) =>
      revisionConflict(result.currentRevision),
    admission_conflict: (result: {
      admissionState: AdmissionState;
      currentRevision: number;
    }) =>
      new SessionServiceError(
        "REVISION_CONFLICT",
        `expected_admission_state does not match the current admission ${result.admissionState} (revision ${result.currentRevision})`,
      ),
    rejected: (result: {
      admissionState: Exclude<AdmissionState, "active">;
    }) => {
      const rejection = ADMISSION_REJECTIONS[result.admissionState];
      return new SessionServiceError(rejection.code, rejection.message);
    },
    agent_private: agentPrivateError,
    agent_budget_zero: agentBudgetZeroError,
    caller_limited: (result: { dimension: CallerLimitDimension }) =>
      callerLimitedError(result.dimension),
    preview_refused: previewRefused,
    handed_work: handedWorkError,
    // Only what carries handoffs on meets it, and reads its own record.
    handoff_ended: () =>
      new SessionServiceError(
        "REQUEST_STALE",
        "The handoff this input comes from has moved on since it was read",
        undefined,
        { reason_code: "handoff_ended" },
      ),
    // Only what sends the assistant's drafts meets it.
    draft_changed: () =>
      new SessionServiceError(
        "REQUEST_STALE",
        "What was to be sent, or who reads it there, has changed since it was shown",
        undefined,
        { reason_code: DRAFT_CHANGED },
      ),
    superseded: () =>
      new SessionServiceError(
        "CONTROL_SUPERSEDED",
        "A later turn of the session already goes on from this one",
      ),
    source_edited: () =>
      new SessionServiceError(
        "REQUEST_STALE",
        "The message this turn came from was edited since; send what you need as a new message",
        undefined,
        { reason_code: "source_edited" },
      ),
    writer_unnamed: () =>
      new SessionServiceError(
        "REQUEST_STALE",
        "Nobody is recorded as this turn's writer; send what you need as a new message",
        undefined,
        { reason_code: "writer_unnamed" },
      ),
    checkpoint_unavailable: (result: { reason: string }) =>
      new SessionServiceError(
        "CHECKPOINT_UNAVAILABLE",
        `Session cannot be checkpointed: ${result.reason}`,
      ),
    awaiting_takeover: requesterInactive,
    agent_deleted: agentDeletedError,
    emergency_stopped: sessionEmergencyStopped,
    source_deleted: sessionSourceDeleted,
    actor_inactive: ACTOR_INACTIVE,
    view_only: SESSION_VIEW_ONLY,
    pin_required: () =>
      new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        "This session has no runtime spec pinned on its own model, so it cannot run again; create a new session",
      ),
    storage_exhausted: storageExhausted,
    file_unavailable: fileUnavailable,
    message_too_large: () =>
      new SessionServiceError(
        "PAYLOAD_TOO_LARGE",
        `Message with its files' names exceeds ${MESSAGE_MAX_BYTES} UTF-8 bytes`,
      ),
    unsupported: () =>
      new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        "This session runs on a legacy pod binding that cannot be force-terminated",
      ),
    execution_unconfirmed: () =>
      new SessionServiceError(
        "RECOVERY_REQUIRED",
        "The previous execution has not been confirmed gone; decide once its termination is observed",
      ),
    turn_not_unknown: (result: { turnStatus: string | null }) =>
      result.turnStatus === null
        ? NOT_FOUND()
        : new SessionServiceError(
            "REQUEST_STALE",
            `target_turn_id names a turn whose outcome is ${result.turnStatus}, not unknown`,
          ),
    not_in_recovery: (result: { admissionState: AdmissionState }) =>
      new SessionServiceError(
        "REQUEST_STALE",
        `Session is ${result.admissionState} with nothing to recover; a recovery close applies only to recovery_required, stopping, or a stopped session that cannot be resumed, and start_fresh only to recovery_required or a stopped session that cannot be resumed`,
      ),
    checkpoint_not_covering: () =>
      new SessionServiceError(
        "CHECKPOINT_UNAVAILABLE",
        "No committed checkpoint reaches the target turn, so a resume would lose the confirmed work; abandon or close instead",
      ),
    unknown_turn_left: (result: { turnId: string }) =>
      new SessionServiceError(
        "RECOVERY_REQUIRED",
        `Turn ${result.turnId} has an unknown outcome on a session with a committed checkpoint; abandon or confirm it before starting fresh`,
      ),
    // A claim settles within the pass that took it unless the daemon did not
    // answer; then the next pass settles it.
    workspace_reclaiming: WORKSPACE_RECLAIMING,
    execution_revoked: EXECUTION_REVOKED,
    terminated: ADMIN_TERMINATED,
    not_restore_failed: (result: { admissionState: AdmissionState }) =>
      new SessionServiceError(
        "REQUEST_STALE",
        `Session is ${result.admissionState} and was not stopped by failed checkpoint restores; retry_restore applies only to a recovery_required session whose resume failed or whose RESTORE_FAILED attention reached its limit, reports incompatible_checkpoint, runtime_retired or worker_outdated, or reports an engine that does not support the session's settings`,
      ),
    recovery_required: () =>
      new SessionServiceError(
        "RECOVERY_REQUIRED",
        "The session needs a recovery decision, not a close; end it with a recovery close (decision: close)",
      ),
    budget_exceeded: () =>
      new SessionServiceError(
        "BUDGET_EXCEEDED",
        "The session reached its token limit, so it cannot carry on; it can once an owner raises the limit",
      ),
    pause_committing: () =>
      new SessionServiceError(
        "PAUSE_COMMITTING",
        "The pause has already been committed and is waiting for its execution to end; resume once the session is paused",
      ),
    pending_requests_open: (result: { waitingFor: number }) =>
      new SessionServiceError(
        "PENDING_REQUESTS_OPEN",
        `${result.waitingFor} request(s) of the parked turn are neither answered nor expired; answer them or wait for them to expire`,
      ),
  };
  type Refusal = keyof typeof REFUSALS;

  /** Throws a refusal's error; any other outcome comes back, narrowed. */
  function accepted<R extends { outcome: string }>(
    result: R,
    own: {
      [K in Refusal]?: (
        result: Extract<R, { outcome: K }>,
      ) => SessionServiceError;
    } = {},
  ): Exclude<R, { outcome: Refusal }> {
    if (Object.hasOwn(REFUSALS, result.outcome)) {
      const outcome = result.outcome as Refusal;
      throw (own[outcome] ?? REFUSALS[outcome])(result as never);
    }
    return result as Exclude<R, { outcome: Refusal }>;
  }

  return {
    accepted,
    sessionSourceDeleted,
    sourceDeleted,
  };
}
