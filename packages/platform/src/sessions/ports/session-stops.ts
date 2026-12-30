import type { Principal } from "../../access-control/index.ts";

export type StopQueuedInput = {
  principal: Principal;
  sessionId: string;
  /** The stop request's key: a retry under it replays the first result. */
  idempotencyKey: string;
  /**
   * The stop opens a new context too (a restart): every queued turn goes,
   * one carrying on a parked turn included, the parked requests settle as
   * cancelled, and the session is marked for its next claim to start a new
   * engine session. A retry under the key marks nothing again.
   */
  restart?: true;
  /**
   * A restart only: whoever asked was told that work which could not be saved
   * goes, and gives it up. Without it that work stays in the folder.
   */
  discardUnsaved?: true;
  /**
   * No person's stop: the session's code channel was archived, by the Slack
   * user named, if Slack named one. `principal` is the workspace alone. The
   * running turn is interrupted in the same transaction, and what is cut ends
   * for the archive, on one receipt that names no actor.
   */
  archived?: { bySlackUserId: string | null };
  /**
   * Takes back this turn's input alone, whose person moved it elsewhere: its
   * turn, one that goes on with it, and what it waits for an answer on. All
   * else the session does goes on, and `runningTurnId` is that turn's or null.
   */
  turn?: string;
};

export type StopQueuedResult =
  | { outcome: "not_found" }
  /** The caller may not control the session any more, judged under the locks. */
  | { outcome: "actor_inactive" }
  /** The caller may only view the session now, and did not start it. */
  | { outcome: "view_only" }
  | { outcome: "closed" }
  /**
   * A restart only: the session waits on a recovery decision, or is stopped
   * with nothing to resume from. Nothing was cancelled or marked.
   */
  | { outcome: "recovery_required" }
  /**
   * The key was used for the other of a stop and a restart on this session:
   * nothing was replayed, cancelled or marked.
   */
  | { outcome: "conflict" }
  | {
      outcome: "cancelled";
      /** How many queued turns were cancelled. */
      cancelled: number;
      /**
       * How many of the session's open waits were taken back, what it had
       * handed to other agents counted as one.
       */
      waits: number;
      /** The turn running now, the one to interrupt; null for none. */
      runningTurnId: string | null;
      /**
       * The stop closed the session: a task whose first turn never started,
       * so nothing is left to carry on.
       */
      closed: boolean;
      /**
       * Set when the caller may not control the session: the running turn
       * alone is stopped, and anything else may start the next.
       */
      turnAlone?: true;
      /**
       * Set when the caller may not control the session and turns they did
       * not ask for are still queued: the session goes on with those.
       */
      othersWait?: true;
      /**
       * A restart only: there is work that could not be saved. `kept`: its
       * files stay in the folder. `lost`: they may be gone.
       */
      unsaved?: "kept" | "lost";
    };

export interface SessionStops {
  /**
   * Cancels the session's queued input in one transaction, with the questions
   * its parked turns wait on and what it waits for outside, and names the turn
   * still running. A turn that carries on a parked one is the platform's, not
   * queued input, and stays. Someone who may stop the running turn but not
   * control the session cancels the input they alone sent, and never closes it.
   */
  cancelQueued(input: StopQueuedInput): Promise<StopQueuedResult>;
  /** Whether a stop under this key was made in any of these sessions. */
  stoppedIn(input: {
    sessionIds: readonly string[];
    idempotencyKey: string;
  }): Promise<boolean>;
}
