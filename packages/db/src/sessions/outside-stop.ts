import type { Database } from "../queries.ts";

/** A stop made away from the session's thread, which the thread is told once. */
export type OutsideStop = {
  sessionId: string;
  /** `stopped`: the platform did it for a person, whose reason is not said. */
  kind: "paused" | "ended" | "interrupted" | "stopped";
  actorUserId: string | null;
  /** One line per key. */
  key: string;
};

export type OutsideStopParticipation = {
  stoppedOutside(tx: Database, stop: OutsideStop): Promise<void>;
};
