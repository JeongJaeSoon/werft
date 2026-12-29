import type { Octokit } from "@octokit/core";
import type { GitHubApi } from "@werft-ai/platform";

/** The answer to one comment of a pull request's review, in its thread. */
export function reviewRepliesOf(deps: {
  call: <T>(what: string, send: () => Promise<T>) => Promise<T>;
  /** `guardedWrites`' request. */
  write: Octokit["request"];
  target: { owner: string; repo: string };
  headers: { authorization: string };
}): Pick<GitHubApi, "replyToReviewComment"> {
  const { call, write, target, headers } = deps;
  return {
    async replyToReviewComment(number, commentId, body) {
      return await call("pull request review reply", async () => {
        const { data } = await write(
          "POST /repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies",
          {
            ...target,
            pull_number: number,
            comment_id: commentId,
            body,
            headers,
            // A blind retry would post it twice.
            request: { retries: 0 },
          },
        );
        return { id: Number(data.id), url: data.html_url, created: true };
      });
    },
  };
}
