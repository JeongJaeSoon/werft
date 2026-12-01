import {
  ANSWERABLE_PENDING_REQUESTS_MAX,
  answerTextRefusal,
  type ListAnswerablePendingRequestsResponse,
  type ListPendingRequestsResponse,
  type PostSessionAnswerRequest,
  type PostSessionAnswerResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  deciderKeyOf,
  refusedUnlessUndecided,
  requireAllowed,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  idempotencyConflict,
  payloadHash,
  selfApproval,
} from "../sessions/index.ts";
import type {
  PendingRequestOutcome,
  PendingRequestStore,
} from "../sessions/ports/pending-requests.ts";

// Kept apart from the session service so the answer path owns its own
// error vocabulary.
export function createPendingRequestService(deps: {
  authorization: AuthorizationPolicy;
  store: PendingRequestStore;
}) {
  const { authorization, store } = deps;
  // What a screen offers, so nothing is recorded.
  const mayAnswer = (actor: Caller, sessionId: string, requestId?: string) =>
    authorization
      .authorize(
        {
          subject: actor.subject,
          action: "session.approve",
          resource: {
            kind: "session",
            id: sessionId,
            owner_scope: actor.ownerId,
            ...(requestId === undefined
              ? {}
              : { pending_request_id: requestId }),
          },
          request_id: actor.requestId,
        },
        { record: false },
      )
      .then(
        (answer) => answer.outcome === "allow",
        (error: unknown) => refusedUnlessUndecided(error) ?? false,
      );

  return {
    async listPendingRequests(
      actor: Caller,
      sessionId: string,
    ): Promise<ListPendingRequestsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const items = await store.listOpen(actor.ownerId, sessionId);
      if (items === null) {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      // The session's rule stays for clients that read only the list's
      // flag; each request is judged as its answer is, by where its turn was
      // asked, so it can say no where the list says yes.
      const answerable = await mayAnswer(actor, sessionId);
      const each = await Promise.all(
        items.map((request) => mayAnswer(actor, sessionId, request.request_id)),
      );
      return {
        items: items.map((request, index) => ({
          ...request,
          answerable: each[index] === true,
        })),
        answerable,
      };
    },

    /**
     * The open requests of the caller's workspace they may answer, wherever
     * the session is shared: an agent's admin answers a request without
     * seeing the rest of the session.
     */
    async listAnswerable(
      actor: Caller,
    ): Promise<ListAnswerablePendingRequestsResponse> {
      const open = await store.listOpenAcross(
        actor.ownerId,
        ANSWERABLE_PENDING_REQUESTS_MAX + 1,
      );
      const looked = open.slice(0, ANSWERABLE_PENDING_REQUESTS_MAX);
      const each = await Promise.all(
        looked.map((item) =>
          mayAnswer(actor, item.sessionId, item.request.request_id),
        ),
      );
      return {
        items: looked
          .filter((_, index) => each[index] === true)
          .map((item) => ({
            session_id: item.sessionId,
            session_title: item.sessionTitle,
            agent_name: item.agentName,
            request: { ...item.request, answerable: true },
          })),
        more: open.length > ANSWERABLE_PENDING_REQUESTS_MAX,
      };
    },

    async outcome(
      actor: Caller,
      sessionId: string,
      requestId: string,
    ): Promise<PendingRequestOutcome | null> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      return store.requestOutcome(actor.ownerId, sessionId, requestId);
    },

    async answer(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string; body: PostSessionAnswerRequest },
    ): Promise<PostSessionAnswerResponse> {
      const decision = await requireAllowed(
        authorization,
        actor,
        "session.approve",
        {
          kind: "session",
          id: sessionId,
          pending_request_id: input.body.request_id,
        },
      ).catch(async (error: unknown) => {
        if (!selfApproval(error)) throw error;
        const receiptId = await store.recordSelfApproval({
          principal: actor,
          sessionId,
          requestId: input.body.request_id,
          deciderKey: deciderKeyOf(actor),
        });
        const refusal = error as SessionServiceError;
        throw new SessionServiceError(
          refusal.code,
          refusal.message,
          undefined,
          {
            reason_code: "self_approval",
            receipt_id: receiptId,
          },
        );
      });
      const textRefusal = answerTextRefusal(input.body);
      if (textRefusal !== null) {
        throw new SessionServiceError("BAD_REQUEST", textRefusal);
      }
      const result = await store.answerAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        answer: input.body,
        approval: {
          surface: actor.subject.surface.kind,
          decisionId: decision.decision_id,
        },
        sessionAllowSubject: actor.subject,
      });
      switch (result.outcome) {
        case "conflict":
          return idempotencyConflict();
        case "not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "expired":
          throw new SessionServiceError(
            "REQUEST_EXPIRED",
            "The request is already answered, expired or closed",
          );
        case "stale":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "The attempt that asked no longer owns the session",
          );
        case "invalid":
          throw new SessionServiceError(
            "BAD_REQUEST",
            result.reason,
            undefined,
            result.reasonCode === undefined
              ? null
              : { reason_code: result.reasonCode },
          );
        case "recovery_required":
          throw new SessionServiceError(
            "RECOVERY_REQUIRED",
            result.unconfirmedTurnId === null
              ? "The session waits for an operator recovery decision before the parked turn can resume"
              : `Turn ${result.unconfirmedTurnId} has an unknown outcome; an operator recovery decision is required before the parked turn can resume`,
          );
        case "checkpoint_unavailable":
          throw new SessionServiceError(
            "CHECKPOINT_UNAVAILABLE",
            "The session has no checkpoint the parked turn can resume from",
          );
        case "workspace_reclaiming":
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "The session's workspace is being reclaimed; retry the same request shortly",
            { afterSeconds: 10 },
          );
        case "source_deleted":
          throw new SessionServiceError(
            "SOURCE_DELETED",
            "A Slack message this session drew on was deleted; it takes no answers and cannot be resumed, only closed",
          );
        case "actor_inactive":
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal is no longer a member of the workspace",
          );
        case "role":
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal holds sessions:approve but may not use it on this session",
            undefined,
            { reason_code: "role" },
          );
        default:
          return result.response;
      }
    },
  };
}

export type PendingRequestService = ReturnType<
  typeof createPendingRequestService
>;
