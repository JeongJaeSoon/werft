import type { GitHubGrant } from "../../github/ports/github-gate.ts";
import type { GitHubApi } from "./github-api.ts";

/** A grant whose `api` is only what the holder calls. */
export type GrantWith<Api> = Omit<GitHubGrant, "api"> & {
  readonly api: Api;
};

// GitHubApi keeps one implementation; a service takes only what it calls.
// Each name is one thing a caller can ask the forge to do.

/** Repository metadata and file reads: the PR template and the push executor's default branch. */
export type RepositoryReadable = Pick<
  GitHubApi,
  "getRepository" | "getBranchHead" | "readTree" | "readBlob"
>;

export type PullRequestReadable = Pick<
  GitHubApi,
  | "getPullRequest"
  | "listPullRequestFileStatuses"
  | "findPullRequestForBranch"
  | "findPullRequestsForBranch"
  | "isAncestor"
>;

export type PullRequestWritable = Pick<
  GitHubApi,
  | "maxBodyLength"
  | "createPullRequest"
  | "updatePullRequestBody"
  | "setPullRequestState"
>;

export type PullRequestMergeable = Pick<GitHubApi, "mergePullRequest">;

export type Commentable = Pick<GitHubApi, "maxBodyLength" | "upsertComment">;

export type Reviewable = Pick<GitHubApi, "maxBodyLength" | "submitReview">;

export type WorkflowRunnable = Pick<
  GitHubApi,
  "dispatchWorkflow" | "getWorkflowRun" | "getCommitCi" | "rerunWorkflow"
>;
