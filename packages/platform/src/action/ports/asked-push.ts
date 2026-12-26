/**
 * A push an earlier version was asked for, with what became of it, as a wait
 * on it reads it.
 */
export type AskedPush = {
  repositoryId: string;
  branch: string;
  /**
   * The pull request it opened, or the session's open one from the same
   * branch; null while there is none.
   */
  pullRequestNumber: number | null;
  /** Whether a pull request is to be opened once it is pushed. */
  pullRequestAsked: boolean;
  /** Why it was not pushed, as a code; null while it may be, or was. */
  failure: string | null;
  /** Why its pull request will not open, though it was pushed. */
  pullRequestFailure: string | null;
  /** It was cancelled because its turn ended without completing. */
  turnCut: boolean;
  /** Pushed, whatever became of its pull request. */
  pushed: boolean;
};
