// The session worker's lane of the ingest listener: a session credential,
// its attempt's fence, and the turns that attempt was handed. It knows
// nothing of the conversation runtime's lane, and the listener never asks
// it about a runtime's bearer.

import type {
  AttemptAuthenticator,
  Clock,
  EngineOwner,
  IngestAttempt,
  IngestGrant,
  IngestRefusal,
  SpanIdentity,
  TurnTraceDirectory,
} from "./ports.ts";

export function attemptIdentity(attempt: IngestAttempt): SpanIdentity {
  return {
    span: {
      "werft.session_id": attempt.sessionId,
      "session.id": attempt.sessionId,
      "gen_ai.conversation.id": attempt.sessionId,
      "werft.attempt_id": attempt.attemptId,
      ...(attempt.workspaceId === undefined
        ? {}
        : { "werft.workspace_id": attempt.workspaceId }),
    },
    resource: {
      "service.name": "werft-worker",
      "service.instance.id": attempt.executionId,
      "werft.execution_id": attempt.executionId,
      "werft.execution_generation": attempt.executionGeneration,
    },
  };
}

const attemptEngine = (attempt: IngestAttempt): EngineOwner => ({
  ids: {
    "werft.session_id": attempt.sessionId,
    "session.id": attempt.sessionId,
    "gen_ai.conversation.id": attempt.sessionId,
    ...(attempt.workspaceId && { "werft.workspace_id": attempt.workspaceId }),
    ...(attempt.agentId && { "werft.agent_id": attempt.agentId }),
  },
  place: { kind: "session", id: attempt.sessionId },
});

/**
 * The credential and fence as they stand now; a lost attempt's spans are
 * taken, marked fenced, for `graceMs` after it lost the session.
 */
export function attemptLane(deps: {
  readonly authenticator: AttemptAuthenticator;
  readonly turns: TurnTraceDirectory;
  readonly clock: Clock;
  readonly graceMs: number;
}): (token: string) => Promise<IngestGrant | IngestRefusal> {
  return async (token) => {
    const attempt = await deps.authenticator.authenticate(token);
    if (attempt === null) {
      return {
        status: 401,
        code: "UNAUTHORIZED",
        message: "The credential is unknown or expired",
      };
    }
    let fenced = false;
    if (attempt.fence.state === "lost") {
      const lostForMs = deps.clock.now() - attempt.fence.lostAt.getTime();
      if (lostForMs > deps.graceMs) {
        return {
          status: 409,
          code: "REQUEST_STALE",
          message: "The attempt no longer owns its session",
        };
      }
      fenced = true;
    }
    return {
      rateKey: attempt.attemptId,
      traceIds: () => deps.turns.traceIdsOf(attempt),
      identity: attemptIdentity(attempt),
      engine: attemptEngine(attempt),
      fenced,
      ownProcess: false,
    };
  };
}
