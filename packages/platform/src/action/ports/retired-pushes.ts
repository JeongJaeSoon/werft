/**
 * One push, or the opening of its pull request, that an earlier version had
 * begun and nobody ended: only GitHub knows what became of it.
 */
export type RetiredSend = {
  id: string;
  ownerId: string;
  sessionId: string;
  repositoryId: string;
  branch: string;
  commit: string;
  /** What was being sent: the commit, or the pull request of a pushed one. */
  of: "push" | "pull_request";
  /** Fences the end: a claim taken over writes nothing. */
  attempt: number;
};

/** What GitHub says of a {@link RetiredSend}. */
export type RetiredSendFound =
  /** What the branch holds; null when it is not there. */
  | { of: "push"; head: string | null }
  | {
      of: "pull_request";
      pullRequest: { number: number; url: string; base: string } | null;
    }
  /** GitHub did not say. */
  | { of: "unknown" };

/**
 * The push requests, push intents and pull request bookings of the version
 * before a session's own `git push`. Nothing sends them any more: each is
 * ended here and put on the session's push record, under its own id, so that
 * the session goes on from what did reach GitHub. No thread is written to
 * and no turn is started.
 */
export interface RetiredPushStore {
  /**
   * Ends what waited to be sent, a session at a time, and copies what was
   * pushed. Returns how many it put on record.
   */
  endWaiting(): Promise<number>;
  /**
   * Leases the oldest send whose sender is gone, or null. An earlier server
   * still running takes no row this holds.
   */
  claimSend(leaseMs: number): Promise<RetiredSend | null>;
  /** Ends a claimed send by what GitHub said. */
  endSend(send: RetiredSend, found: RetiredSendFound): Promise<void>;
}
