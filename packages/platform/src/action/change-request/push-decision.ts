import type {
  ApiErrorCode,
  Principal,
  ReceiptActor,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  receiptActorOf,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";

export type PushActor = {
  /** Who asks the authorization policy, as every other session entry does. */
  caller: Caller;
  principal: Principal;
  ownerId: string;
  /**
   * The agent's GitHub tool call this acts for: its request id, which the
   * call's start record names too. Absent on the session API.
   */
  toolCallRequestId?: string;
};

const DECIDER_KINDS: ReadonlySet<Principal["kind"]> = new Set([
  "user",
  "api_key",
]);

/**
 * What a receipt names of who acted: the actor, and for an agent's GitHub
 * tool call its request id, so the call's start record and this receipt read
 * as one request. A caller assembled outside the API middleware may carry no
 * recorded actor.
 */
export function receiptBy(actor: PushActor): {
  actor: ReceiptActor;
  requestId?: string;
} {
  const { toolCallRequestId } = actor;
  return {
    actor: receiptActorOf(actor.caller) ?? {
      principal: { kind: actor.principal.kind, id: actor.principal.id },
      actor_user_id: null,
      agent_id: null,
    },
    ...(toolCallRequestId === undefined
      ? {}
      : { requestId: toolCallRequestId }),
  };
}

/**
 * The one judgement of everything a caller writes to GitHub through a
 * session. github-writes.test.ts fails for a write that does not ask it.
 */
export const requireGitHubWrite = (
  authorization: AuthorizationPolicy,
  actor: PushActor,
  sessionId: string,
): Promise<void> =>
  requirePermitted(authorization, actor.caller, "session.submit", {
    kind: "session",
    id: sessionId,
    github_write: true,
  });

/**
 * The answer to a write GitHub did not take. Always of the retry case that
 * says so: the same request again answers from its receipt, not from GitHub.
 * `cause` is never sent: `toolErrorOf` reads from it what GitHub said.
 */
export function githubWriteNotTaken(
  code: ApiErrorCode,
  message: string,
  details: object | null,
  cause?: unknown,
): SessionServiceError {
  const error = new SessionServiceError(
    code,
    message,
    undefined,
    details,
    "github_write_not_taken",
  );
  error.cause = cause;
  return error;
}

/**
 * Who may open a pull request from a push: a credential holding
 * sessions:approve that is an API key or a signed-in user.
 */
export function mayDecidePush(
  principal: Principal,
): "missing_scope" | "unverified_principal" | null {
  if (!(principal.scopes as readonly string[]).includes("sessions:approve")) {
    return "missing_scope";
  }
  return DECIDER_KINDS.has(principal.kind) ? null : "unverified_principal";
}
