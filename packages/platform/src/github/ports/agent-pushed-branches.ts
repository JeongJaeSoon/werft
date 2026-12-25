/**
 * The branches an agent has pushed to or merged into, which run no workflow
 * for an agent. Kept by the repository's own number at GitHub and the branch's
 * name, so neither a deleted session nor a repository renamed or registered
 * again forgets one.
 */
export interface AgentPushedBranches {
  /**
   * Records the branch ahead of the send, so that a push whose end is not
   * known counts too. False while a run is being started on it: the push then
   * does not go.
   */
  markPushed(githubRepositoryId: number, branch: string): Promise<boolean>;
  /**
   * The same ahead of a merge into the branch, which counts until
   * {@link endMerge} says that nothing merged.
   */
  startMerge(githubRepositoryId: number, branch: string): Promise<boolean>;
  /** `merged` is also true of a merge whose end is not known. */
  endMerge(
    githubRepositoryId: number,
    branch: string,
    merged: boolean,
  ): Promise<void>;
  /**
   * False when an agent has ever pushed to the branch or merged into it. True
   * keeps both off it for a minute, so that none comes between this answer and
   * the run, which is sent well within it or not at all.
   */
  holdForRun(githubRepositoryId: number, branch: string): Promise<boolean>;
}
