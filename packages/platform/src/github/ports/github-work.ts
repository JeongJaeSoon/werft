/**
 * `holder` is the one session a pull request is the work of. A `guest` was
 * called to it for something else, and nothing here makes one yet.
 */
export const GITHUB_WORK_ROLES = ["holder", "guest"] as const;
export type GitHubWorkRole = (typeof GITHUB_WORK_ROLES)[number];

/** How a session came by a pull request. */
export const GITHUB_WORK_STARTS = ["opened", "mention", "taken_over"] as const;
export type GitHubWorkStart = (typeof GITHUB_WORK_STARTS)[number];

/** Why a pull request is no longer the session's work. */
export const GITHUB_WORK_ENDS = [
  "merged",
  "closed",
  "session_ended",
  // Another session has it now.
  "taken_over",
] as const;
export type GitHubWorkEnd = (typeof GITHUB_WORK_ENDS)[number];

/**
 * What came of a session taking over a pull request another one had, or had
 * had, as its work. `own`: it is this session's already. `busy`: the other is
 * at work, so nothing changed. `not_asked`: no person asked for the turn.
 * `unknown`: no session of the workspace ever had it.
 */
export type WorkTakenOver = "taken" | "own" | "busy" | "not_asked" | "unknown";

export interface GitHubWorkTakeOver {
  /**
   * Makes the open pull request the work of the session the attempt runs, and
   * in the same transaction ends what waited on it in the other session: its
   * waits, and the turns they queued. What had come in and no turn had taken
   * goes on to this one.
   */
  takeOver(input: {
    sessionId: string;
    attemptId: string;
    repositoryId: string;
    githubRepositoryId: number | null;
    number: number;
    /** Whether this session goes on with what comes in for it. */
    follow: boolean;
  }): Promise<WorkTakenOver>;
}

/**
 * How many commits pushed for failed checks may fail in a row, whatever for,
 * before the agent stops and a person is told.
 */
export const CI_FIXES_FAILED_MAX = 3;

/** How a session's failed checks have gone so far. */
export type CiFixes = {
  /** Fixes that failed in a row. */
  failed: number;
  /** The failure counted last; null while none stands. */
  last: number | null;
  stopped: boolean;
};

/**
 * What one more finished run of checks does to the count, by the number that
 * tells a failure from any other (`failure`), null for checks that passed.
 * The first failure is no failed fix. The same one read again counts once,
 * and once stopped only a person starts the count over.
 */
export function ciFixesAfter(before: CiFixes, failure: number | null): CiFixes {
  if (failure === null) return { ...before, failed: 0, last: null };
  if (before.stopped || failure === before.last) return before;
  const failed = before.last === null ? 0 : before.failed + 1;
  return { failed, last: failure, stopped: failed >= CI_FIXES_FAILED_MAX };
}
