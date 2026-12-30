import { isIP } from "node:net";
import type { Octokit } from "@octokit/core";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubApi,
  type GitHubWorkflowRun,
} from "@werft-ai/platform";
import { statusOf } from "./once-failure.ts";

// A repository's CI, and a pull request's files and reviews, as one grant
// reads them.

type CiReads = Pick<
  GitHubApi,
  | "getWorkflowRun"
  | "getCommitCi"
  | "hasActiveWorkflow"
  | "listWorkflowRuns"
  | "checkedByActionsAlone"
  | "listOpenPullRequestHeads"
  | "listPullRequestFiles"
  | "listPullRequestReviews"
  | "listPullRequestComments"
  | "reviewHasComments"
  | "getRepositoryPermission"
  | "listWorkflowRunJobs"
  | "readJobLog"
>;

/**
 * Why the address GitHub hands a log on to is not fetched; null when it may
 * be. Only https on its own port, to a host by name with no user in it: the
 * address is GitHub's word, and no credential goes with it.
 */
export function logAddressRefusal(location: string): string | null {
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return "not_a_url";
  }
  if (url.protocol !== "https:") return "not_https";
  if (url.username !== "" || url.password !== "") return "userinfo";
  if (url.port !== "") return "port";
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) return "ip_literal";
  return null;
}

const HANDED_ON = new Set([301, 302, 303, 307, 308]);

export function ciReadsOf(deps: {
  /** Retried and paced, for the reads a session makes. */
  client: Octokit;
  /** One request each, never retried or held back. */
  once: Octokit;
  /** Both, for what a wait reads again and again (conditional-reads.ts). */
  again?: { client: Octokit; once: Octokit };
  quiet: <T>(what: string, send: () => Promise<T>) => Promise<T>;
  /** A one-request call's failure, from an octokit error or its look-alike. */
  failed: (what: string, error: unknown) => Error;
  send: typeof fetch;
  apiBase: string;
  target: { owner: string; repo: string };
  headers: { authorization: string };
  timeoutMs: number;
}): CiReads {
  const { client, once, quiet, failed, target, headers } = deps;
  const { again = { client, once } } = deps;

  // A response not taken, in the shape onceFailure reads an octokit error.
  const refusedBy = (response: Response) => ({
    status: response.status,
    response: { headers: Object.fromEntries(response.headers) },
  });

  return {
    async getWorkflowRun(runId): Promise<GitHubWorkflowRun> {
      const { data } = await quiet("workflow run lookup", () =>
        client.request("GET /repos/{owner}/{repo}/actions/runs/{run_id}", {
          ...target,
          run_id: runId,
          headers,
        }),
      );
      return {
        id: Number(data.id),
        path: data.path,
        head_branch: data.head_branch ?? null,
        status: data.status ?? null,
        conclusion: data.conclusion ?? null,
        html_url: data.html_url,
      };
    },
    async getCommitCi(sha, perPage) {
      const [checks, runs] = await Promise.all([
        quiet("check run lookup", () =>
          again.client.request(
            "GET /repos/{owner}/{repo}/commits/{ref}/check-runs",
            { ...target, ref: sha, per_page: perPage, headers },
          ),
        ),
        quiet("workflow run lookup", () =>
          again.client.request("GET /repos/{owner}/{repo}/actions/runs", {
            ...target,
            head_sha: sha,
            per_page: perPage,
            headers,
          }),
        ),
      ]);
      return {
        checkRuns: checks.data.check_runs.map((run) => ({
          ranAs: String(run.id),
          name: run.name,
          status: run.status ?? null,
          conclusion: run.conclusion ?? null,
          html_url: run.html_url ?? null,
        })),
        workflowRuns: runs.data.workflow_runs.map((run) => ({
          id: Number(run.id),
          ranAs: `${run.id}/${run.run_attempt ?? 1}`,
          name: run.name ?? run.path,
          status: run.status ?? null,
          conclusion: run.conclusion ?? null,
          html_url: run.html_url,
        })),
        truncated:
          checks.data.total_count > checks.data.check_runs.length ||
          runs.data.total_count > runs.data.workflow_runs.length,
      };
    },
    async hasActiveWorkflow() {
      const { data } = await quiet("workflow lookup", () =>
        client.request("GET /repos/{owner}/{repo}/actions/workflows", {
          ...target,
          per_page: 100,
          headers,
        }),
      );
      return data.workflows.some(({ state }) => state === "active");
    },
    async listWorkflowRuns() {
      try {
        const { data } = await once.request(
          "GET /repos/{owner}/{repo}/actions/runs",
          { ...target, per_page: GITHUB_PAGE_ITEMS, headers },
        );
        return {
          runs: data.workflow_runs.map((run) => ({
            id: Number(run.id),
            attempt: run.run_attempt ?? 1,
            status: run.status ?? null,
            conclusion: run.conclusion ?? null,
            createdAt: new Date(run.created_at),
          })),
          total: data.total_count,
        };
      } catch (error) {
        throw failed("workflow runs read", error);
      }
    },
    async checkedByActionsAlone(ref) {
      try {
        const { data } = await once.request(
          "GET /repos/{owner}/{repo}/commits/{ref}/check-runs",
          { ...target, ref, per_page: GITHUB_PAGE_ITEMS, headers },
        );
        return (
          data.total_count === data.check_runs.length &&
          data.check_runs.every(({ app }) => app?.slug === "github-actions")
        );
      } catch (error) {
        throw failed("check runs read", error);
      }
    },
    async listOpenPullRequestHeads(atMost, into) {
      try {
        const { data } = await once.request("GET /repos/{owner}/{repo}/pulls", {
          ...target,
          state: "open",
          per_page: atMost,
          ...into,
          headers,
        });
        return data.map(({ head }) => head.sha);
      } catch (error) {
        throw failed("open pull requests read", error);
      }
    },
    async listPullRequestFiles(number, page) {
      try {
        const { data } = await once.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}/files",
          {
            ...target,
            pull_number: number,
            per_page: GITHUB_PAGE_ITEMS,
            page,
            headers,
          },
        );
        return {
          files: data.map((file) => ({
            filename: file.filename,
            previousFilename: file.previous_filename ?? null,
            status: file.status,
            additions: file.additions,
            deletions: file.deletions,
            patch: file.patch ?? null,
          })),
        };
      } catch (error) {
        throw failed("pull request files read", error);
      }
    },
    async listPullRequestReviews(number, page) {
      try {
        const { data } = await again.once.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews",
          {
            ...target,
            pull_number: number,
            per_page: GITHUB_PAGE_ITEMS,
            page,
            headers,
          },
        );
        return {
          reviews: data.flatMap((review) =>
            review.submitted_at === undefined
              ? []
              : [
                  {
                    id: Number(review.id),
                    author:
                      review.user === null
                        ? null
                        : {
                            login: review.user.login,
                            isBot: review.user.type !== "User",
                          },
                    state: review.state,
                    submittedAt: new Date(review.submitted_at),
                    hasBody: review.body.trim() !== "",
                  },
                ],
          ),
          more: data.length === GITHUB_PAGE_ITEMS,
        };
      } catch (error) {
        throw failed("pull request reviews read", error);
      }
    },
    async listPullRequestComments(number, since, page) {
      try {
        const { data } = await again.once.request(
          "GET /repos/{owner}/{repo}/issues/{issue_number}/comments",
          {
            ...target,
            issue_number: number,
            since: since.toISOString(),
            per_page: GITHUB_PAGE_ITEMS,
            page,
            headers,
          },
        );
        return {
          comments: data.map((comment) => ({
            id: Number(comment.id),
            author:
              comment.user == null
                ? null
                : {
                    login: comment.user.login,
                    isBot: comment.user.type !== "User",
                  },
            createdAt: new Date(comment.created_at),
          })),
          more: data.length === GITHUB_PAGE_ITEMS,
        };
      } catch (error) {
        throw failed("pull request comments read", error);
      }
    },
    async reviewHasComments(number, reviewId) {
      try {
        const { data } = await again.once.request(
          "GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/comments",
          {
            ...target,
            pull_number: number,
            review_id: reviewId,
            per_page: 1,
            headers,
          },
        );
        return data.length > 0;
      } catch (error) {
        throw failed("pull request review comments read", error);
      }
    },
    async getRepositoryPermission(login) {
      try {
        const { data } = await again.once.request(
          "GET /repos/{owner}/{repo}/collaborators/{username}/permission",
          { ...target, username: login, headers },
        );
        const { permission } = data;
        return permission === "admin" ||
          permission === "write" ||
          permission === "read"
          ? permission
          : "none";
      } catch (error) {
        // No such account any more.
        if (statusOf(error) === 404) return "none";
        throw failed("repository permission read", error);
      }
    },
    async listWorkflowRunJobs(runId, page) {
      try {
        const { data } = await once.request(
          "GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs",
          {
            ...target,
            run_id: runId,
            filter: "latest",
            per_page: GITHUB_PAGE_ITEMS,
            page,
            headers,
          },
        );
        return {
          jobs: data.jobs.map((job) => ({
            id: Number(job.id),
            runId: Number(job.run_id),
            name: job.name,
            status: job.status ?? null,
            conclusion: job.conclusion ?? null,
          })),
          total: data.total_count,
        };
      } catch (error) {
        throw failed("workflow run jobs read", error);
      }
    },
    async readJobLog(jobId, signal) {
      const what = "job log read";
      const within = () =>
        AbortSignal.any([signal, AbortSignal.timeout(deps.timeoutMs)]);
      let asked: Response;
      try {
        asked = await deps.send(
          `${deps.apiBase}/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/actions/jobs/${jobId}/logs`,
          {
            headers: {
              ...headers,
              accept: "application/vnd.github+json",
              "user-agent": "Werft",
            },
            redirect: "manual",
            signal: within(),
          },
        );
      } catch (error) {
        throw failed(what, error);
      }
      const location = asked.headers.get("location");
      await asked.body?.cancel();
      if (!HANDED_ON.has(asked.status) || location === null) {
        throw failed(what, refusedBy(asked));
      }
      const refusal = logAddressRefusal(location);
      if (refusal !== null) {
        throw failed(`${what} (${refusal})`, { status: null });
      }
      let log: Response;
      try {
        // No credential: the address carries its own short-lived grant.
        log = await deps.send(location, {
          headers: { "user-agent": "Werft" },
          redirect: "error",
          signal: within(),
        });
      } catch (error) {
        throw failed(what, error);
      }
      if (!log.ok || log.body === null) {
        await log.body?.cancel();
        throw failed(what, refusedBy(log));
      }
      return log.body;
    },
  };
}
