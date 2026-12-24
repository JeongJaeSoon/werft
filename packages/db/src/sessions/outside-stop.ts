import type { Database } from "../queries.ts";

/** A stop made away from the session's thread, which the thread is told once. */
export type OutsideStop = {
  sessionId: string;
  /**
   * `stopped`: the platform did it for a person, whose reason is not said.
   * `pause_failed`: the pause could not keep the session, which is active
   * again and goes on from the thread's next message.
   */
  kind: "paused" | "pause_failed" | "ended" | "interrupted" | "stopped";
  /** The turn a failed pause cut: its line is this one, not a second. */
  cutTurn?: number | null;
  actorUserId: string | null;
  /** One line per key. */
  key: string;
};

export type OutsideStopParticipation = {
  stoppedOutside(tx: Database, stop: OutsideStop): Promise<void>;
};
