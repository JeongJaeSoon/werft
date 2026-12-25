import {
  GITHUB_CI_RUNS_MAX,
  type SessionId,
  type WaitTargetKind,
} from "@werft-ai/contracts";
import { ciStatusFinal } from "../action/index.ts";
import { ForgeCredentialError } from "../action/ports/forge.ts";
import type {
  GitHubCiRun,
  GitHubCommitCi,
  GitHubPullRequestReview,
} from "../action/ports/github-api.ts";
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
import { ciFailureShape, type InboundSeen } from "./wait-rules.ts";

/** What a wait on a pull request waits for. */
export type PullRequestWaitKind = Exclude<WaitTargetKind, "slack_reply">;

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

/** The newest review seen, by when it was submitted. Numbers, never text. */
export type WaitBaseline = { submitted_at?: number; review_id?: number };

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
      /** For checks: the branch whose newest commit they are of. */
      headBranch?: string;
    };

export type WaitReading =
  | WaitAnswer
  /**
   * Nothing is known: the share is spent, GitHub gave no answer, or the push
   * it waits on first is still on its way.
   */
  | { kind: "unread"; againInMs: number }
  /** The push it waits on first did not go through. */
  | { kind: "push_failed"; pushIntentId: string; facts: WaitFacts }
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
  pullRequestNumber: number;
  kind: PullRequestWaitKind;
};

/** What the reader needs of the gate's answer. */
type ReadGrant = Pick<GitHubGrant, "api" | "unit">;

/** Throws once the unit's share is spent or paused: the read stops there. */
type Spend = (
  grant: Pick<GitHubGrant, "unit">,
  requests: number,
) => Promise<void>;

const isAfter = (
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
function keptNames(failed: readonly string[]): string[] {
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
  /**
   * The session's own pushes to the repository, by branch. One asked for in a
   * turn goes out after it, so until then GitHub shows the commit before it,
   * and may a while longer: `replaced` are those it pushed another one after.
   */
  branchPushes(target: { sessionId: SessionId; repositoryId: string }): Promise<
    readonly {
      branch: string;
      onItsWay: boolean;
      replaced: readonly string[];
    }[]
  >;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function grantFor(
    work: Pick<GitHubWork, "sessionId" | "repositoryId" | "repositoryName"> & {
      purpose: "actions_read" | "pull_request_read";
    },
  ): Promise<GitHubGrant> {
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
      found.push(...reviews.filter((review) => isAfter(review, baseline)));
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

  async function readReviews(
    target: PullRequestWaitTarget,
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
    target: PullRequestWaitTarget,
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
    const number = target.pullRequestNumber;
    // CI has a switch of its own, judged before the pull request is read.
    const ciGrant = await granted(target, "actions_read");
    const grant = await granted(target, "pull_request_read");
    // Before the pull request: a push that ends in between has moved its head.
    const pushes = "sessionId" in target ? await deps.branchPushes(target) : [];
    // The pull request, its commit's check runs, and its workflow runs.
    await spend(ciGrant, 3);
    const { pullRequest } = await grant.api.getPullRequest(number);
    const { head: headBranch, headSha } = pullRequest;
    const ci = await ciGrant.api.getCommitCi(headSha, GITHUB_CI_RUNS_MAX);
    const own = pushes.find(({ branch }) => branch === headBranch);
    if (
      own?.onItsWay ||
      own?.replaced.includes(headSha) ||
      !ciStatusFinal({
        check_runs: ci.checkRuns,
        workflow_runs: ci.workflowRuns,
        truncated: ci.truncated,
      })
    ) {
      return {
        kind: "not_yet",
        againInMs: WAIT_READ_EVERY_MS.pr_checks,
        baseline: {},
        ignored: [],
        headBranch,
      };
    }
    const failed = failedNames(ci);
    return {
      kind: "happened",
      seen: { kind: "pr_checks", headSha },
      facts: {
        pull_request_number: number,
        head_sha: headSha,
        failed_count: failed.length,
        failed: keptNames(failed),
        ...(failed.length === 0
          ? {}
          : { failure_shape: ciFailureShape(failed) }),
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
    switch (target.kind) {
      case "pr_checks":
        return readChecks(target, spend);
      case "pr_review":
        return readReviews(target, baseline, spend);
      case "pr_merged":
        return readMerge(target, spend);
    }
  }

  return {
    /**
     * Reads for a wait already armed, within the hourly share the outcome
     * refresher spends from. Nothing is refused for the share: a read it has
     * no room for comes later.
     */
    async read(
      target: PullRequestWaitTarget,
      baseline: WaitBaseline,
    ): Promise<WaitReading> {
      let unit: string | null = null;
      try {
        return await readAs(target, baseline, async (grant, requests) => {
          unit = await grant.unit();
          if (!(await deps.quota.spend(unit, requests))) {
            throw new GitHubUnavailableError("The hourly share is spent");
          }
        });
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
          error instanceof GitHubUnavailableError
        ) {
          return { kind: "unread", againInMs: READ_AGAIN_MS };
        }
        throw error;
      }
    },

    /**
     * Reads once for a turn about to arm a wait, as any GitHub read of its
     * tools: outside the share, and failing as they fail. A review is waited
     * for from here on, so `baseline` is the newest one there is. For a
     * session, `repositoryName` is `owner/name`, which the gate maps to a
     * repository it may work on; with neither it nor an id, the session's own.
     */
    async readToArm({
      repository,
      ...asked
    }: Pick<PullRequestWaitTarget, "kind" | "pullRequestNumber"> &
      (
        | {
            sessionId: SessionId;
            repository: Pick<GitHubWork, "repositoryId" | "repositoryName">;
          }
        | {
            workspaceId: string;
            agentId: string;
            repository: { repositoryId: string };
          }
      )): Promise<{ repositoryId: string; answer: WaitAnswer }> {
      const purpose = "pull_request_read";
      let grant: ReadGrant;
      let repositoryId: string;
      if ("sessionId" in asked) {
        const { sessionId } = asked;
        const own = await grantFor({ sessionId, ...repository, purpose });
        grant = own;
        repositoryId = own.context.repositoryId;
      } else {
        repositoryId = repository.repositoryId as string;
        grant = await granted({ ...asked, repositoryId }, purpose);
      }
      const free: Spend = async () => {};
      if (asked.kind !== "pr_review") {
        const answer = await readAs({ ...asked, repositoryId }, {}, free);
        return { repositoryId, answer };
      }
      const newest = (
        await reviewsAfter(grant, asked.pullRequestNumber, {}, free)
      ).at(-1);
      return {
        repositoryId,
        answer: {
          kind: "not_yet",
          againInMs: WAIT_READ_EVERY_MS.pr_review,
          baseline: newest === undefined ? {} : baselineOf(newest),
          ignored: [],
        },
      };
    },

    /**
     * Has the gate judge the reads a wait of this kind will make, for one
     * armed before there is a pull request to read. Throws as they would.
     */
    async judgeReads(target: {
      sessionId: SessionId;
      repositoryId: string;
      kind: PullRequestWaitKind;
    }): Promise<void> {
      const { sessionId, repositoryId, kind } = target;
      if (kind === "pr_checks") {
        await grantFor({ sessionId, repositoryId, purpose: "actions_read" });
      }
      await grantFor({ sessionId, repositoryId, purpose: "pull_request_read" });
    },
  };
}

export type WaitGitHubReader = ReturnType<typeof createWaitGitHubReader>;
