import type { Octokit } from "@octokit/core";
import { GITHUB_PAGE_ITEMS, type GitHubHistoryReads } from "@werft-ai/platform";

/** The periods GitHub's record of a branch is asked by, the shortest first. */
const PERIODS = [
  [1, "day"],
  [7, "week"],
  [30, "month"],
  [90, "quarter"],
  [365, "year"],
] as const;

const NO_COMMIT = /^0+$/;

/** How a branch came to be as it is, as one grant reads it. */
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
      return data.tree.flatMap(({ path, mode, sha, size }) =>
        path && sha && (mode === "100644" || mode === "100755")
          ? [{ path, sha, size: size ?? null }]
          : [],
      );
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
      return data.map(({ sha, commit, author, committer }) => ({
        sha,
        message: commit.message,
        byPeople: author?.type === "User" && committer?.type === "User",
      }));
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
      return (
        data.merged &&
        data.merged_by?.type === "User" &&
        data.auto_merge === null
      );
    },
  };
}
