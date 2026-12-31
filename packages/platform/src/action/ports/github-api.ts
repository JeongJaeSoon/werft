import type {
  GitHubReviewEvent,
  PullRequestMergeMethod,
} from "@werft-ai/contracts";
import type {
  ForgeComment,
  ForgePullRequest,
  ForgePullRequestDetail,
  ForgeRepository,
} from "./forge.ts";
import type { GitHubHistoryReads } from "./github-history.ts";

export type GitHubWorkflowRun = {
  id: number;
  path: string;
  head_branch: string | null;
  status: string | null;
  conclusion: string | null;
  html_url: string;
};

/** One check run or workflow run of a commit. */
export type GitHubCiRun = {
  name: string;
  status: string | null;
  conclusion: string | null;
  html_url: string | null;
  /** Which run it is: another once it was run again. */
  ranAs?: string;
};

/** The first page of a commit's check runs and of its workflow runs. */
export type GitHubCommitCi = {
  checkRuns: GitHubCiRun[];
  workflowRuns: (GitHubCiRun & { id: number })[];
  /** GitHub holds more than the page of either list. */
  truncated: boolean;
};

/** A response's `x-ratelimit-*` and `retry-after` headers; null when absent. */
export type GitHubRateLimit = {
  limit: number | null;
  remaining: number | null;
  reset: Date | null;
  retryAfterSeconds: number | null;
};

/** How many items one page of a GitHub list holds, as these reads ask. */
export const GITHUB_PAGE_ITEMS = 100;

/** One changed file of a pull request, as GitHub lists them. */
export type GitHubPullRequestFile = {
  filename: string;
  /** The name it had before, when it was renamed or copied. */
  previousFilename: string | null;
  status: string;
  additions: number;
  deletions: number;
  /** Null when GitHub gives none: a binary file, or a diff too large. */
  patch: string | null;
};

/** A submitted review of a pull request, without what it says. */
export type GitHubPullRequestReview = {
  id: number;
  /** Null when GitHub no longer has the account. */
  author: { login: string; isBot: boolean } | null;
  /** GitHub's word for it: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`. */
  state: string;
  submittedAt: Date;
  /** Whether it says anything as a whole, apart from its comments on lines. */
  hasBody: boolean;
};

/** A comment on a pull request as a whole, without what it says. */
export type GitHubPullRequestComment = {
  id: number;
  author: GitHubPullRequestReview["author"];
  createdAt: Date;
};

/** What a person may do in a repository, by every way they were given it. */
export type GitHubRepositoryPermission = "admin" | "write" | "read" | "none";

/**
 * One entry of an issue's or pull request's timeline. `isBot`: GitHub's word
 * for the account; `appId`: the App the change was made through.
 */
export type GitHubTimelineEntry = {
  /** GitHub's word for it: `commented`, `labeled`, `cross-referenced`. */
  event: string;
  /**
   * When GitHub took it. Null when it does not say: a commit's own dates are
   * its maker's, and it may be pushed long after them.
   */
  at: Date | null;
  /** Null when GitHub names no account, as for a commit. */
  actor: GitHubActor | null;
  appId: number | null;
  /** Its commit's sha, or GitHub's id of it. */
  key: string;
  /** Who made its commit last, by email; null for anything else. */
  email: string | null;
  /** The node id of its words, when they may have been edited since. */
  editable: string | null;
};

export type GitHubActor = { login: string; isBot: boolean };

/** The edits of one text on an issue or pull request, its own included. */
export type GitHubTextEdits = {
  id: string;
  /** The latest of them, each with GitHub's time and who made it. */
  latest: { at: Date; editor: GitHubActor | null }[];
  /** How many GitHub has. */
  total: number;
};

/** A workflow run as its repository's list of runs holds it. */
export type GitHubListedRun = {
  id: number;
  attempt: number;
  status: string | null;
  conclusion: string | null;
  createdAt: Date;
};

/** One job of a workflow run. */
export type GitHubWorkflowJob = {
  id: number;
  runId: number;
  name: string;
  status: string | null;
  conclusion: string | null;
};

/**
 * What GitHub says a pull request has, and what its base branch asks for, by
 * rulesets and branch protection together. A null is what it did not say.
 */
export type GitHubMergeConditions = {
  /** Null when GitHub asks for no review, too. */
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  /** The latest review of each person who may write there. */
  reviews: { approvals: number; changesRequestedBy: string[] } | null;
  /** `more`: it has conversations that were not read. */
  conversations: { unresolved: number; more: boolean } | null;
  /** By how many commits the head is behind the base branch. */
  behindBy: number | null;
  required: {
    approvals: number;
    /** An approval has to come from a code owner. */
    codeOwner: boolean;
    conversations: boolean;
    checks: string[];
    /**
     * Whether the head has to be up to date. Null when a branch protection
     * may ask for it, which GitHub does not show.
     */
    upToDate: boolean | null;
    /** Types of rules that may hold a merge and are not read further. */
    others: string[];
  };
};

export type GitTreeEntry = {
  name: string;
  /** Octal mode: 100644 and 100755 are files, 120000 a symlink, 160000 a submodule. */
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size: number | null;
};

/** An open Dependabot alert: one advisory of one package a manifest asks for. */
export type GitHubDependabotAlert = {
  /** GitHub's word for it: `NPM`, `PIP`, `RUST`. */
  ecosystem: string;
  name: string;
  /** What the manifest asks for: `= 1.2.3` where a lockfile says, else a range. */
  requirement: string | null;
  severity: "CRITICAL" | "HIGH" | "MODERATE" | "LOW";
  /** The first version without the flaw; null while there is none. */
  fixed: string | null;
  advisory: { id: string; summary: string };
  /** The open pull request Dependabot made for it. */
  pullRequest: { number: number; url: string } | null;
};

/** A pull request as the list of a branch's has it. */
export type OpenedPullRequest = {
  number: number;
  url: string;
  title: string;
  base: string;
  openedAt: Date;
};

/** REST calls with the one credential a grant holds. */
export interface GitHubApi {
  /** Longest pull request or comment body GitHub takes. */
  readonly maxBodyLength: number;
  getRepository(): Promise<ForgeRepository>;
  history: GitHubHistoryReads;
  getBranchHead(
    branch: string,
  ): Promise<{ commitSha: string; treeSha: string }>;
  /** Whether the repository has a branch of exactly this name. */
  hasBranch(branch: string): Promise<boolean>;
  /** One level of a tree, never recursive. `truncated`: GitHub cut the list. */
  readTree(
    treeSha: string,
  ): Promise<{ entries: GitTreeEntry[]; truncated: boolean }>;
  /** A blob's bytes, never followed through a link. Failures are GitHubCallError. */
  readBlob(blobSha: string): Promise<Uint8Array>;
  /** The open pull request whose head is the branch. */
  findPullRequestForBranch(branch: string): Promise<ForgePullRequest | null>;
  /**
   * Each pull request whose head is the branch, closed ones too, newest
   * first. One request; failures are GitHubCallError.
   */
  pullRequestsOpenedFrom(branch: string): Promise<OpenedPullRequest[]>;
  /** What the tag's ref holds; null for no such tag. */
  getTagTarget(tag: string): Promise<string | null>;
  /** Whether GitHub has the commit, on a branch or not. */
  hasCommit(sha: string): Promise<boolean>;
  /**
   * True when `descendant` is `ancestor` itself or a commit built on it.
   * One compare request; a failure throws and the caller reads it as "no".
   */
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  /**
   * `created` is false when GitHub refused to create one because the head
   * already has an open pull request, and that one is answered instead.
   */
  createPullRequest(input: {
    head: string;
    base: string;
    title: string;
    body: string;
  }): Promise<ForgePullRequest & { created: boolean }>;
  /**
   * One request, never retried or held back for a rate limit: a failure is
   * GitHubCallError carrying the response's rate limit.
   */
  getPullRequest(number: number): Promise<{
    pullRequest: ForgePullRequestDetail;
    rateLimit: GitHubRateLimit;
  }>;
  /**
   * What pull request `number`, with `headSha` at its head, has and needs to
   * be merged into branch `base`. One request each, never retried; needs
   * `contents: read` and `pull_requests: read`.
   */
  getMergeConditions(
    number: number,
    base: string,
    headSha: string,
  ): Promise<GitHubMergeConditions>;
  /**
   * The open Dependabot alerts; null where the repository has them turned
   * off. One request a page, never retried; needs `vulnerability_alerts: read`
   * and `pull_requests: read`.
   */
  getDependabotAlerts(): Promise<GitHubDependabotAlert[] | null>;
  /**
   * Issue or pull request `number` as its repository's issue list holds it.
   * No redirect is followed: "transferred" for an issue moved out of a
   * repository that reads, "renamed" when the repository itself moved.
   * "not_found" for a 404 or 410. Any other answer is GitHubCallError.
   */
  itemState(
    number: number,
  ): Promise<"open" | "closed" | "transferred" | "renamed" | "not_found">;
  /**
   * The issue or pull request changed last, and when: an edit of its words
   * and a comment on it count. Null when there is none. The issues list holds
   * pull requests too where the credential reads them. One request.
   */
  lastChangedItem(
    list: "issues" | "pulls",
  ): Promise<{ number: number; updatedAt: Date } | null>;
  /**
   * One page (from 1) of issue or pull request `number`'s timeline, oldest
   * first, and the number of its last page. One request.
   */
  listItemTimeline(
    number: number,
    page: number,
  ): Promise<{ entries: GitHubTimelineEntry[]; lastPage: number }>;
  /**
   * The edits of issue or pull request `number`'s own words, of its comments
   * on lines, and of the texts `ids` names. `whole` is false when it has more
   * comments on lines than were read. One request for every
   * GITHUB_PAGE_ITEMS ids.
   */
  listItemEdits(
    number: number,
    ids: readonly string[],
  ): Promise<{ texts: GitHubTextEdits[]; whole: boolean }>;
  /**
   * Each file's `status` as GitHub lists the pull request's files, 100 a
   * page, reading at most `pages` pages. One request a page, as for
   * getPullRequest; `rateLimit` is the last response's.
   */
  listPullRequestFileStatuses(
    number: number,
    pages: number,
  ): Promise<{ statuses: string[]; rateLimit: GitHubRateLimit }>;
  /**
   * One page (from 1) of the pull request's changed files, GITHUB_PAGE_ITEMS
   * a page. One request, never retried or held back for a rate limit.
   */
  listPullRequestFiles(
    number: number,
    page: number,
  ): Promise<{ files: GitHubPullRequestFile[] }>;
  /**
   * One page (from 1) of the pull request's reviews, oldest first, and
   * whether GitHub may hold more. A review still being written is left out.
   * One request, never retried or held back for a rate limit.
   */
  listPullRequestReviews(
    number: number,
    page: number,
  ): Promise<{ reviews: GitHubPullRequestReview[]; more: boolean }>;
  /**
   * One page (from 1) of the comments on the pull request as a whole changed
   * since `since`, and whether GitHub may hold more. One request, as above.
   */
  listPullRequestComments(
    number: number,
    since: Date,
    page: number,
  ): Promise<{ comments: GitHubPullRequestComment[]; more: boolean }>;
  /**
   * How many of this grant's reads GitHub answered as unchanged since they
   * were last asked, which takes nothing of the rate limit.
   */
  unchangedReads(): number;
  /** Whether a review comments on any line. One request, as above. */
  reviewHasComments(number: number, reviewId: number): Promise<boolean>;
  /**
   * The highest permission `login` has in the repository. GitHub names the
   * maintain role `write` and the triage role `read`. One request, as above.
   */
  getRepositoryPermission(login: string): Promise<GitHubRepositoryPermission>;
  /**
   * Writes what differs of the title, the state and what `edit` makes of the
   * body GitHub holds, in one request, and answers the pull request as
   * GitHub left it.
   */
  updatePullRequest(
    number: number,
    change: { title?: string; state?: "open" | "closed" },
    edit?: (body: string) => string,
  ): Promise<ForgePullRequest>;
  /**
   * Merges it by `method` on `sha`, which GitHub checks against the head,
   * with rule bypass off. No auto-merge. GitHub's refusal is GitHubCallError
   * with its status and words. `already` is a pull request GitHub found
   * merged before this call did anything. `queued` is one it did not merge
   * but may yet.
   */
  mergePullRequest(input: {
    number: number;
    sha: string;
    method: PullRequestMergeMethod;
  }): Promise<{
    merged: boolean;
    sha: string | null;
    already?: boolean;
    queued?: boolean;
  }>;
  /** Posts a comment, or with a `marker` edits the one that carries it. */
  upsertComment(
    number: number,
    marker: string | null,
    body: string,
  ): Promise<ForgeComment>;
  /** Answers a review's comment on a line, in that comment's own thread. */
  replyToReviewComment(
    number: number,
    commentId: number,
    body: string,
  ): Promise<ForgeComment>;
  /**
   * `ref` is sent as `refs/heads/<ref>`. Null when GitHub names no run. A
   * write waits its turn: one whose turn comes after `sendBefore` (epoch
   * milliseconds) is not sent, and fails as an `unsent` GitHubCallError.
   */
  dispatchWorkflow(input: {
    workflow: string;
    ref: string;
    inputs: Readonly<Record<string, string>>;
    sendBefore: number;
  }): Promise<{ id: number; html_url: string } | null>;
  getWorkflowRun(runId: number): Promise<GitHubWorkflowRun>;
  /**
   * One page (from 1) of a run's jobs, of its latest attempt, and how many it
   * has. One request, never retried or held back for a rate limit.
   */
  listWorkflowRunJobs(
    runId: number,
    page: number,
  ): Promise<{ jobs: GitHubWorkflowJob[]; total: number }>;
  /**
   * A job's log as it arrives, never held whole. GitHub hands it from another
   * host, which is sent no credential and may not hand it on again.
   * `signal` stops it.
   */
  readJobLog(
    jobId: number,
    signal: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>>;
  /** Needs `checks: read` and `actions: read`; `perPage` runs of each list. */
  getCommitCi(sha: string, perPage: number): Promise<GitHubCommitCi>;
  /** Whether any workflow of the repository is on. Needs `actions: read`. */
  hasActiveWorkflow(): Promise<boolean>;
  /**
   * The repository's latest GITHUB_PAGE_ITEMS workflow runs on any branch,
   * the newest made first, and how many it has. One request.
   */
  listWorkflowRuns(): Promise<{ runs: GitHubListedRun[]; total: number }>;
  /**
   * Whether GitHub Actions made every check of `ref`'s commit. False too when
   * it has more than one page of them. One request.
   */
  checkedByActionsAlone(ref: string): Promise<boolean>;
  /**
   * The head commits of its open pull requests, `atMost` of them: with `into`,
   * of those into that branch, `page` by page from 1. One request.
   */
  listOpenPullRequestHeads(
    atMost: number,
    into?: { base: string; page: number },
  ): Promise<string[]>;
  /** `sendBefore` as for a dispatch. */
  rerunWorkflow(
    runId: number,
    failedOnly: boolean,
    sendBefore: number,
  ): Promise<void>;
  /** Always on `commitId`: GitHub files the review on that commit. */
  submitReview(input: {
    number: number;
    commitId: string;
    event: GitHubReviewEvent;
    body?: string;
  }): Promise<{ id: number; html_url: string }>;
}
