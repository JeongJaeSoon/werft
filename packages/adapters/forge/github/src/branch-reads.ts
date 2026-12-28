import type { Octokit } from "@octokit/core";
import { type GitHubApi, GitHubCallError } from "@werft-ai/platform";
import { historyReadsOf } from "./history-reads.ts";

/** A repository's branches, and what was opened from them, as one grant reads them. */
export function branchReadsOf(
  client: Octokit,
  target: { owner: string; repo: string },
  headers: { authorization: string },
  quiet: <T>(what: string, send: () => Promise<T>) => Promise<T>,
): Pick<
  GitHubApi,
  | "getBranchHead"
  | "getTagTarget"
  | "hasBranch"
  | "hasCommit"
  | "history"
  | "pullRequestsOpenedFrom"
> {
  const read = (branch: string) =>
    quiet("branch read", () =>
      client.request("GET /repos/{owner}/{repo}/branches/{branch}", {
        ...target,
        branch,
        headers,
      }),
    );
  return {
    history: historyReadsOf(client, target, headers, quiet),
    async getBranchHead(branch) {
      const { data } = await read(branch);
      const treeSha = data.commit.commit.tree.sha;
      if (typeof data.commit.sha !== "string" || typeof treeSha !== "string") {
        throw new GitHubCallError("branch read", null, null);
      }
      return { commitSha: data.commit.sha, treeSha };
    },
    async hasBranch(branch) {
      try {
        // GitHub answers a renamed branch under its new name, and a name
        // like `..` with whatever that path is.
        return (await read(branch)).data.name === branch;
      } catch (error) {
        if (error instanceof GitHubCallError && error.status === 404) {
          return false;
        }
        throw error;
      }
    },
    async pullRequestsOpenedFrom(branch) {
      const { data } = await quiet("pull request lookup", () =>
        client.request("GET /repos/{owner}/{repo}/pulls", {
          ...target,
          head: `${target.owner}:${branch}`,
          state: "all",
          sort: "created",
          direction: "desc",
          per_page: 100,
          headers,
        }),
      );
      return data.map((pull) => ({
        number: pull.number,
        url: pull.html_url,
        title: pull.title,
        base: pull.base.ref,
        openedAt: new Date(pull.created_at),
      }));
    },
    async getTagTarget(tag) {
      try {
        const { data } = await quiet("tag read", () =>
          client.request("GET /repos/{owner}/{repo}/git/ref/{ref}", {
            ...target,
            ref: `tags/${tag}`,
            headers,
          }),
        );
        return data.object.sha;
      } catch (error) {
        if (error instanceof GitHubCallError && error.status === 404) {
          return null;
        }
        throw error;
      }
    },
    async hasCommit(sha) {
      try {
        await quiet("commit read", () =>
          client.request("GET /repos/{owner}/{repo}/git/commits/{commit_sha}", {
            ...target,
            commit_sha: sha,
            headers,
          }),
        );
        return true;
      } catch (error) {
        if (error instanceof GitHubCallError && error.status === 404) {
          return false;
        }
        throw error;
      }
    },
  };
}
