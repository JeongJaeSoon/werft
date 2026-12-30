import type { Octokit } from "@octokit/core";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubHistoryCommit,
  type GitHubHistoryReads,
} from "@werft-ai/platform";

/** The periods GitHub's record of a branch is asked by, the shortest first. */
const PERIODS = [
  [1, "day"],
  [7, "week"],
  [30, "month"],
  [90, "quarter"],
  [365, "year"],
] as const;

const NO_COMMIT = /^0+$/;

/** GitHub lists no more commits of a pull request, and does not say so. */
const PULL_REQUEST_COMMITS = 250;

const historyCommitOf = ({
  sha,
  commit,
  author,
  committer,
}: {
  sha: string;
  commit: { message: string };
  author: { type?: string } | null;
  committer: { type?: string } | null;
}): GitHubHistoryCommit => ({
  sha,
  message: commit.message,
  byPeople: author?.type === "User" && committer?.type === "User",
});

export function historyReadsOf(
  client: Octokit,
  target: { owner: string; repo: string },
  headers: { authorization: string },
  quiet: <T>(what: string, send: () => Promise<T>) => Promise<T>,
): GitHubHistoryReads {
  const asked = { ...target, headers };
  return {
    async files(commitSha) {
      const { data } = await quiet("tree read", () =>
        client.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
          ...asked,
          tree_sha: commitSha,
          recursive: "1",
        }),
      );
      return {
        files: data.tree.flatMap(({ path, mode, sha, size }) =>
          path && sha && (mode === "100644" || mode === "100755")
            ? [{ path, sha, size: size ?? null }]
            : [],
        ),
        whole: data.truncated === false,
      };
    },
    async headBefore(branch, days) {
      const period = PERIODS.find(([covers]) => days <= covers)?.[1];
      if (period === undefined) return null;
      const { data } = await quiet("branch activity read", () =>
        client.request("GET /repos/{owner}/{repo}/activity", {
          ...asked,
          ref: `refs/heads/${branch}`,
          time_period: period,
          direction: "asc",
          per_page: 1,
        }),
      );
      const [first] = data;
      if (first === undefined) return "unmoved";
      return NO_COMMIT.test(first.before) ? null : { commitSha: first.before };
    },
    async commitsBetween(base, head, atMost) {
      const found = new Set<string>();
      for (let page = 1; ; page += 1) {
        const { data } = await quiet("commit comparison", () =>
          client.request("GET /repos/{owner}/{repo}/compare/{basehead}", {
            ...asked,
            basehead: `${base}...${head}`,
            per_page: GITHUB_PAGE_ITEMS,
            page,
          }),
        );
        if (data.total_commits > atMost) return null;
        for (const { sha } of data.commits) found.add(sha);
        if (data.commits.length < GITHUB_PAGE_ITEMS) return found;
      }
    },
    async commitsTouching(head, path) {
      const { data } = await quiet("file history read", () =>
        client.request("GET /repos/{owner}/{repo}/commits", {
          ...asked,
          sha: head,
          path,
          per_page: GITHUB_PAGE_ITEMS,
        }),
      );
      return data.map(historyCommitOf);
    },
    async commitsOfPullRequest(pullRequest) {
      const found: GitHubHistoryCommit[] = [];
      for (let page = 1; ; page += 1) {
        const { data } = await quiet("pull request commit read", () =>
          client.request(
            "GET /repos/{owner}/{repo}/pulls/{pull_number}/commits",
            {
              ...asked,
              pull_number: pullRequest,
              per_page: GITHUB_PAGE_ITEMS,
              page,
            },
          ),
        );
        found.push(...data.map(historyCommitOf));
        if (found.length >= PULL_REQUEST_COMMITS) return null;
        if (data.length < GITHUB_PAGE_ITEMS) return found;
      }
    },
    async pullRequestsOfCommit(commitSha) {
      const { data } = await quiet("commit pull request read", () =>
        client.request("GET /repos/{owner}/{repo}/commits/{commit_sha}/pulls", {
          ...asked,
          commit_sha: commitSha,
          per_page: GITHUB_PAGE_ITEMS,
        }),
      );
      return data.map(({ number, merged_at, base, head }) => ({
        number,
        merged: merged_at !== null,
        base: base.ref,
        head: head.ref,
        headRepositoryId: head.repo ? Number(head.repo.id) : null,
      }));
    },
    async mergedByPerson(pullRequest) {
      const { data } = await quiet("pull request read", () =>
        client.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
          ...asked,
          pull_number: pullRequest,
        }),
      );
      return data.merged_by?.type === "User" && data.auto_merge === null;
    },
  };
}
