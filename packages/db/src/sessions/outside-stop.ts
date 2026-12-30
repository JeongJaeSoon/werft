import type { Database } from "../queries.ts";
import type { ClosedWorkParticipation } from "./handed-participation.ts";

/** A stop made away from the session's thread, which the thread is told once. */
export type OutsideStop = {
  sessionId: string;
  /**
   * `stopped`: the platform did it for a person, whose reason is not said.
   * `source_deleted`: the post the work came from is gone, for good.
   * `pause_failed`: the pause could not keep the session, which is active
   * again and goes on from the thread's next message. `pause_blocked`: nor
   * can it go on from there; the session waits for a person on the web.
   * `unanswered`: no worker got to its first request, and the thread's next
   * message starts it over.
   */
  kind:
    | "unanswered"
    | "paused"
    | "pause_failed"
    | "pause_blocked"
    | "ended"
    | "interrupted"
    | "stopped"
    | "source_deleted";
  /** The turn a failed pause cut: its line is this one, not a second. */
  cutTurn?: number | null;
  /** It stopped what an ended turn left running, not the turn. */
  leftWork?: true;
  actorUserId: string | null;
  /** One line per key. */
  key: string;
};

export type OutsideStopParticipation = ClosedWorkParticipation & {
  stoppedOutside(tx: Database, stop: OutsideStop): Promise<void>;
};
