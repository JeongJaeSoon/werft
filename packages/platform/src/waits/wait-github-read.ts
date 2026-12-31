import {
  GITHUB_CI_RUNS_MAX,
  type SessionId,
  type WaitTargetKind,
} from "@werft-ai/contracts";
import {
  type SessionToolsGate,
  SharedToolsError,
} from "../access-control/index.ts";
import { ForgeCredentialError } from "../action/ports/forge.ts";
import type {
  GitHubCiRun,
  GitHubCommitCi,
  GitHubPullRequestReview,
} from "../action/ports/github-api.ts";
import type { ReviewAt } from "../github/index.ts";
import {
  GitHubCallError,
  type GitHubConversationReadGate,
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
  GitHubUnavailableError,
  type GitHubWork,
} from "../github/ports/github-gate.ts";
import type { SessionOutcomeStore } from "../sessions/ports/session-outcomes.ts";
import {
  type FollowedLook,
  type FollowedReading,
  failureFact,
  readFollowedPullRequest,
} from "./followed-read.ts";
import { ciFailureShape, type InboundSeen } from "./wait-rules.ts";

/** What a wait on a pull request waits for. */
export type PullRequestWaitKind = Exclude<
  WaitTargetKind,
  "slack_reply" | "time"
>;

/** How often GitHub is read for a wait, by what it waits for. */
export const WAIT_READ_EVERY_MS: Readonly<Record<PullRequestWaitKind, number>> =
  {
    pr_checks: 60_000,
    pr_review: 5 * 60_000,
    pr_merged: 5 * 60_000,
  };
/** How long after GitHub gave no answer, or the hourly share was spent. */
const READ_AGAIN_MS = 5 * 60_000;
/** How long after the agent's own GitHub settings refused the read. */
const REFUSED_AGAIN_MS = 60 * 60_000;

/** The names of failed checks a row of facts keeps, and how long each is. */
const FAILED_NAMES_KEPT = 20;
const FAILED_NAME_MAX = 120;
/** All of them together, escaped, well inside what a row of facts may take. */
const FAILED_NAMES_BYTES = 6_000;

/**
 * What was seen last: the newest review, by when it was submitted, and of a
 * pull request a session has as its work the newest comment and the failed
 * checks (`checksKey`) too. Numbers, never text.
 */
export type WaitBaseline = {
  submitted_at?: number;
  review_id?: number;
  commented_at?: number;
  comment_id?: number;
  checks?: number;
};

/** What was seen, without the text of anything anyone wrote. */
export type WaitFacts = Record<string, unknown>;

/** A review that wakes no one, and why. */
export type IgnoredReview = {
  reviewId: string;
  reason: "not_a_person" | "not_repository_writer";
  facts: WaitFacts;
};

/** What GitHub answered. */
export type WaitAnswer =
  | {
      kind: "happened";
      seen: Extract<InboundSeen, { source: "github_read" }>["seen"];
      facts: WaitFacts;
      /** From before what happened, so a read again finds it again. */
      baseline: WaitBaseline;
      ignored: IgnoredReview[];
    }
  | {
      kind: "not_yet";
      againInMs: number;
      baseline: WaitBaseline;
      ignored: IgnoredReview[];
      /** For checks: GitHub has none for the commit yet. */
      noneYet?: true;
    };

export type WaitReading =
  | WaitAnswer
  | FollowedReading
  /** Nothing is known: the share is spent, or GitHub gave no answer. */
  | { kind: "unread"; againInMs: number }
  /** The pull request was merged or closed, and no person waits for more. */
  | { kind: "over"; merged?: boolean }
  /** The push an earlier version's wait hangs on is sent by no one. */
  | { kind: "push_failed"; waitId: string; facts: WaitFacts }
  /** The time it was set for has come: no read of GitHub's. */
  | { kind: "due"; dueAt: Date }
  /** The agent, not a session, was refused the read: it waits in vain. */
  | { kind: "refused" };

/**
 * Whose GitHub settings and connection a read runs under: a session's, or
 * those an agent reads with for a conversation, read-only and with no session.
 */
export type WaitReadAs =
  | { sessionId: SessionId }
  | { workspaceId: string; agentId: string };

export type PullRequestWaitTarget = WaitReadAs & {
  repositoryId: string;
  kind: PullRequestWaitKind;
} & WaitSubject;

/**
 * A session waits for checks by commit, so those of the commit before it
 * never pass for them. A wait armed in a conversation, which pushes nothing,
 * or before that names the pull request alone, and the checks of its newest
 * commit are read.
 */
export type WaitSubject =
  | { pullRequestNumber: number; commitSha?: undefined }
  | { commitSha: string };

type OnPullRequest = PullRequestWaitTarget & { pullRequestNumber: number };

/** What the reader needs of the gate's answer. */
export type ReadGrant = Pick<GitHubGrant, "api" | "unit">;

/** Throws once the unit's share is spent or paused: the read stops there. */
export type Spend = (
  grant: Pick<GitHubGrant, "unit">,
  requests: number,
) => Promise<void>;

export const isReviewAfter = (
  review: GitHubPullRequestReview,
  baseline: WaitBaseline,
): boolean => {
  const at = review.submittedAt.getTime();
  const since = baseline.submitted_at ?? 0;
  return at === since ? review.id > (baseline.review_id ?? 0) : at > since;
};

const baselineOf = (review: GitHubPullRequestReview): WaitBaseline => ({
  submitted_at: review.submittedAt.getTime(),
  review_id: review.id,
});

export const runsOf = (ci: GitHubCommitCi) => [
  ...ci.checkRuns,
  ...ci.workflowRuns,
];

/**
 * Some run is reported, every one is completed, and none is left out: a
 * truncated list may hide one still running.
 */
const ciFinished = (ci: GitHubCommitCi): boolean =>
  !ci.truncated &&
  runsOf(ci).length > 0 &&
  runsOf(ci).every((run) => run.status === "completed");

const PASSED = new Set(["success", "neutral", "skipped"]);

/**
 * The names of what failed on a commit. A failed workflow run is named only
 * when no check of it was, as when it could not start.
 */
function failedNames(ci: GitHubCommitCi): string[] {
  const failed = (runs: readonly GitHubCiRun[]) =>
    runs
      .filter((run) => !PASSED.has(run.conclusion ?? ""))
      .map((run) => run.name);
  const checks = failed(ci.checkRuns);
  return checks.length > 0 ? checks : failed(ci.workflowRuns);
}

/**
 * The names a row of facts keeps. PostgreSQL refuses half an emoji or a NUL
 * in them, and with it the whole read, so neither gets there.
 */
export function keptNames(failed: readonly string[]): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (const name of failed.slice(0, FAILED_NAMES_KEPT)) {
    const text = Buffer.from(name.replaceAll("\0", "")).toString();
    const cut = [...text].slice(0, FAILED_NAME_MAX).join("");
    bytes += Buffer.byteLength(JSON.stringify(cut));
    if (bytes > FAILED_NAMES_BYTES) break;
    kept.push(cut);
  }
  return kept;
}

/**
 * Reads GitHub for a wait on a pull request and says whether what it waits
 * for has happened. It wakes no one and writes nothing: what it saw goes back
 * to the caller. Every read passes the gate as the session's own, or as the
 * agent's own read, so a repository or a switch taken from the agent stops
 * the reads.
 */
export function createWaitGitHubReader(deps: {
  gate: Pick<GitHubGate, "grant"> &
    Pick<GitHubConversationReadGate, "conversationRead">;
  quota: Pick<SessionOutcomeStore, "spend" | "noteRateLimit">;
  tools: SessionToolsGate;
  /** For a pull request that is a session's work; absent, none is a call. */
  callsOfReview?(at: ReviewAt): Promise<boolean>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function grantFor(
    work: Pick<GitHubWork, "sessionId" | "repositoryId" | "repositoryName"> & {
      purpose: "actions_read" | "pull_request_read";
    },
  ): Promise<GitHubGrant> {
    const { refused } = await deps.tools({ sessionId: work.sessionId });
    if (refused !== null) throw new SharedToolsError(refused);
    const grant = await deps.gate.grant({ ...work, actor: null });
    if (grant === null) {
      throw new GitHubUnavailableError("The repository is not on GitHub");
    }
    return grant;
  }

  async function granted(
    target: PullRequestWaitTarget,
    purpose: "actions_read" | "pull_request_read",
  ): Promise<ReadGrant> {
    const { repositoryId } = target;
    if ("sessionId" in target) {
      return grantFor({ sessionId: target.sessionId, repositoryId, purpose });
    }
    const { workspaceId, agentId } = target;
    const kind = purpose === "actions_read" ? "ci_status" : "pull_request";
    const read = await deps.gate.conversationRead({
      workspaceId,
      agentId,
      repositoryId,
      kind,
    });
    if (read === null) {
      throw new GitHubUnavailableError("The repository is not on GitHub");
    }
    return read;
  }

  async function reviewsAfter(
    grant: ReadGrant,
    number: number,
    baseline: WaitBaseline,
    spend: Spend,
  ): Promise<GitHubPullRequestReview[]> {
    const found: GitHubPullRequestReview[] = [];
    for (let page = 1; ; page += 1) {
      await spend(grant, 1);
      const { reviews, more } = await grant.api.listPullRequestReviews(
        number,
        page,
      );
      found.push(
        ...reviews.filter((review) => isReviewAfter(review, baseline)),
      );
      if (!more) break;
    }
    // By when each was submitted: one started first may be submitted last.
    return found.sort(
      (a, b) =>
        a.submittedAt.getTime() - b.submittedAt.getTime() || a.id - b.id,
    );
  }

  /** Why a review wakes no one, or null when a person who may write left it. */
  async function ignoredFor(
    grant: ReadGrant,
    author: GitHubPullRequestReview["author"],
    spend: Spend,
  ): Promise<IgnoredReview["reason"] | null> {
    if (author === null || author.isBot) return "not_a_person";
    await spend(grant, 1);
    const permission = await grant.api.getRepositoryPermission(author.login);
    return permission === "admin" || permission === "write"
      ? null
      : "not_repository_writer";
  }

  /** The first review after `baseline` by a person who may write. */
  async function readReviews(
    target: OnPullRequest,
    baseline: WaitBaseline,
    spend: Spend,
  ): Promise<WaitAnswer> {
    const number = target.pullRequestNumber;
    const grant = await granted(target, "pull_request_read");
    const ignored: IgnoredReview[] = [];
    let seen = baseline;
    for (const review of await reviewsAfter(grant, number, baseline, spend)) {
      const facts = {
        pull_request_number: number,
        review_id: review.id,
        review_state: review.state,
        author: review.author?.login ?? null,
        submitted_at: review.submittedAt.getTime(),
      };
      const reviewId = String(review.id);
      const reason = await ignoredFor(grant, review.author, spend);
      if (reason === null) {
        return {
          kind: "happened",
          seen: { kind: "pr_review", reviewId },
          facts,
          baseline: seen,
          ignored,
        };
      }
      ignored.push({ reviewId, reason, facts });
      seen = baselineOf(review);
    }
    return {
      kind: "not_yet",
      againInMs: WAIT_READ_EVERY_MS.pr_review,
      baseline: seen,
      ignored,
    };
  }

  async function readMerge(
    target: OnPullRequest,
    spend: Spend,
  ): Promise<WaitAnswer> {
    const number = target.pullRequestNumber;
    const grant = await granted(target, "pull_request_read");
    await spend(grant, 1);
    const { pullRequest } = await grant.api.getPullRequest(number);
    if (pullRequest.state !== "closed") {
      return {
        kind: "not_yet",
        againInMs: WAIT_READ_EVERY_MS.pr_merged,
        baseline: {},
        ignored: [],
      };
    }
    return {
      kind: "happened",
      seen: { kind: "pr_merged", pullRequestNumber: number },
      facts: {
        pull_request_number: number,
        merged: pullRequest.mergedAt !== null,
      },
      baseline: {},
      ignored: [],
    };
  }

  async function readChecks(
    target: PullRequestWaitTarget,
    spend: Spend,
  ): Promise<WaitAnswer> {
    // CI has a switch of its own, judged before a pull request is read.
    const ciGrant = await granted(target, "actions_read");
    let headSha = target.commitSha;
    if (target.commitSha === undefined) {
      const grant = await granted(target, "pull_request_read");
      await spend(ciGrant, 1);
      const read = await grant.api.getPullRequest(target.pullRequestNumber);
      headSha = read.pullRequest.headSha;
    }
    const sha = headSha as string;
    // The commit's check runs, and its workflow runs.
    await spend(ciGrant, 2);
    const ci = await ciGrant.api.getCommitCi(sha, GITHUB_CI_RUNS_MAX);
    if (!ciFinished(ci)) {
      return {
        kind: "not_yet",
        againInMs: WAIT_READ_EVERY_MS.pr_checks,
        baseline: {},
        ignored: [],
        ...(runsOf(ci).length === 0 ? { noneYet: true } : {}),
      };
    }
    const failed = failedNames(ci);
    return {
      kind: "happened",
      seen: { kind: "pr_checks", headSha: sha },
      facts: {
        ...(target.commitSha === undefined
          ? { pull_request_number: target.pullRequestNumber }
          : {}),
        head_sha: sha,
        failed_count: failed.length,
        failed: keptNames(failed),
        ...(failed.length === 0
          ? {}
          : { failure_shape: ciFailureShape(failed) }),
        ...failureFact(sha, ci),
      },
      baseline: {},
      ignored: [],
    };
  }

  function readAs(
    target: PullRequestWaitTarget,
    baseline: WaitBaseline,
    spend: Spend,
  ): Promise<WaitAnswer> {
    if (target.kind === "pr_checks") return readChecks(target, spend);
    if (target.commitSha !== undefined) {
      throw new Error(`a wait for ${target.kind} names a commit`);
    }
    return target.kind === "pr_review"
      ? readReviews(target, baseline, spend)
      : readMerge(target, spend);
  }

  /**
   * The read of a wait about to be armed, outside the share. A review is
   * waited for from here on, so `baseline` is the newest one there is.
   */
  async function firstRead(target: PullRequestWaitTarget): Promise<WaitAnswer> {
    const free: Spend = async () => {};
    if (target.kind !== "pr_review" || target.commitSha !== undefined) {
      return readAs(target, {}, free);
    }
    const grant = await granted(target, "pull_request_read");
    const newest = (
      await reviewsAfter(grant, target.pullRequestNumber, {}, free)
    ).at(-1);
    return {
      kind: "not_yet",
      againInMs: WAIT_READ_EVERY_MS.pr_review,
      baseline: newest === undefined ? {} : baselineOf(newest),
      ignored: [],
    };
  }

  return {
    /**
     * Reads for a wait already armed, within the hourly share the outcome
     * refresher spends from. Nothing is refused for the share: a read it has
     * no room for comes later. `followed`: the pull request is the session's
     * work, and everything new on it is read at once.
     */
    async read(
      target: PullRequestWaitTarget,
      baseline: WaitBaseline,
      followed: FollowedLook | null = null,
    ): Promise<WaitReading> {
      let unit: string | null = null;
      const spend: Spend = async (grant, requests) => {
        unit = await grant.unit();
        if (!(await deps.quota.spend(unit, requests))) {
          throw new GitHubUnavailableError("The hourly share is spent");
        }
      };
      try {
        if (followed === null) return await readAs(target, baseline, spend);
        if (target.commitSha !== undefined) {
          throw new Error(`a wait for ${target.kind} names a commit`);
        }
        return await readFollowedPullRequest(
          {
            granted: (purpose) => granted(target, purpose),
            ignoredFor,
            spend,
            onlyCalls: async (reviewId) =>
              (await deps.callsOfReview?.({
                repositoryId: target.repositoryId,
                number: target.pullRequestNumber,
                reviewId,
              })) ?? false,
            giveBack: async (grant) => {
              const unchanged = grant.api.unchangedReads();
              if (unchanged > 0) {
                await deps.quota.spend(await grant.unit(), -unchanged);
              }
            },
          },
          target.pullRequestNumber,
          baseline,
          followed,
        );
      } catch (error) {
        if (error instanceof GitHubGateError) {
          return "sessionId" in target
            ? { kind: "unread", againInMs: REFUSED_AGAIN_MS }
            : { kind: "refused" };
        }
        if (error instanceof GitHubCallError) {
          if (unit !== null && error.retryAt !== null) {
            await deps.quota.noteRateLimit(unit, {
              limit: error.rateLimit?.limit ?? null,
              pausedUntil: error.retryAt,
            });
          }
          return {
            kind: "unread",
            againInMs: Math.max(
              READ_AGAIN_MS,
              (error.retryAt?.getTime() ?? 0) - now().getTime(),
            ),
          };
        }
        if (
          error instanceof ForgeCredentialError ||
          error instanceof GitHubUnavailableError ||
          error instanceof SharedToolsError
        ) {
          return { kind: "unread", againInMs: READ_AGAIN_MS };
        }
        throw error;
      }
    },

    /**
     * Reads once for a session about to arm a wait, as any GitHub read of
     * its tools: outside the share, and failing as they fail.
     * `repositoryName` is `owner/name`, which the gate maps to a repository
     * the session may work on; without it, the session's own. `no_ci`: the
     * commit has no check, and no workflow of the repository is on to make
     * one, so there is nothing to wait for.
     */
    async readToArm({
      repositoryName,
      ...asked
    }: {
      sessionId: SessionId;
      kind: PullRequestWaitKind;
      repositoryName?: string | undefined;
    } & WaitSubject): Promise<{
      repositoryId: string;
      answer: WaitAnswer | { kind: "no_ci" };
    }> {
      const grant = await grantFor({
        sessionId: asked.sessionId,
        ...(repositoryName === undefined ? {} : { repositoryName }),
        purpose:
          asked.kind === "pr_checks" ? "actions_read" : "pull_request_read",
      });
      const { repositoryId } = grant.context;
      const answer = await firstRead({ ...asked, repositoryId });
      return {
        repositoryId,
        answer:
          answer.kind === "not_yet" &&
          answer.noneYet &&
          !(await grant.api.hasActiveWorkflow())
            ? { kind: "no_ci" }
            : answer,
      };
    },

    /**
     * The same for a turn of a conversation, as the agent's own read of one
     * of its repositories.
     */
    readToArmAsAgent(
      target: Exclude<PullRequestWaitTarget, { sessionId: SessionId }>,
    ): Promise<WaitAnswer> {
      return firstRead(target);
    },
  };
}

export type WaitGitHubReader = ReturnType<typeof createWaitGitHubReader>;
