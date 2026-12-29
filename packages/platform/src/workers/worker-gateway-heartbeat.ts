import {
  type ApiErrorCode,
  type AttemptState,
  EGRESS_TURN_STOPPED_REASON,
  type HeartbeatRequest,
  type HeartbeatResponse,
  WORKSPACE_STOPPED_MESSAGE,
  WORKSPACE_STOPPED_REASON,
  type WorkerScope,
} from "@werft-ai/contracts";
import type { RetryCase } from "@werft-ai/contracts/errors";
import { CodedError } from "@werft-ai/runtime-core";
import type { McpEgressDecision } from "./mcp-egress/mcp-egress.ts";
import type {
  EgressAuthorization,
  FenceRejection,
  TokenRefusal,
  WorkerFence,
  WorkerTokenHash,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";

export type WorkerGatewayStatus = 400 | 401 | 403 | 404 | 409 | 503;

// A heartbeat says the attempt is alive. "allocated" would walk the attempt
// back to the state a claim leaves behind, which reopens the one-shot
// bootstrap replay; the terminal states belong to release and to the
// backend's own observation, not to a self-report.
export const HEARTBEAT_STATES = new Set<AttemptState>([
  "starting",
  "running",
  "draining",
]);

export class WorkerGatewayError extends CodedError<ApiErrorCode> {
  constructor(
    readonly status: WorkerGatewayStatus,
    code: ApiErrorCode,
    message: string,
    readonly receiptId?: string,
    readonly reasonCode?: string,
    // Sent as Retry-After.
    readonly retryAfterSeconds?: number,
    // More of the refusal for the proxy, beside the reason code.
    readonly details?: Readonly<Record<string, string | null>>,
    readonly retryCase?: RetryCase,
  ) {
    super(code, message, { reason: retryCase ?? reasonCode });
  }
}

export function fenceOf(scope: WorkerScope): WorkerFence {
  return {
    sessionId: scope.session_id,
    attemptId: scope.attempt_id,
    leaseEpoch: scope.lease_epoch,
    executionGeneration: scope.execution_generation,
    authRevision: scope.auth_revision,
  };
}

export function rejected(rejection: FenceRejection): never {
  if (rejection.outcome === "lease_expired") {
    throw new WorkerGatewayError(
      409,
      "LEASE_EXPIRED",
      "Lease expired; the attempt must stop writing",
    );
  }
  throw new WorkerGatewayError(
    409,
    "STALE_EPOCH",
    "Another epoch owns this session",
  );
}

/**
 * A 503 with its reason named so the egress proxy answers it as that, not as
 * its authorizer being down. The proxy may ask once more, unless the error
 * table says asking again does not mend the reason.
 */
export function unanswerable(
  message: string,
  reasonCode: string | undefined,
  retryAfterSeconds?: number,
): WorkerGatewayError {
  return new WorkerGatewayError(
    503,
    "BACKEND_UNAVAILABLE",
    message,
    undefined,
    reasonCode,
    retryAfterSeconds,
  );
}

type EgressRefusal = Exclude<EgressAuthorization["outcome"], "ok">;

const NOT_ITS_SESSION = [
  403,
  "FORBIDDEN",
  "The attempt this token belongs to no longer owns its session",
] as const;

const EGRESS_REFUSALS: Record<
  EgressRefusal,
  readonly [WorkerGatewayStatus, ApiErrorCode, string, string?]
> = {
  invalid_token: [
    401,
    "UNAUTHORIZED",
    "Egress token is missing, expired, revoked or for another route",
  ],
  stale_epoch: NOT_ITS_SESSION,
  lease_expired: NOT_ITS_SESSION,
  turn_stopped: [
    403,
    "FORBIDDEN",
    "The turn this token's attempt was running was stopped",
    EGRESS_TURN_STOPPED_REASON,
  ],
  workspace_stopped: [
    403,
    "FORBIDDEN",
    WORKSPACE_STOPPED_MESSAGE,
    WORKSPACE_STOPPED_REASON,
  ],
  closed_to_assistant: [
    403,
    "FORBIDDEN",
    "The assistant's sessions reach no repository and no package registry",
  ],
};

/** What an egress token that stands for nothing now is told. */
export function egressRefusal(outcome: EgressRefusal): WorkerGatewayError {
  const [status, code, message, reasonCode] = EGRESS_REFUSALS[outcome];
  return new WorkerGatewayError(status, code, message, undefined, reasonCode);
}

/** A refused MCP exchange as the egress proxy is told it. */
export function mcpRefused(
  decision: Extract<McpEgressDecision, { kind: "refused" }>,
): WorkerGatewayError {
  return new WorkerGatewayError(
    decision.status,
    decision.code,
    decision.message,
    decision.receiptId,
    decision.reasonCode,
  );
}

const TOKEN_REFUSALS: Record<
  TokenRefusal,
  readonly [WorkerGatewayStatus, ApiErrorCode, string]
> = {
  unauthorized: [
    401,
    "UNAUTHORIZED",
    "Worker token is missing, expired or revoked",
  ],
  bootstrap: [
    403,
    "FORBIDDEN",
    "Bootstrap credentials may only call bootstrapClaim",
  ],
  other_binding: [
    403,
    "FORBIDDEN",
    "Token does not match the requested binding",
  ],
  behind: [
    409,
    "STALE_EPOCH",
    "The request carries an epoch older than the token's binding",
  ],
  ahead: [
    403,
    "FORBIDDEN",
    "The request claims an epoch the token was not issued for",
  ],
};

/** The refusal of a call whose token may not act for the binding it names. */
export function tokenRefused(refusal: TokenRefusal): never {
  const [status, code, message] = TOKEN_REFUSALS[refusal];
  throw new WorkerGatewayError(status, code, message);
}

/**
 * A heartbeat. Its token is judged in the statement that writes it, so the
 * beat takes no connection before then. One that will not be written (no
 * token, or a state a beat may not report) is refused as any other call is:
 * by the token, then the binding, then the request.
 */
export function heartbeatCall(deps: {
  work: Pick<WorkerUnitOfWork, "heartbeatAtomic">;
  hashToken: (token: string) => WorkerTokenHash;
  admit: (token: string | null, request: HeartbeatRequest) => Promise<void>;
  now: () => Date;
  /** Read per beat: the lease an api that is leaving gives is longer. */
  leaseTtlMs: () => number;
  credentialTtlMs: number;
}) {
  return async (
    token: string | null,
    request: HeartbeatRequest,
    gone?: AbortSignal,
  ): Promise<HeartbeatResponse> => {
    if (token === null || !HEARTBEAT_STATES.has(request.attempt_state)) {
      await deps.admit(token, request);
      throw new WorkerGatewayError(
        400,
        "BAD_REQUEST",
        `attempt_state ${request.attempt_state} cannot be reported by a heartbeat`,
      );
    }
    const result = await deps.work.heartbeatAtomic(
      {
        credentialTtlMs: deps.credentialTtlMs,
        tokenHash: deps.hashToken(token),
        fence: fenceOf(request),
        now: deps.now(),
        leaseTtlMs: deps.leaseTtlMs(),
        attemptState: request.attempt_state,
        ...(request.transcript === undefined
          ? {}
          : {
              transcript: {
                persistedAt:
                  request.transcript.persisted_at === null
                    ? null
                    : new Date(request.transcript.persisted_at),
                mirrorError: request.transcript.mirror_error,
              },
            }),
      },
      gone,
    );
    if (result.outcome === "token_refused") tokenRefused(result.refusal);
    if (result.outcome !== "ok") rejected(result);
    return {
      lease_expires_at: result.leaseExpiresAt.toISOString(),
      lease_remaining_ms: result.leaseRemainingMs,
      control_pending: result.controlPending,
    };
  };
}
