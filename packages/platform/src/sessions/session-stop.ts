import { RESTRICTED_BY_ADMIN_REASON } from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SESSION_VIEW_ONLY,
  SessionServiceError,
} from "../access-control/index.ts";
import type { createInterruptService } from "./interrupt-service.ts";
import type { SessionStops } from "./ports/session-stops.ts";
import { idempotencyConflict } from "./session-service.ts";

export type SessionStopResult =
  /** The running turn was interrupted, or queued input or a wait cancelled. */
  | {
      outcome: "stopped";
      interrupted: boolean;
      cancelled: number;
      /** A task stopped before its first turn, closed with it. */
      closed: boolean;
      /** As the store's: anything else may have the session work again. */
      turnAlone?: true;
      /** As the store's: the session goes on with turns not the caller's. */
      othersWait?: true;
    }
  | { outcome: "nothing_running"; othersWait?: true }
  /**
   * The caller may not control the session, or may not see it: neither its
   * requester nor anyone it lets write to it.
   */
  | { outcome: "not_permitted" }
  /** The caller may only view the session now, and did not start it. */
  | { outcome: "view_only" }
  /** A workspace owner denied the caller this in the permission policy. */
  | { outcome: "restricted" }
  | { outcome: "closed" };

export type SessionRestartResult =
  /**
   * The work was stopped as a stop does it, and the session's next worker
   * starts a new engine session on the workspace as it is. `closed`: a task
   * stopped before its first turn, closed with it; nothing is left to restart.
   */
  | {
      outcome: "restarted";
      interrupted: boolean;
      cancelled: number;
      closed: boolean;
      /** As the store's: what becomes of work that could not be saved. */
      unsaved?: "kept" | "lost";
    }
  /** `view_only`: whoever started the session too. */
  | { outcome: "not_permitted" | "view_only" | "restricted" }
  | { outcome: "closed" }
  /** An operator decides how the session goes on (a recovery decision). */
  | { outcome: "recovery_required" };

/**
 * Stopping a session's work, whichever way it was asked for (a Slack message, a
 * web button, Slack's stop button): queued input from before the request is
 * cancelled, then the running turn is interrupted. The session stays open and
 * takes the next input as usual. Of someone who may not control the session,
 * only the input they sent themselves is cancelled.
 */
export function createSessionStop(deps: {
  authorization: AuthorizationPolicy;
  stops: SessionStops;
  interrupts: Pick<ReturnType<typeof createInterruptService>, "interrupt">;
  /** The thread's own stops, whose answer the thread already gets. */
  fromThread?: true;
}) {
  // The stop itself, for a stop and for a restart, which is one that marks
  // the session for a new context in the same transaction.
  async function stopWork(
    actor: Caller,
    sessionId: string,
    input: {
      idempotencyKey: string;
      restart?: true;
      discardUnsaved?: true;
      refusals?: "thrown";
    },
  ): Promise<
    | {
        outcome:
          | "not_permitted"
          | "view_only"
          | "restricted"
          | "closed"
          | "recovery_required";
      }
    | {
        outcome: "stopped";
        interrupted: boolean;
        cancelled: number;
        waits: number;
        closed: boolean;
        turnAlone?: true;
        othersWait?: true;
        unsaved?: "kept" | "lost";
      }
  > {
    try {
      await requirePermitted(deps.authorization, actor, "session.control", {
        kind: "session",
        id: sessionId,
        session_act: input.restart ? "control" : "interrupt",
      });
    } catch (error) {
      // NOT_FOUND is how the policy refuses someone the session is hidden
      // from; retrying would only hold up the thread's later messages.
      if (
        input.refusals !== "thrown" &&
        error instanceof SessionServiceError &&
        (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
      ) {
        const { reason_code } = (error.details ?? {}) as {
          reason_code?: unknown;
        };
        return {
          outcome:
            reason_code === RESTRICTED_BY_ADMIN_REASON
              ? "restricted"
              : reason_code === "share_view_only"
                ? "view_only"
                : "not_permitted",
        };
      }
      throw error;
    }
    // Queued input first: once the running turn ends, the next one starts.
    const queued = await deps.stops.cancelQueued({
      principal: actor,
      sessionId,
      idempotencyKey: input.idempotencyKey,
      ...(input.restart ? { restart: true as const } : {}),
      ...(input.discardUnsaved ? { discardUnsaved: true as const } : {}),
    });
    if (queued.outcome === "not_found" || queued.outcome === "actor_inactive") {
      if (input.refusals !== "thrown") return { outcome: "not_permitted" };
      throw queued.outcome === "not_found" ? NOT_FOUND() : ACTOR_INACTIVE();
    }
    if (queued.outcome === "view_only" && input.refusals === "thrown") {
      throw SESSION_VIEW_ONLY();
    }
    if (queued.outcome === "conflict") idempotencyConflict();
    if (queued.outcome !== "cancelled") return queued;
    let interrupted = false;
    if (queued.runningTurnId !== null) {
      try {
        await deps.interrupts.interrupt(actor, sessionId, {
          idempotencyKey: input.idempotencyKey,
          body: { target_turn_id: queued.runningTurnId },
          ...(deps.fromThread ? { fromThread: true as const } : {}),
          ...(input.restart ? { ofRestart: true as const } : {}),
        });
        interrupted = true;
      } catch (error) {
        // Put back in the queue since it was read. (One that ended takes
        // the interrupt as a no-op receipt.)
        if (
          !(error instanceof SessionServiceError) ||
          error.code !== "TURN_NOT_STARTED"
        ) {
          throw error;
        }
      }
    }
    return {
      outcome: "stopped",
      interrupted,
      cancelled: queued.cancelled,
      waits: queued.waits,
      closed: queued.closed,
      ...(queued.turnAlone ? { turnAlone: true as const } : {}),
      ...(queued.othersWait ? { othersWait: true as const } : {}),
      ...(queued.unsaved ? { unsaved: queued.unsaved } : {}),
    };
  }

  return {
    async stop(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string },
    ): Promise<SessionStopResult> {
      const stopped = await stopWork(actor, sessionId, input);
      // A stop is never asked to restart, so never answers this.
      if (stopped.outcome === "recovery_required") {
        return { outcome: "nothing_running" };
      }
      if (stopped.outcome !== "stopped") return { outcome: stopped.outcome };
      const { waits, ...work } = stopped;
      return stopped.interrupted || stopped.cancelled > 0 || waits > 0
        ? work
        : {
            outcome: "nothing_running",
            ...(stopped.othersWait ? { othersWait: true as const } : {}),
          };
    },

    /**
     * Stops the work as no person: its code channel was archived by someone
     * who may not stop it, or by no one known. So nothing is authorized, and
     * whoever archived it is recorded as that and not as having stopped it.
     */
    async stopArchived(
      workspaceId: string,
      sessionId: string,
      input: { idempotencyKey: string; archivedBySlackUserId: string | null },
    ): Promise<"stopped" | "closed"> {
      const { outcome } = await deps.stops.cancelQueued({
        principal: { ownerId: workspaceId },
        sessionId,
        idempotencyKey: input.idempotencyKey,
        archived: { bySlackUserId: input.archivedBySlackUserId },
      });
      if (outcome === "cancelled") return "stopped";
      if (outcome === "closed") return "closed";
      throw new Error(`Session ${sessionId} not stopped: ${outcome}`);
    },

    /**
     * A stop that also opens a new context: the conversation so far is given
     * up, and the workspace, the thread and the session itself stay. Nothing
     * is run again. Work that could not be saved stays in the workspace
     * unless `discardUnsaved` gives it up. Asked under the same key, it marks
     * nothing a second time; under a key a stop of the session used, it is
     * IDEMPOTENCY_CONFLICT.
     * `refusals: "thrown"` is for a caller that answers the policy's own
     * error (the API); a thread is told the outcome either way.
     */
    async restart(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        discardUnsaved?: true;
        refusals?: "thrown";
      },
    ): Promise<SessionRestartResult> {
      const stopped = await stopWork(actor, sessionId, {
        ...input,
        restart: true,
      });
      if (stopped.outcome !== "stopped") return { outcome: stopped.outcome };
      const { waits: _, ...work } = stopped;
      return { ...work, outcome: "restarted" };
    },

    /**
     * Whether the stop asked under `idempotencyKey` was already made in one
     * of these sessions: the request's message read again after its work
     * closed. It answers no one, so nothing is authorized.
     */
    stoppedBefore(
      sessionIds: readonly string[],
      input: { idempotencyKey: string },
    ): Promise<boolean> {
      if (sessionIds.length === 0) return Promise.resolve(false);
      return deps.stops.stoppedIn({
        sessionIds,
        idempotencyKey: input.idempotencyKey,
      });
    },
  };
}

export type SessionStop = ReturnType<typeof createSessionStop>;
