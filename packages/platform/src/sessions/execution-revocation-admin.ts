import type {
  AdminRestoreSessionExecutionResponse,
  AdminRevokeSessionExecutionResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  ExecutionRevocationAdminStore,
  ExecutionRevocationInput,
} from "./ports/execution-revocation-admin.ts";

/**
 * A workspace owner's revocation of a session's execution Grant, the
 * operator's grants command behind the API.
 */
export function createExecutionRevocationAdminService(deps: {
  authorization: AuthorizationPolicy;
  store: ExecutionRevocationAdminStore;
  now?: () => Date;
}) {
  const { authorization, store } = deps;
  const now = deps.now ?? (() => new Date());

  // The one place its reach is judged: a signed-in manager (an API key holds
  // no role), on any session of the workspace by its id, whatever its share
  // or private channel. Stopping the run opens nothing of the session, and
  // nothing here lists or finds one.
  async function inputFor(
    caller: Caller,
    sessionId: string,
    reason: string,
  ): Promise<ExecutionRevocationInput> {
    await requirePermitted(authorization, caller, "session.execution_revoke", {
      kind: "workspace",
      id: caller.ownerId,
    });
    return {
      workspaceId: caller.ownerId,
      sessionId: sessionId.toLowerCase(),
      reason,
      now: now(),
    };
  }

  return {
    async revoke(
      caller: Caller,
      sessionId: string,
      reason: string,
    ): Promise<AdminRevokeSessionExecutionResponse> {
      const input = await inputFor(caller, sessionId, reason);
      const result = await store.revoke(input);
      switch (result.outcome) {
        case "revoked":
          return {
            session_id: input.sessionId,
            state: "revoked",
            revoked_at: result.revokedAt.toISOString(),
            receipt_id: result.receiptId,
            receipt_status: result.receiptStatus,
          };
        case "already_revoked":
          return {
            session_id: input.sessionId,
            state: "revoked",
            revoked_at: result.revokedAt.toISOString(),
            receipt_id: null,
            receipt_status: null,
          };
        case "not_found":
          throw NOT_FOUND();
        case "closed":
          throw new SessionServiceError("SESSION_CLOSED", "Session is closed");
        case "unsupported":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "This session runs on a legacy binding with no way to stop it",
            undefined,
            { reason_code: "legacy_binding" },
          );
      }
    },

    async restore(
      caller: Caller,
      sessionId: string,
      reason: string,
    ): Promise<AdminRestoreSessionExecutionResponse> {
      const input = await inputFor(caller, sessionId, reason);
      const result = await store.restore(input);
      switch (result.outcome) {
        case "restored":
        case "not_revoked":
          return { session_id: input.sessionId, state: result.outcome };
        case "not_found":
          throw NOT_FOUND();
        case "operator_revoked":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "The server's operator revoked this session; only the operator can restore it",
            undefined,
            { reason_code: "operator_revoked" },
          );
        case "execution_unconfirmed":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "The revoked execution has not been seen gone yet",
            undefined,
            {
              reason_code: "execution_unconfirmed",
              execution_id: result.executionId,
            },
          );
      }
    },
  };
}

export type ExecutionRevocationAdminService = ReturnType<
  typeof createExecutionRevocationAdminService
>;
