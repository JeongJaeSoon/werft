import {
  type CloseSessionRequest,
  type ControlAcceptedResponse,
  type ConversationTurnId,
  normalizeSessionTitle,
  type PauseSessionRequest,
  type PostSessionMessageRequest,
  type PostSessionMessageResponse,
  type RecoveryDecisionRequest,
  type RecoveryDecisionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionDetail,
  type TerminateSessionRequest,
  type TerminateSessionResponse,
  type UpdateSessionRequest,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  agentPrivateError,
  type Caller,
  isAgentPrivate,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import { payloadHash } from "../payload-hash.ts";
import type { RecoveryDecisionResult } from "./ports/session-control.ts";
import type {
  AppendMessageResult,
  HandedReturn,
  SessionInputOrigin,
  WokenBy,
} from "./ports/session-unit-of-work.ts";
import { sessionDetails, sessionReads } from "./session-reads.ts";
import {
  CLOSE_REJECTIONS,
  callerLimitedError,
  idempotencyConflict,
  PAUSE_REJECTIONS,
  RESUME_REJECTIONS,
  selfApproval,
  sessionRefusals,
} from "./session-refusals.ts";
import {
  type SessionServiceDeps,
  sessionServiceKit,
} from "./session-service-deps.ts";
import { sessionStart } from "./session-start.ts";

export { callerLimitedError, idempotencyConflict, selfApproval };

export function createSessionService(deps: SessionServiceDeps) {
  const { authorization, inputs, controls } = deps;
  const kit = sessionServiceKit(deps);
  const { inputLimits, now, observePlace } = kit;
  const refusals = sessionRefusals(deps);
  const { accepted, sessionSourceDeleted, sourceDeleted } = refusals;
  const details = sessionDetails(deps);
  const { detailOf } = details;

  // What an input's write came to, as the service answers it; null for a
  // push follow-up the session already has.
  function appended(
    result: AppendMessageResult,
    agentPrivate: SessionServiceError | null,
  ): PostSessionMessageResponse | null {
    const answer = accepted(result, {
      agent_private: () => agentPrivate ?? agentPrivateError(),
      source_deleted: (refused) =>
        refused.sessionStopped ? sessionSourceDeleted() : sourceDeleted(),
      pin_required: () =>
        new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          "This session has no runtime spec pinned on its own model, so it takes no more input; create a new session",
        ),
    });
    return answer.outcome === "already_queued" ? null : answer.response;
  }

  function recoveryDecided(
    result: RecoveryDecisionResult,
  ): RecoveryDecisionResponse {
    return accepted(result, {
      unsupported: () =>
        new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          "This session runs on a legacy pod binding that has no recovery path",
        ),
      workspace_reclaiming: () =>
        new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "The stopped session's workspace is being reclaimed; retry the same request shortly",
          { afterSeconds: 10 },
        ),
    }).response;
  }

  return {
    ...sessionStart(deps, kit, refusals),

    async appendMessage(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: PostSessionMessageRequest;
        origin?: SessionInputOrigin;
        traceContext?: string;
        /** As `AppendMessageInput.conversationTurnId`. */
        conversationTurnId?: ConversationTurnId;
        wokenBy?: WokenBy;
        /** Channels the input's own surface asked Slack about as it came. */
        placeObserved?: readonly string[];
        /** What the agent that handed the session its work answers it. */
        handoffAnswer?: { messageId: string; readBefore: unknown };
        /** What came back of the work the session handed other agents. */
        handoffReturns?: {
          back: readonly HandedReturn[];
          readBefore: unknown;
        };
      },
    ): Promise<PostSessionMessageResponse> {
      // A private agent's refusal is kept for the write: a retry of an input
      // taken before the requester lost the agent still gets its answer.
      const agentPrivate = await requirePermitted(
        authorization,
        actor,
        "session.submit",
        { kind: "session", id: sessionId },
      ).then(
        () => null,
        (error: unknown) => {
          if (isAgentPrivate(error)) return error;
          throw error;
        },
      );
      const { handoffAnswer, handoffReturns } = input;
      if (agentPrivate === null && handoffAnswer === undefined) {
        await observePlace({ sessionId }, input.placeObserved);
      }
      const result = await inputs.appendInputAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        message: input.body.message,
        limits: await inputLimits(),
        callerSubject: actor.subject,
        ...(handoffAnswer !== undefined && {
          handoffMessageId: handoffAnswer.messageId,
          readBefore: handoffAnswer.readBefore,
        }),
        ...(handoffReturns !== undefined && {
          handoffReturns: handoffReturns.back,
          readBefore: handoffReturns.readBefore,
        }),
        ...(handoffAnswer === undefined &&
          handoffReturns === undefined && {
            channel: actor.subject.surface.kind,
          }),
        ...(input.origin === undefined ? {} : { origin: input.origin }),
        ...(input.traceContext === undefined
          ? {}
          : { traceContext: input.traceContext }),
        ...(input.conversationTurnId === undefined
          ? {}
          : { conversationTurnId: input.conversationTurnId }),
        ...(input.wokenBy && { wokenBy: input.wokenBy }),
        ...(agentPrivate ? { agentPrivate: true as const } : {}),
      });
      const response = appended(result, agentPrivate);
      if (response === null)
        throw new Error("Only a push follow-up is queued once");
      return response;
    },

    /**
     * Goes on from a turn its worker's lost lease ended: a new queued turn
     * with that turn's input, for whoever asks, judged as a message of
     * their own would be. Asked twice for one turn, by anyone, it is queued
     * once; `NOT_FOUND` for a turn that did not end that way.
     */
    async continueTurn(
      actor: Caller,
      sessionId: string,
      input: { turnId: number },
    ): Promise<PostSessionMessageResponse> {
      const agentPrivate = await requirePermitted(
        authorization,
        actor,
        "session.submit",
        { kind: "session", id: sessionId },
      ).then(
        () => null,
        (error: unknown) => {
          if (isAgentPrivate(error)) return error;
          throw error;
        },
      );
      if (agentPrivate === null) await observePlace({ sessionId });
      const result = await inputs.appendInputAtomic({
        principal: actor,
        sessionId,
        // The store keys a continuation by its turn, apart from messages;
        // this names the same turn for the receipt's reader.
        idempotencyKey: `continue:${input.turnId}`,
        payloadHash: payloadHash({ continue_turn: input.turnId }),
        message: "",
        continueTurn: input.turnId,
        limits: await inputLimits(),
        callerSubject: actor.subject,
        channel: actor.subject.surface.kind,
        ...(agentPrivate ? { agentPrivate: true as const } : {}),
      });
      const response = appended(result, agentPrivate);
      if (response === null)
        throw new Error("Only a push follow-up is queued once");
      return response;
    },

    /**
     * [Continue in a new context] on the Slack notice of a turn whose outcome
     * is unknown, on a session with no committed checkpoint: a start_fresh
     * decision that runs that turn's input again, for anyone who may write
     * to the session and control it. Pressed twice, by anyone, it decides once.
     */
    async startFreshTurn(
      actor: Caller,
      sessionId: string,
      input: { turnId: number },
    ): Promise<ControlAcceptedResponse> {
      await requirePermitted(authorization, actor, "session.submit", {
        kind: "session",
        id: sessionId,
        session_act: "control",
      });
      const turnId = String(input.turnId);
      await observePlace({ sessionId });
      const result = await controls.decideRecoveryAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: `start_fresh:${turnId}`,
        payloadHash: payloadHash({ start_fresh_turn: turnId }),
        decision: {
          decision: "start_fresh",
          // Not compared: byTurn pins the decision on target_turn_id.
          expected_revision: 0,
          target_turn_id: turnId,
          reason: "Continued in a new context from the Slack notice",
        },
        byTurn: true,
        asWriter: true,
        now: now(),
      });
      return recoveryDecided(result);
    },

    /**
     * The turn that follows a push decision, queued as the agent's own work:
     * nothing about a person is judged or recorded, and the session's own
     * checks and limits hold as for any input. Not an API route. Null when
     * the session already has this push request's follow-up.
     */
    async queuePushFollowUp(
      ownerId: string,
      sessionId: string,
      input: {
        idempotencyKey: string;
        message: string;
        pushRequestId: string;
        decision: "approve" | "reject";
        requestId?: string;
      },
    ): Promise<PostSessionMessageResponse | null> {
      const body = { message: input.message, mode: "enqueue" as const };
      await observePlace({ sessionId });
      const result = await inputs.appendInputAtomic({
        principal: {
          ownerId,
          ...(input.requestId === undefined
            ? {}
            : { requestId: input.requestId }),
        },
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(body),
        message: input.message,
        limits: await inputLimits(),
        platform: {
          pushRequestId: input.pushRequestId,
          decision: input.decision,
        },
      });
      return appended(result, null);
    },

    async terminateSession(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: TerminateSessionRequest;
        // An admin stopping a session outside its share; the
        // reason then also becomes the stop reason.
        justification?: string;
      },
    ): Promise<TerminateSessionResponse> {
      // A stop with a reason is a manager's, whoever else sees the session.
      if (input.justification !== undefined) {
        await requirePermitted(authorization, actor, "session.admin_list", {
          kind: "workspace",
          id: actor.ownerId,
        });
      }
      await requirePermitted(
        authorization,
        actor,
        "session.control",
        {
          kind: "session",
          id: sessionId,
          ...(input.justification !== undefined && { admin_end: true }),
        },
        input.justification,
      );
      const result = await controls.terminateAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        // The reason becomes the stop reason, so it is part of the request.
        payloadHash: payloadHash(
          input.justification === undefined
            ? input.body
            : { ...input.body, justification: input.justification },
        ),
        expectedRevision: input.body.expected_revision,
        ...(input.body.expected_admission_state === undefined
          ? {}
          : { expectedAdmissionState: input.body.expected_admission_state }),
        reason: input.body.reason ?? input.justification ?? null,
        ...(input.justification === undefined
          ? {}
          : { adminReason: input.justification }),
        now: now(),
      });
      return {
        ...accepted(result).response,
        external_effects_reverted: false,
      };
    },

    async pauseSession(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string; body: PauseSessionRequest },
    ): Promise<ControlAcceptedResponse> {
      await requirePermitted(authorization, actor, "session.control", {
        kind: "session",
        id: sessionId,
      });
      const result = await controls.pauseAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        expectedRevision: input.body.expected_revision,
        reason: input.body.reason ?? null,
        now: now(),
      });
      return accepted(result, {
        rejected: (refused) =>
          new SessionServiceError(...PAUSE_REJECTIONS[refused.admissionState]),
        checkpoint_unavailable: () =>
          new SessionServiceError(
            "CHECKPOINT_UNAVAILABLE",
            "No trusted committed checkpoint covers the last turn that ran, so a pause would have nothing to restore from; terminate instead",
          ),
        unsupported: () =>
          new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session runs on a legacy pod binding that cannot be paused",
          ),
      }).response;
    },

    async closeSession(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string; body: CloseSessionRequest },
    ): Promise<ControlAcceptedResponse> {
      await requirePermitted(authorization, actor, "session.control", {
        kind: "session",
        id: sessionId,
      });
      const result = await controls.closeAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        expectedRevision: input.body.expected_revision,
        reason: input.body.reason ?? null,
        now: now(),
      });
      return accepted(result, {
        rejected: (refused) =>
          new SessionServiceError(...CLOSE_REJECTIONS[refused.admissionState]),
        checkpoint_unavailable: () =>
          new SessionServiceError(
            "CHECKPOINT_UNAVAILABLE",
            "No trusted committed checkpoint covers the last turn that ran, so the session cannot be closed on its work; terminate it and use a recovery close instead",
          ),
        unsupported: () =>
          new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session runs on a legacy pod binding that cannot be closed",
          ),
      }).response;
    },

    async renameSession(
      actor: Caller,
      sessionId: string,
      body: UpdateSessionRequest,
    ): Promise<SessionDetail> {
      // The answer is the detail, which reading the session gives. Rename
      // first, so a refusal is kept under what was asked.
      for (const action of ["session.rename", "session.read"] as const) {
        await requirePermitted(authorization, actor, action, {
          kind: "session",
          id: sessionId,
        });
      }
      const result = await controls.renameAtomic({
        principal: actor,
        sessionId,
        title: normalizeSessionTitle(body.title),
        now: now(),
      });
      if (result.outcome === "not_found") {
        throw NOT_FOUND();
      }
      if (result.outcome === "actor_inactive") throw ACTOR_INACTIVE();
      return detailOf(actor, sessionId);
    },

    async decideRecovery(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: RecoveryDecisionRequest;
        // An owner deciding for a session outside its share.
        justification?: string;
      },
    ): Promise<RecoveryDecisionResponse> {
      // Giving up the unknown turn or the lost context is also the call of
      // whoever may write to the session (a private channel's only while a
      // member); confirming an outcome, closing and retrying a restore stay
      // the operator's. An operator outside the share decides with a reason.
      const resource = { kind: "session", id: sessionId } as const;
      const writerMay =
        (input.body.decision === "abandon" ||
          input.body.decision === "start_fresh") &&
        input.justification === undefined &&
        !(await wouldAllow(authorization, actor, "session.recover", resource));
      await requirePermitted(
        authorization,
        actor,
        writerMay ? "session.submit" : "session.recover",
        writerMay ? { ...resource, session_act: "control" } : resource,
        input.justification,
      );
      // A fresh start queues the turn the session gave up again.
      if (input.body.decision === "start_fresh") {
        await observePlace({ sessionId });
      }
      const result = await controls.decideRecoveryAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        decision: input.body,
        asWriter: writerMay,
        justified: input.justification !== undefined,
        now: now(),
      });
      return recoveryDecided(result);
    },

    async resumeSession(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string; body: ResumeSessionRequest },
    ): Promise<ResumeSessionResponse> {
      await requirePermitted(authorization, actor, "session.control", {
        kind: "session",
        id: sessionId,
      });
      await observePlace({ sessionId });
      const result = await controls.resumeAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        expectedRevision: input.body.expected_revision,
        now: now(),
        limits: await inputLimits(),
      });
      return accepted(result, {
        rejected: (refused) =>
          new SessionServiceError(...RESUME_REJECTIONS[refused.admissionState]),
        recovery_required: (refused) =>
          new SessionServiceError(
            "RECOVERY_REQUIRED",
            refused.unconfirmedTurnId === null
              ? "The previous execution has not been confirmed gone; an operator recovery decision is required"
              : `Turn ${refused.unconfirmedTurnId} has an unknown outcome; an operator recovery decision is required`,
          ),
        checkpoint_unavailable: () =>
          new SessionServiceError(
            "CHECKPOINT_UNAVAILABLE",
            "No committed checkpoint the session can be restored from; close it through a recovery decision or create a new session",
          ),
        unsupported: () =>
          new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session runs on a legacy pod binding that cannot be resumed",
          ),
      }).response;
    },

    ...sessionReads(deps, details),
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
