import {
  type AccountNoticeItem,
  ANSWERABLE_PENDING_REQUESTS_MAX,
  answerTextRefusal,
  type EndingNoticeItem,
  type ListAnswerablePendingRequestsResponse,
  type ListPendingRequestsResponse,
  type PendingRequest,
  type PostSessionAnswerRequest,
  type PostSessionAnswerResponse,
  type StoppedWaitItem,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type Caller,
  deciderKeyOf,
  NOT_FOUND,
  type ReadingPolicy,
  requireAllowed,
  requirePermitted,
  SessionServiceError,
  WORKSPACE_RECLAIMING,
} from "../access-control/index.ts";
import { payloadHash } from "../payload-hash.ts";
import { mayAnswerRequest } from "./fleet.ts";
import { mcpChoiceReach, type StoredMcpConfirm } from "./mcp-confirm.ts";
import {
  type AnswerPost,
  type PendingRequestOutcome,
  type PendingRequestStore,
  REQUEST_CANCELLED_BY_AGENT_DELETION,
  REQUEST_CANCELLED_BY_AGENT_STOP,
  REQUEST_CANCELLED_BY_DENIAL,
  REQUEST_CANCELLED_BY_HIDING,
  REQUEST_CANCELLED_BY_LOST_PLACE,
  REQUEST_CANCELLED_BY_SHARING,
  REQUEST_CANCELLED_BY_TEAM_CHANGE,
  REQUEST_CANCELLED_BY_WORKSPACE_STOP,
  type RequestStopReason,
} from "./ports/pending-requests.ts";
import { requesterInactive } from "./session-refusals.ts";
import { idempotencyConflict, selfApproval } from "./session-service.ts";
import { viewerFor } from "./session-viewer.ts";

const STOPPED_BY: Record<RequestStopReason, string> = {
  [REQUEST_CANCELLED_BY_AGENT_STOP]: "An emergency stop of the agent",
  [REQUEST_CANCELLED_BY_WORKSPACE_STOP]: "An emergency stop of the workspace",
  [REQUEST_CANCELLED_BY_AGENT_DELETION]: "The deletion of the agent",
  [REQUEST_CANCELLED_BY_HIDING]: "Hiding the conversation",
  [REQUEST_CANCELLED_BY_TEAM_CHANGE]: "A change of the agent's managing team",
  [REQUEST_CANCELLED_BY_SHARING]: "A change of who reads where it was to go",
  [REQUEST_CANCELLED_BY_LOST_PLACE]: "The loss of the place it was to go",
  [REQUEST_CANCELLED_BY_DENIAL]: "The denial of another request beside it",
};

type Reads = {
  authorization: ReadingPolicy;
  store: Pick<PendingRequestStore, "confirmOf">;
};

/** How a request a late answer found decided was, for the refusal's reason. */
function decidedReason(found: PendingRequestOutcome | null) {
  if (found?.state !== "answered") return null;
  if (found.kind === "question") return "already_answered";
  if (found.decision === "deny") return "already_denied";
  return found.remember === "session"
    ? "already_allowed_session"
    : "already_allowed";
}

// Kept apart from the session service so the answer path owns its own
// error vocabulary.
export function createPendingRequestService(deps: {
  authorization: ReadingPolicy;
  store: PendingRequestStore;
  /** The caller's stopped waits, listed beside what they may answer. */
  stoppedWaits?: { list(caller: Caller): Promise<StoppedWaitItem[]> };
  /** The closed sessions whose unconfirmed work the caller is told of. */
  endingNotices?: { list(caller: Caller): Promise<EndingNoticeItem[]> };
  /** What Slack asked the caller about an account. */
  accountNotices?: { list(caller: Caller): Promise<AccountNoticeItem[]> };
}) {
  const { authorization, store, stoppedWaits, endingNotices, accountNotices } =
    deps;
  /** What a list judges its requests through, made for it and dropped with it. */
  const forOneRead = (): Reads => ({
    authorization: authorization.forOneRead?.() ?? authorization,
    store: store.forOneRead?.() ?? store,
  });
  // As `actor` is offered it: an allow for the whole session is more to give
  // than this one call, so whoever may not give it is not told of it. A
  // server's lasting options stay, marked as not theirs to give.
  const offeredTo = async (
    { authorization, store }: Reads,
    actor: Caller,
    sessionId: string,
    request: PendingRequest,
    answerable: boolean,
  ): Promise<PendingRequest> => {
    const mayLast = (account?: StoredMcpConfirm["account"]) =>
      mayAnswerRequest(authorization, actor, sessionId, request.request_id, {
        lasting: true,
        ...(account === undefined ? {} : { lasting_account: account }),
      });
    if (request.kind !== "permission") return { ...request, answerable };
    const { session_allow: offered, confirm, ...once } = request;
    if (confirm !== undefined) {
      const asked = answerable
        ? await store.confirmOf(actor.ownerId, sessionId, request.request_id)
        : undefined;
      return {
        ...once,
        answerable,
        confirm: {
          ...confirm,
          lasting_answerable:
            asked !== undefined && (await mayLast(asked.account)),
        },
      };
    }
    return offered !== undefined && answerable && (await mayLast())
      ? { ...once, answerable, session_allow: offered }
      : { ...once, answerable };
  };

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
        throw NOT_FOUND();
      }
      // The session's rule stays for clients that read only the list's
      // flag; each request is judged as its answer is, by where its turn was
      // asked, so it can say no where the list says yes.
      const reads = forOneRead();
      const mayAnswer = (requestId?: string) =>
        mayAnswerRequest(reads.authorization, actor, sessionId, requestId);
      const answerable = await mayAnswer();
      const offered = await Promise.all(
        items.map(async (request) =>
          offeredTo(
            reads,
            actor,
            sessionId,
            request,
            request.answerable !== false &&
              (await mayAnswer(request.request_id)),
          ),
        ),
      );
      const cancelled = await store.listStopCancelled(actor.ownerId, sessionId);
      const settled = await store.listSettled(actor.ownerId, sessionId);
      return {
        items: offered,
        answerable,
        ...(cancelled.length === 0
          ? {}
          : {
              cancelled: cancelled.map((request) => ({
                ...request,
                answerable: false,
              })),
            }),
        ...(settled.length === 0
          ? {}
          : {
              settled: await Promise.all(
                settled.map(async (item) => ({
                  ...item,
                  request: await offeredTo(
                    reads,
                    actor,
                    sessionId,
                    item.request,
                    false,
                  ),
                })),
              ),
            }),
      };
    },

    /**
     * The open requests of the caller's workspace they may answer, wherever
     * the session is shared: an agent's manager answers a request without
     * seeing the rest of the session.
     */
    async listAnswerable(
      actor: Caller,
    ): Promise<ListAnswerablePendingRequestsResponse> {
      // Every open request judged at once where the store and policy can,
      // so the count covers them all; else the oldest alone, one by one.
      const open =
        authorization.answerableAmong === undefined ||
        actor.subject.surface.kind === "slack"
          ? undefined
          : await store.openPlacesAcross?.(actor.ownerId);
      const judged =
        open === undefined
          ? null
          : ((await authorization.answerableAmong?.(
              actor.subject,
              actor.ownerId,
              open.map((ref) => ref.place),
            )) ?? null);
      const mine =
        open === undefined || judged === null
          ? null
          : open.filter((_, index) => judged[index] === true);
      const { viewer } = await viewerFor(authorization, actor);
      const listed =
        mine === null
          ? await store.listOpenAcross(
              actor.ownerId,
              viewer,
              ANSWERABLE_PENDING_REQUESTS_MAX + 1,
            )
          : mine.length === 0
            ? []
            : await store.listOpenAcross(
                actor.ownerId,
                viewer,
                ANSWERABLE_PENDING_REQUESTS_MAX,
                mine
                  .slice(0, ANSWERABLE_PENDING_REQUESTS_MAX)
                  .map((ref) => ref.requestId),
              );
      const looked = listed.slice(0, ANSWERABLE_PENDING_REQUESTS_MAX);
      // What is drawn is judged again as its answer would be.
      const reads = forOneRead();
      const each = await Promise.all(
        looked.map((item) =>
          mayAnswerRequest(
            reads.authorization,
            actor,
            item.sessionId,
            item.request.request_id,
          ),
        ),
      );
      return {
        items: await Promise.all(
          looked
            .filter((_, index) => each[index] === true)
            .map(async (item) => ({
              session_id: item.sessionId,
              session_title: item.sessionTitle,
              agent_name: item.agentName,
              ...(item.agentHidden ? { agent_hidden: true as const } : {}),
              request: await offeredTo(
                reads,
                actor,
                item.sessionId,
                item.request,
                true,
              ),
            })),
        ),
        ...(mine === null
          ? { more: listed.length > ANSWERABLE_PENDING_REQUESTS_MAX }
          : {
              more: mine.length > ANSWERABLE_PENDING_REQUESTS_MAX,
              session_count: new Set(mine.map((ref) => ref.sessionId)).size,
            }),
        ...(stoppedWaits && {
          stopped_waits: await stoppedWaits.list(actor),
        }),
        ...(endingNotices && {
          session_endings: await endingNotices.list(actor),
        }),
        ...(accountNotices && {
          account_notices: await accountNotices.list(actor),
        }),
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
      input: {
        idempotencyKey: string;
        body: PostSessionAnswerRequest;
        /** The Slack channel it was pressed in. */
        channelId?: string;
        /** The Slack posts it was written in. */
        posts?: readonly AnswerPost[];
      },
    ): Promise<PostSessionAnswerResponse> {
      const { body } = input;
      const choice = body.kind === "permission" ? body.choice : undefined;
      // Read ahead of the judgement it widens: what was asked never changes.
      const reach =
        choice === undefined
          ? {}
          : mcpChoiceReach(
              await store.confirmOf(actor.ownerId, sessionId, body.request_id),
              choice,
            );
      const judge = () =>
        requireAllowed(authorization, actor, "session.approve", {
          kind: "session",
          id: sessionId,
          pending_request_id: input.body.request_id,
          ...("remember" in input.body && input.body.remember !== undefined
            ? { lasting: true as const }
            : {}),
          ...reach,
        });
      const decision = await judge().catch(async (error: unknown) => {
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
        channelId: input.channelId,
        posts: input.posts,
        answererSubject: actor.subject,
      });
      switch (result.outcome) {
        case "conflict":
          return idempotencyConflict();
        case "not_found":
          throw NOT_FOUND();
        case "expired": {
          const decided = decidedReason(
            await store.requestOutcome(
              actor.ownerId,
              sessionId,
              input.body.request_id,
            ),
          );
          throw new SessionServiceError(
            "REQUEST_EXPIRED",
            "The request is already answered, expired or closed",
            undefined,
            decided === null ? null : { reason_code: decided },
          );
        }
        case "session_paused":
          throw new SessionServiceError(
            "SESSION_PAUSED",
            "The session is paused; resume it, then answer",
          );
        case "stale":
          throw new SessionServiceError(
            "REQUEST_STALE",
            "The attempt that asked no longer owns the session",
          );
        case "emergency_stopped":
          throw new SessionServiceError(
            "REQUEST_EXPIRED",
            `${STOPPED_BY[result.reason]} cancelled this request; it takes no answer`,
            undefined,
            { reason_code: result.reason },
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
          throw WORKSPACE_RECLAIMING();
        case "source_deleted":
          throw new SessionServiceError(
            "SOURCE_DELETED",
            "A Slack message this session drew on was deleted; it takes no answers and cannot be resumed, only closed",
          );
        case "awaiting_takeover":
          throw requesterInactive();
        case "actor_inactive":
          throw ACTOR_INACTIVE();
        case "role":
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal holds sessions:approve but may not use it on this session",
            undefined,
            { reason_code: "role" },
          );
        case "member_approval_only":
          // The session or the person changed since the policy judged: asked
          // again, it refuses and keeps the refusal in the decision log.
          await judge();
          throw new SessionServiceError(
            "FORBIDDEN",
            "Only a member may give this approval",
            undefined,
            { reason_code: result.outcome },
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
