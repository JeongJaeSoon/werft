import { createHash } from "node:crypto";
import {
  GITHUB_CI_RUNS_MAX,
  type InboundDropReason,
} from "@werft-ai/contracts";
import type {
  GitHubCiRun,
  GitHubCommitCi,
  GitHubPullRequestReview,
} from "../action/ports/github-api.ts";
import {
  GitHubCallError,
  GitHubGateError,
} from "../github/ports/github-gate.ts";
import {
  type IgnoredReview,
  isReviewAfter,
  keptNames,
  type ReadGrant,
  runsOf,
  type Spend,
  type WaitBaseline,
  type WaitFacts,
} from "./wait-github-read.ts";
import type { InboundSeen } from "./wait-rules.ts";

/** How the pull request a session has as its work is read. */
export type FollowedLook = {
  /** A person asked for its reviews too: a bare approval is one. */
  asked: boolean;
  /** Comments made before are not news. */
  since: Date;
  /**
   * GitHub's webhook has told of reviews and of checks here, so a read only
   * looks for what it missed.
   */
  signalled: boolean;
};

/** How often it is read: each read that finds nothing new takes nothing. */
export const FOLLOWED_READ_EVERY_MS = 60_000;
/** The same where the webhook tells of what is new. */
export const FOLLOWED_CHECK_EVERY_MS = 10 * 60_000;

/** One thing new on the pull request, and what comes of it. */
export type FollowedNews = {
  seen: Extract<InboundSeen, { source: "github_read" }>["seen"];
  facts: WaitFacts;
  /** `next_turn` wakes no one, and goes with the next turn there is. */
  becomes: "turn" | "next_turn" | InboundDropReason;
};

/** The checks of the pull request's newest commit, once all are over. */
export type FollowedChecks = {
  headSha: string;
  /** Tells one failure from another; null when every check passed. */
  failure: number | null;
  facts: WaitFacts;
};

export type FollowedReading = {
  kind: "followed";
  /** GitHub's own number of the repository; null where it gave none. */
  githubRepositoryId: number | null;
  headSha: string;
  news: FollowedNews[];
  /** Null while some run, or where they may not be read. */
  checks: FollowedChecks | null;
  againInMs: number;
  /** From before the oldest news a turn is still to come of. */
  baseline: WaitBaseline;
};

/** What a failed run ended with that is a failure of what it ran. */
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const PASSED = new Set(["success", "neutral", "skipped"]);
/** `waiting`: on a person's approval, which no fix brings. */
const over = (run: GitHubCiRun) =>
  run.status === "completed" || run.status === "waiting";

/**
 * A number for a failure of `runs` on a commit: the same when read again,
 * another once one was run again. 48 bits, so JSON and bigint keep it whole.
 */
const checksKey = (headSha: string, runs: readonly GitHubCiRun[]): number =>
  Number.parseInt(
    createHash("sha256")
      .update(
        JSON.stringify([
          headSha,
          ...runs.map((run) => run.ranAs ?? run.name).sort(),
        ]),
      )
      .digest("hex")
      .slice(0, 12),
    16,
  );

/**
 * What of a commit's runs failed. A failed workflow run is named only when no
 * check of it was, as when it could not start.
 */
function failedRuns(ci: GitHubCommitCi): GitHubCiRun[] {
  const failedOf = (of: readonly GitHubCiRun[]) =>
    of.filter((run) => FAILED.has(run.conclusion ?? ""));
  const checks = failedOf(ci.checkRuns);
  return checks.length > 0 ? checks : failedOf(ci.workflowRuns);
}

/** The number of a commit's failure, as facts keep it; none for no failure. */
export function failureFact(
  headSha: string,
  ci: GitHubCommitCi,
): { checks?: number } {
  const failed = failedRuns(ci);
  return failed.length === 0 ? {} : { checks: checksKey(headSha, failed) };
}

function checksOf(
  number: number,
  headSha: string,
  ci: GitHubCommitCi,
): FollowedChecks | "running" | null {
  const runs = runsOf(ci);
  if (ci.truncated || !runs.every(over)) return "running";
  const failed = failedRuns(ci);
  const passed = runs.some((run) => PASSED.has(run.conclusion ?? ""));
  const undecided = runs.some(
    (run) =>
      run.status === "completed" &&
      !PASSED.has(run.conclusion ?? "") &&
      !FAILED.has(run.conclusion ?? ""),
  );
  if (failed.length === 0 && (undecided || !passed)) return null;
  const failure = failureFact(headSha, ci);
  return {
    headSha,
    failure: failure.checks ?? null,
    facts: {
      pull_request_number: number,
      head_sha: headSha,
      failed_count: failed.length,
      failed: keptNames(failed.map((run) => run.name)),
      ...failure,
    },
  };
}

/** What the read asks of the reader around it. */
type ReadParts = {
  granted(purpose: "actions_read" | "pull_request_read"): Promise<ReadGrant>;
  ignoredFor(
    grant: ReadGrant,
    author: GitHubPullRequestReview["author"],
    spend: Spend,
  ): Promise<IgnoredReview["reason"] | null>;
  spend: Spend;
  /** Whether each comment of a review is a call that is worked on by itself. */
  onlyCalls(reviewId: number): Promise<boolean>;
  /** Gives back what GitHub took nothing for. */
  giveBack(grant: ReadGrant): Promise<void>;
};

/**
 * Reads all that is new on a pull request a session has as its work: its
 * reviews, the comments on it as a whole, and the checks of its newest
 * commit. Numbers, names and times alone, never what anyone wrote.
 */
export async function readFollowedPullRequest(
  parts: ReadParts,
  number: number,
  baseline: WaitBaseline,
  look: FollowedLook,
): Promise<FollowedReading | { kind: "over"; merged: boolean }> {
  const { spend } = parts;
  const grant = await parts.granted("pull_request_read");
  const { api } = grant;
  const seen = { ...baseline };
  const news: FollowedNews[] = [];
  // Of each writer once: a review is often one of several.
  const writers = new Map<string, Promise<IgnoredReview["reason"] | null>>();
  const ignoredFor = (author: GitHubPullRequestReview["author"]) => {
    if (author === null) return parts.ignoredFor(grant, author, spend);
    const known =
      writers.get(author.login) ?? parts.ignoredFor(grant, author, spend);
    writers.set(author.login, known);
    return known;
  };

  /** Where the read starts next time: before what a turn is to come of. */
  const passed = (kept: boolean, step: WaitBaseline) => {
    if (!kept) Object.assign(seen, step);
    return kept;
  };

  async function readReviews(): Promise<void> {
    const found: GitHubPullRequestReview[] = [];
    for (let page = 1; ; page += 1) {
      await spend(grant, 1);
      const { reviews, more } = await api.listPullRequestReviews(number, page);
      found.push(
        ...reviews.filter((review) => isReviewAfter(review, baseline)),
      );
      if (!more) break;
    }
    // By when each was submitted: one started first may be submitted last.
    found.sort(
      (a, b) =>
        a.submittedAt.getTime() - b.submittedAt.getTime() || a.id - b.id,
    );
    let kept = false;
    for (const review of found) {
      let becomes: FollowedNews["becomes"] =
        (await ignoredFor(review.author)) ?? "turn";
      if (becomes === "turn" && !look.asked && !review.hasBody) {
        await spend(grant, 1);
        if (!(await api.reviewHasComments(number, review.id))) {
          becomes = "nothing_to_do";
        }
      }
      if (
        becomes === "turn" &&
        review.state === "COMMENTED" &&
        !review.hasBody &&
        (await parts.onlyCalls(review.id))
      ) {
        becomes = "nothing_to_do";
      }
      const submitted_at = review.submittedAt.getTime();
      kept = passed(kept || becomes === "turn", {
        submitted_at,
        review_id: review.id,
      });
      news.push({
        seen: { kind: "pr_review", reviewId: String(review.id) },
        facts: {
          pull_request_number: number,
          review_id: review.id,
          review_state: review.state,
          author: review.author?.login ?? null,
          submitted_at,
        },
        becomes,
      });
    }
  }

  async function readComments(): Promise<void> {
    const since = new Date(baseline.commented_at ?? look.since.getTime());
    let kept = false;
    for (let page = 1; ; page += 1) {
      await spend(grant, 1);
      const { comments, more } = await api.listPullRequestComments(
        number,
        since,
        page,
      );
      for (const { id, author, createdAt } of comments) {
        // One edited since is in the list again, and is no news.
        if (createdAt < since || id <= (baseline.comment_id ?? 0)) continue;
        const ignored = await ignoredFor(author);
        const commented_at = createdAt.getTime();
        kept = passed(kept || ignored === null, {
          commented_at,
          comment_id: id,
        });
        // What the app and other bots write there is no one's word.
        if (ignored === "not_a_person") continue;
        news.push({
          seen: { kind: "pr_comment", commentId: String(id) },
          facts: {
            pull_request_number: number,
            comment_id: id,
            author: author?.login ?? null,
            commented_at,
          },
          becomes: ignored ?? "next_turn",
        });
      }
      if (!more) break;
    }
  }

  /** CI has a switch and a permission of its own: without them, no checks. */
  async function readChecks(
    headSha: string,
  ): Promise<FollowedChecks | "running" | null> {
    let ci: ReadGrant;
    try {
      ci = await parts.granted("actions_read");
    } catch (error) {
      if (error instanceof GitHubGateError) return null;
      throw error;
    }
    try {
      // The commit's check runs, and its workflow runs.
      await spend(ci, 2);
      return checksOf(
        number,
        headSha,
        await ci.api.getCommitCi(headSha, GITHUB_CI_RUNS_MAX),
      );
    } catch (error) {
      const refused =
        error instanceof GitHubCallError &&
        error.retryAt === null &&
        (error.status === 403 || error.status === 404);
      if (refused) return null;
      throw error;
    } finally {
      await parts.giveBack(ci);
    }
  }

  try {
    await spend(grant, 1);
    const { pullRequest } = await api.getPullRequest(number);
    const { headSha, githubRepositoryId = null } = pullRequest;
    const closed = pullRequest.state === "closed";
    if (closed && !look.asked) {
      return { kind: "over", merged: pullRequest.mergedAt !== null };
    }
    await readReviews();
    await readComments();
    // No one fixes the checks of a pull request that is over.
    const checks = closed ? null : await readChecks(headSha);
    return {
      kind: "followed",
      githubRepositoryId,
      headSha,
      news,
      checks: checks === "running" ? null : checks,
      againInMs:
        look.signalled && checks !== "running"
          ? FOLLOWED_CHECK_EVERY_MS
          : FOLLOWED_READ_EVERY_MS,
      baseline: seen,
    };
  } finally {
    await parts.giveBack(grant);
  }
}
