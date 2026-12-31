import type { GitHubMentionGate } from "../ports/github-gate.ts";
import type { GitHubMentionStore } from "../ports/github-mention-store.ts";
import { isCall } from "./mention-calls.ts";

/** A review, by GitHub's own number, on a pull request of a repository. */
export type ReviewAt = {
  repositoryId: string;
  number: number;
  reviewId: number;
};

/**
 * Whether every comment of a review is a call of its own. GitHub makes a
 * review of each comment on a line, so a session that hears of the review
 * would do once more what it is asked to by the call.
 */
export function createCallsOfReview(deps: {
  store: Pick<
    GitHubMentionStore,
    "calledAt" | "agentOfAnswer" | "guests" | "writtenThrough"
  >;
  gate: GitHubMentionGate;
}) {
  const { store, gate } = deps;
  return async ({
    repositoryId,
    number,
    reviewId,
  }: ReviewAt): Promise<boolean> => {
    const called = await store.calledAt(repositoryId);
    if (called === null) return false;
    const { workspaceId, slug } = called;
    const work = await gate.mentionWork(
      { workspaceId, repositoryId },
      async () => {},
    );
    if (work === null) return false;
    const { api } = work;
    const { words, more } = await api.listReviewWords(number, reviewId);
    if (more || words.length === 0) return false;
    const { id: githubRepositoryId } = await api.getRepository();
    const item = { workspaceId, repositoryId, githubRepositoryId, number };
    for (const one of words) {
      if (!(await isCall({ api, store }, item, one, slug))) return false;
    }
    return true;
  };
}
