/**
 * A name on GitHub, short, and what it is there. The default branch is told
 * apart as GitHub names it at that moment: agents may run what it holds.
 */
export type PushedName = {
  name: string;
  kind: "branch" | "default_branch" | "tag";
};

/**
 * The names an agent has pushed to or merged into, which run no workflow for
 * an agent. Kept by the repository's own number at GitHub and the name, so
 * neither a deleted session nor a repository renamed or registered again
 * forgets one.
 */
export interface AgentPushedBranches {
  /**
   * Records the name ahead of the send, so that a push whose end is not known
   * counts too. False while a run is being started on it: the push then does
   * not go. The default branch takes a push at any time.
   */
  markPushed(githubRepositoryId: number, pushed: PushedName): Promise<boolean>;
  /**
   * The same ahead of a merge into the branch, which counts until
   * {@link endMerge} says that nothing merged.
   */
  startMerge(githubRepositoryId: number, into: PushedName): Promise<boolean>;
  /** `merged` is also true of a merge whose end is not known. */
  endMerge(
    githubRepositoryId: number,
    branch: string,
    merged: boolean,
  ): Promise<void>;
  /**
   * False when an agent has ever pushed to the name or merged into it; for
   * the default branch, only when it pushed a tag of the same name. True
   * keeps both off it for a minute, so that none comes between this answer and
   * the run, which is sent well within it or not at all.
   */
  holdForRun(githubRepositoryId: number, run: PushedName): Promise<boolean>;
}
