import type {
  ConversationId,
  CreateSessionResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  permitted,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type {
  SessionForkAsker,
  SessionForkOpenRefusal,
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

const EXTENSIONS_CHANGED =
  "extensions_changed" satisfies SessionForkOpenRefusal;

/**
 * What opening a fork answers when the agent's extensions are no longer the
 * ones the source session started with: the reason, for whoever asked to be
 * told why nothing was opened. The fork is failed for that reason
 * (`details.reason_code`), and answers it again however often it is opened.
 */
export function forkExtensionsChanged(): SessionServiceError {
  return new SessionServiceError(
    "CHECKPOINT_UNAVAILABLE",
    "Nothing was opened: the agent's extensions changed after the source session started, so that session's saved work cannot be carried on in a new one",
    undefined,
    { reason_code: EXTENSIONS_CHANGED },
  );
}

// A fork is its asker's: a caller with no person behind it (a key nobody is
// named for, a bot) has none.
function askerOf(actor: Caller): SessionForkAsker | null {
  const userId = actor.actor?.userId;
  return userId == null ? null : { ownerId: actor.ownerId, userId };
}

/**
 * Opening a new session from another session's checkpoint, in two steps a
 * copy pass sits between. `request` records the fork and copies nothing; the
 * pass copies the checkpoint to the new session's place; `open` then makes
 * the session, with the copied checkpoint as its first, for the person who
 * asked and nobody else. The source session is read and never written.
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
     * `message`. A person who may send the session a message may fork it;
     * a caller with no person behind it is `FORBIDDEN`, since the fork
     * would be nobody's to open. The same `requestKey` from the same person
     * is the same fork, and so one session, however often it is asked;
     * another person's same key is another fork, and neither is told of the
     * other's. `NOT_FOUND` for a session the owner has none of;
     * `CHECKPOINT_UNAVAILABLE` while it has no checkpoint to copy.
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
      const asker = askerOf(actor);
      if (asker === null) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only the person who asked for a fork can open it, so only a caller with a person behind it can ask for one",
        );
      }
      const result = await forks.request({
        asker,
        firstInput: input.message,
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
     * Opens the session of a copied fork for `actor`, who must be the person
     * who asked for it: anyone else is answered `NOT_FOUND`, as for a fork
     * that never was, and the fork stays as it is. Whether they may still
     * read the source session is judged again here, since that may have
     * changed since they asked; if not, `NOT_FOUND`, and the fork is failed.
     * The session is judged as any they start, on the source session's
     * agent, model and repositories, with the fork's first input as its
     * first turn. `linkId` is a surface link reserved for the session; it is
     * filled in the same transaction. Asked again once opened, it answers
     * the same session. A fork still being copied opens nothing and stays
     * (`BACKEND_UNAVAILABLE`); any other refusal fails the fork, whose
     * copies checkpoint collection then deletes.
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
      const asker = askerOf(actor);
      const fork = asker === null ? null : await forks.find(asker, forkId);
      if (asker === null || fork === null) throw NOT_FOUND();
      if (fork.failureReason === EXTENSIONS_CHANGED) {
        throw forkExtensionsChanged();
      }
      const readable = await permitted(authorization, actor, "session.read", {
        kind: "session",
        id: fork.sourceSessionId,
      });
      if (!readable) {
        await forks.refuseOpen(asker, fork.id, "open_refused");
        throw NOT_FOUND();
      }
      const releaseId = fork.source?.releaseId;
      if (releaseId == null) throw NOT_FOUND();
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
          await forks.refuseOpen(
            asker,
            fork.id,
            (error.details as { reason_code?: unknown } | null)?.reason_code ===
              EXTENSIONS_CHANGED
              ? EXTENSIONS_CHANGED
              : "open_refused",
          );
        }
        throw error;
      }
    },
  };
}

export type SessionForks = ReturnType<typeof createSessionForks>;
