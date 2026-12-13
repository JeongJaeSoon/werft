import type {
  ConversationId,
  CreateSessionResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  SessionForkRecord,
  SessionForkStatus,
  SessionForkStore,
} from "../checkpoints/ports/session-fork-store.ts";
import type {
  AcceptSessionTask,
  SessionInputOrigin,
} from "./ports/session-unit-of-work.ts";
import type { SessionService } from "./session-service.ts";

/**
 * What opening a fork that is not copied answers: gone for one that failed or
 * never was, and try again shortly for one whose copy has not ended.
 */
export function forkNotCopied(
  status: SessionForkStatus | null,
): SessionServiceError {
  return status === "requested" || status === "copying"
    ? new SessionServiceError(
        "BACKEND_UNAVAILABLE",
        "Nothing was opened: the fork's checkpoint is still being copied; retry the same request shortly",
        { afterSeconds: 10 },
      )
    : NOT_FOUND();
}

/**
 * Opening a new session from another session's checkpoint, in two steps a
 * copy pass sits between. `request` records the fork and copies nothing; the
 * pass copies the checkpoint to the new session's place; `open` then makes
 * the session, with the copied checkpoint as its first, for whoever asked.
 * The source session is read and never written.
 */
export function createSessionForks(deps: {
  authorization: AuthorizationPolicy;
  forks: SessionForkStore;
  sessions: Pick<SessionService, "createSession">;
}) {
  const { authorization, forks, sessions } = deps;
  return {
    /**
     * Asks for a session forked from `sessionId` at the checkpoint its
     * pointer names now (what its last finished turn left), to start with
     * `message`. Whoever may send the session a message may fork it. The
     * same `requestKey` from the same owner is the same fork, and so one
     * session, however often it is asked. `NOT_FOUND` for a session the
     * owner has none of; `CHECKPOINT_UNAVAILABLE` while it has no checkpoint
     * to copy.
     */
    async requestSessionFork(
      actor: Caller,
      sessionId: string,
      input: {
        message: string;
        origin?: SessionInputOrigin;
        requestKey: string;
      },
    ): Promise<{ existing: boolean; fork: SessionForkRecord }> {
      await requirePermitted(authorization, actor, "session.submit", {
        kind: "session",
        id: sessionId,
      });
      const result = await forks.request({
        firstInput: input.message,
        ownerId: actor.ownerId,
        requestedBy: actor.actor?.userId ?? null,
        requestKey: input.requestKey,
        sourceSessionId: sessionId,
        ...(input.origin === undefined ? {} : { origin: input.origin }),
      });
      if (result.outcome === "not_found") throw NOT_FOUND();
      if (result.outcome === "no_checkpoint") {
        throw new SessionServiceError(
          "CHECKPOINT_UNAVAILABLE",
          "The session has no checkpoint to fork from yet; ask again once a turn of it has finished",
        );
      }
      return { existing: result.outcome === "existing", fork: result.fork };
    },

    /**
     * Opens the session of a copied fork for `actor`, judged as any session
     * they start: on the source session's release and model, with the fork's
     * first input as its first turn. `linkId` is a surface link reserved for
     * the session; it is filled in the same transaction. Asked again once
     * opened, it answers the same session. A fork still being copied opens
     * nothing and stays (`BACKEND_UNAVAILABLE`); any other refusal fails the
     * fork, whose copies checkpoint collection then deletes.
     */
    async openForkedSession(
      actor: Caller,
      forkId: string,
      input: {
        linkId?: string;
        parentConversationId?: ConversationId;
        placeObserved?: readonly string[];
        shareScope?: "private" | "private_channel";
        task?: AcceptSessionTask;
        traceContext?: string;
      } = {},
    ): Promise<CreateSessionResponse> {
      const fork = await forks.find(actor.ownerId, forkId);
      const releaseId = fork?.source?.releaseId;
      if (fork == null || releaseId == null) throw NOT_FOUND();
      const { linkId, ...start } = input;
      const { source } = fork;
      try {
        return await sessions.createSession(actor, {
          ...start,
          idempotencyKey: fork.id,
          fork: { id: fork.id, ...(linkId === undefined ? {} : { linkId }) },
          body: {
            agent_release_id: releaseId,
            // Empty only for a fork already opened, which the request's key
            // answers before any of this is read.
            message: fork.firstInput ?? "",
            ...(source?.model == null ? {} : { model: source.model }),
            ...(source?.repositoryId == null
              ? {}
              : { repository_id: source.repositoryId }),
            ...(source?.attachedRepositoryIds == null
              ? {}
              : { attached_repository_ids: source.attachedRepositoryIds }),
          },
          ...(fork.origin == null
            ? {}
            : { origin: fork.origin as SessionInputOrigin }),
        });
      } catch (error) {
        // Unavailable is "not now": the copy has not ended, or the store
        // asked for a retry. Every other refusal is an answer.
        if (
          error instanceof SessionServiceError &&
          error.code !== "BACKEND_UNAVAILABLE"
        ) {
          await forks.refuseOpen(fork.id);
        }
        throw error;
      }
    },
  };
}

export type SessionForks = ReturnType<typeof createSessionForks>;
