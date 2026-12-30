import type { GitHubApi } from "./github-api.ts";

// GitHubApi keeps one implementation; a service takes only what it calls.
// Each name is one thing a caller can ask the forge to do.

/** Repository metadata and file reads: the PR template and the push executor's default branch. */
export type RepositoryReadable = Pick<
  GitHubApi,
  | "getRepository"
  | "getBranchHead"
  | "getTagTarget"
  | "hasBranch"
  | "hasCommit"
  | "readTree"
  | "readBlob"
>;

export type PullRequestReadable = Pick<
  GitHubApi,
  | "getPullRequest"
  | "itemState"
  | "listPullRequestFileStatuses"
  | "listPullRequestFiles"
  | "findPullRequestForBranch"
  | "pullRequestsOpenedFrom"
  | "isAncestor"
>;

export type PullRequestWritable = Pick<
  GitHubApi,
  "maxBodyLength" | "createPullRequest" | "updatePullRequest"
>;

export type PullRequestMergeable = Pick<
  GitHubApi,
  "getMergeConditions" | "mergePullRequest"
>;

export type Commentable = Pick<GitHubApi, "maxBodyLength" | "upsertComment">;

/** Comments on a line, as a review leaves them, answered where they are. */
export type ReviewCommentRepliable = Pick<
  GitHubApi,
  "maxBodyLength" | "replyToReviewComment"
>;

export type Reviewable = Pick<GitHubApi, "maxBodyLength" | "submitReview">;

export type WorkflowRunnable = Pick<
  GitHubApi,
  | "dispatchWorkflow"
  | "getWorkflowRun"
  | "getCommitCi"
  | "hasActiveWorkflow"
  | "rerunWorkflow"
>;

/** The reviews a pull request has, and what their authors may do in its repository. */
export type ReviewReadable = Pick<
  GitHubApi,
  | "listPullRequestReviews"
  | "reviewHasComments"
  | "listPullRequestComments"
  | "getRepositoryPermission"
  | "unchangedReads"
>;

/** What changed in a repository since someone last looked. */
export type ChangeReadable = Pick<
  GitHubApi,
  | "lastChangedItem"
  | "listItemTimeline"
  | "listItemEdits"
  | "listWorkflowRuns"
  | "checkedByActionsAlone"
  | "listOpenPullRequestHeads"
>;

/** How a branch came to be as it is. */
export type HistoryReadable = Pick<GitHubApi, "history">;

/** What Dependabot alerts of in a repository. */
export type DependabotAlertsReadable = Pick<GitHubApi, "getDependabotAlerts">;

/** A run's jobs and a job's log. */
export type WorkflowLogReadable = Pick<
  GitHubApi,
  "listWorkflowRunJobs" | "readJobLog"
>;
