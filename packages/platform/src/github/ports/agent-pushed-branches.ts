/**
 * The branches an agent has pushed to, which run no workflow for an agent.
 * Kept by the repository's own number at GitHub and the branch's name, so
 * neither a deleted session nor a repository renamed or registered again
 * forgets one.
 */
export interface AgentPushedBranches {
  /**
   * Records the branch ahead of the send, so that a push whose end is not
   * known counts too. Rejects while a run is being started on it, or when it
   * cannot be recorded: the push then does not go.
   */
  markPushed(githubRepositoryId: number, branch: string): Promise<void>;
  /**
   * False when an agent has ever pushed to the branch. True keeps a push off
   * it for a moment, so that none comes between this answer and the run.
   */
  holdForRun(githubRepositoryId: number, branch: string): Promise<boolean>;
}
