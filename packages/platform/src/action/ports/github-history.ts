/** A file under a commit, by its path from the root. */
export type GitHubTreeFile = {
  path: string;
  sha: string;
  size: number | null;
};

export type GitHubHistoryCommit = {
  sha: string;
  message: string;
  /** GitHub has its author and its committer as people's accounts. */
  byPeople: boolean;
};

/** A pull request a commit is part of. */
export type GitHubCommitPullRequest = {
  number: number;
  merged: boolean;
  base: string;
  head: string;
  /** Null when the repository it came from is gone. */
  headRepositoryId: number | null;
};

/**
 * How a branch came to be as it is. A commit's own dates are its maker's to
 * set, so time is read only from GitHub's record of the branch. Each is a
 * few requests; failures are GitHubCallError.
 */
export interface GitHubHistoryReads {
  /**
   * The files under a commit, links and submodules left out. Of a very large
   * tree GitHub leaves some out, and then they are not `whole`.
   */
  files(
    commitSha: string,
  ): Promise<{ files: GitHubTreeFile[]; whole: boolean }>;
  /**
   * The commit the branch was on at least `days` ago. "unmoved" when that is
   * the one it is on, and null when GitHub does not say: it was made since,
   * or `days` is past the year GitHub answers for.
   */
  headBefore(
    branch: string,
    days: number,
  ): Promise<{ commitSha: string } | "unmoved" | null>;
  /** What `head` has and `base` has not; null for more than `atMost`. */
  commitsBetween(
    base: string,
    head: string,
    atMost: number,
  ): Promise<Set<string> | null>;
  /** The latest commits up to `head` that changed `path`, 100 at most. */
  commitsTouching(head: string, path: string): Promise<GitHubHistoryCommit[]>;
  /** Needs `pull_requests: read`. */
  pullRequestsOfCommit(commitSha: string): Promise<GitHubCommitPullRequest[]>;
  /**
   * What a pull request brought in, as it was before a squash. Null for more
   * than GitHub lists. Needs `pull_requests: read`.
   */
  commitsOfPullRequest(
    pullRequest: number,
  ): Promise<GitHubHistoryCommit[] | null>;
  /**
   * Whether a person merged it themselves: no bot did, and no auto-merge
   * was left on. Needs `pull_requests: read`.
   */
  mergedByPerson(pullRequest: number): Promise<boolean>;
}
