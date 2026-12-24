import type {
  AttributionMismatchDetail,
  Principal,
  PushReasonCode,
  PushRefusal,
  PushRequest,
  ReceiptActor,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  receiptActorOf,
  requirePermitted,
  SessionServiceError,
} from "../../access-control/index.ts";
import type { PushSourceResult } from "../../checkpoints/index.ts";
import { idempotencyConflict } from "../../sessions/index.ts";
import {
  type PushWriteResult,
  pushRefusalError,
} from "../ports/push-requests.ts";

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

export interface PushSource {
  readPushSource(sessionId: string): Promise<PushSourceResult>;
  /** One pinned revision, judged whatever the pointer says now. */
  readPushSourceAt(
    sessionId: string,
    revision: number,
  ): Promise<PushSourceResult>;
}

const DECIDER_KINDS: ReadonlySet<Principal["kind"]> = new Set([
  "user",
  "api_key",
]);

/** A caller assembled outside the API middleware may carry no recorded actor. */
export function pushReceiptActor(actor: PushActor): ReceiptActor {
  return (
    receiptActorOf(actor.caller) ?? {
      principal: { kind: actor.principal.kind, id: actor.principal.id },
      actor_user_id: null,
      agent_id: null,
    }
  );
}

/**
 * What a receipt names of who acted: the actor, and for an agent's GitHub
 * tool call its request id, so the call's start record and this receipt read
 * as one request.
 */
export function receiptBy(actor: PushActor): {
  actor: ReceiptActor;
  requestId?: string;
} {
  const { toolCallRequestId } = actor;
  return {
    actor: pushReceiptActor(actor),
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
 * Who may open a pull request from a push: a credential holding
 * sessions:approve that is an API key or a signed-in user.
 */
export function mayDecidePush(
  principal: Principal,
  /** The person the caller was resolved to, if any. */
  actorUserId: string | null = null,
): "missing_scope" | "unverified_principal" | null {
  if (!(principal.scopes as readonly string[]).includes("sessions:approve")) {
    return "missing_scope";
  }
  if (DECIDER_KINDS.has(principal.kind)) return null;
  // A Slack installation decides only as the person its linked account
  // names, whom the policy judges as it would on the web.
  return principal.kind === "installation" && actorUserId !== null
    ? null
    : "unverified_principal";
}

export function refused(
  refusal: PushRefusal,
  receiptId: string | null,
  mismatches?: readonly AttributionMismatchDetail[],
  reason?: string,
  checkpointRevision?: number,
  reasonCode?: PushReasonCode,
): never {
  const { code, message } = pushRefusalError(refusal, reasonCode);
  throw new SessionServiceError(code, message, undefined, {
    refusal,
    ...(reasonCode === undefined ? {} : { reason_code: reasonCode }),
    ...(receiptId === null ? {} : { receipt_id: receiptId }),
    ...(mismatches === undefined ? {} : { mismatches }),
    ...(reason === undefined ? {} : { reason }),
    ...(checkpointRevision === undefined
      ? {}
      : { checkpoint_revision: checkpointRevision }),
  });
}

export function settled(result: PushWriteResult): PushRequest {
  switch (result.outcome) {
    case "conflict":
      return idempotencyConflict();
    case "refused":
      return refused(
        result.refusal,
        result.receiptId,
        undefined,
        result.reason,
      );
    default:
      return result.request;
  }
}
