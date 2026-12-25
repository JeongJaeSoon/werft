import { isSessionPushBranch } from "@werft-ai/contracts";
import { repositoryBinding } from "../../catalog/index.ts";
import {
  GitHubCallError,
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
  GitHubUnavailableError,
} from "../../github/ports/github-gate.ts";
import type { PullRequestReadable } from "../ports/capabilities.ts";
import { ForgeCredentialError } from "../ports/forge.ts";
import {
  PULL_REQUEST_MAX_ATTEMPTS,
  type PullRequestDrainOutcome,
  type PullRequestJob,
  type PullRequestStageError,
  pullRequestBackoffMs,
} from "../ports/pull-request-drain.ts";
import type { PullRequestStore } from "../ports/pull-requests.ts";
import type {
  createPullRequestBodyBuilder,
  PullRequestBodyDeps,
} from "./pull-request-body.ts";
import {
  pushRequestMarkerOf,
  withPullRequestTail,
} from "./pull-request-tail.ts";
import { cleanTitle } from "./pull-request-text.ts";

export const isForgeFailure = (error: unknown): boolean =>
  error instanceof ForgeCredentialError || error instanceof GitHubCallError;

/** Pull requests read per branch lookup; a full page ends the stage `uncertain`. */
const BRANCH_LOOKUP_LIMIT = 10;

/**
 * The drain's way to open the pull request of a pushed request: no
 * caller, no receipt here (the drain's settle writes it with the state
 * change). It looks the branch up in every state before it creates, so
 * a retry after a lost answer finds its own pull request, and compares
 * the forge's head commit with the pushed one before anything is stored.
 */
export function createScheduledOpen({
  store,
  catalog,
  gate,
  redact,
  logger,
  bodyFor,
  tailFor,
}: PullRequestBodyDeps &
  ReturnType<typeof createPullRequestBodyBuilder> & {
    readonly store: PullRequestStore;
    readonly gate: GitHubGate;
  }) {
  return async function openForPushRequest(
    job: PullRequestJob,
    options: { deadline: number },
  ): Promise<PullRequestDrainOutcome> {
    const stop = (
      stage: "failed" | "closed_unrecorded" | "uncertain",
      error: PullRequestStageError,
      details?: Record<string, unknown>,
    ): PullRequestDrainOutcome => ({
      kind: "stop",
      stage,
      error,
      ...(details === undefined ? {} : { details }),
    });
    // A call that may or may not have taken effect is asked again; past
    // the last attempt the platform does not guess.
    const unclear = (error: PullRequestStageError): PullRequestDrainOutcome =>
      job.attempt >= PULL_REQUEST_MAX_ATTEMPTS
        ? stop("uncertain", error)
        : {
            kind: "retry",
            error,
            delayMs: pullRequestBackoffMs(job.attempt),
          };
    // GitHub can report the pull request's old head for a moment after a
    // push. A head that is an ancestor of the pushed commit is that lag, so
    // the stage waits out its backoff; any other commit, a failed compare
    // and the last attempt all end the stage.
    const lagsBehind = async (
      forge: PullRequestReadable,
      headSha: string,
    ): Promise<boolean> => {
      try {
        return await forge.isAncestor(headSha, job.gitCommit);
      } catch (error) {
        if (!isForgeFailure(error)) throw error;
        return false;
      }
    };
    const headMoved = async (
      forge: PullRequestReadable,
      seen: { number: number; url: string; headSha: string },
    ): Promise<PullRequestDrainOutcome> => {
      if (
        job.attempt < PULL_REQUEST_MAX_ATTEMPTS &&
        (await lagsBehind(forge, seen.headSha))
      ) {
        return {
          kind: "retry",
          error: "head_moved",
          delayMs: pullRequestBackoffMs(job.attempt),
        };
      }
      return stop("failed", "head_moved", {
        number: seen.number,
        url: seen.url,
        expected_sha: job.gitCommit,
        actual_sha: seen.headSha,
      });
    };
    if (job.attempt > PULL_REQUEST_MAX_ATTEMPTS) {
      return stop("uncertain", "lease_expired");
    }
    const entry = Object.hasOwn(catalog.repositories, job.repositoryId)
      ? catalog.repositories[job.repositoryId]
      : undefined;
    if (
      entry === undefined ||
      job.repositoryBinding === null ||
      repositoryBinding(job.repositoryId, entry) !== job.repositoryBinding
    ) {
      return stop("failed", "catalog_changed");
    }
    const head = job.targetBranch;
    if (!isSessionPushBranch(job.sessionId, head)) {
      return stop("failed", "target_refused");
    }
    let grant: GitHubGrant | null;
    try {
      grant = await gate.grant({
        sessionId: job.sessionId,
        purpose: "pull_request",
        repositoryId: job.repositoryId,
        actor: null,
      });
    } catch (error) {
      if (error instanceof GitHubGateError) {
        const { reasonCode } = error;
        return stop(
          "failed",
          reasonCode === "agent_deleted" ? reasonCode : "github_refused",
          { reason_code: reasonCode },
        );
      }
      if (error instanceof GitHubUnavailableError) {
        return stop("failed", "no_forge");
      }
      if (error instanceof ForgeCredentialError) return unclear("forge_failed");
      throw error;
    }
    if (grant === null) return stop("failed", "no_forge");
    const forge = grant.api;
    const repository = `${grant.repo.owner}/${grant.repo.name}`.toLowerCase();

    let listed: Awaited<ReturnType<typeof forge.findPullRequestsForBranch>>;
    try {
      listed = await forge.findPullRequestsForBranch(head, {
        limit: BRANCH_LOOKUP_LIMIT,
      });
    } catch (error) {
      if (!isForgeFailure(error)) throw error;
      return unclear("lookup_failed");
    }
    // A full page may hide a marked pull request on the next one, and the
    // platform does not guess.
    if (listed.length >= BRANCH_LOOKUP_LIMIT) {
      return stop("uncertain", "lookup_failed", {
        limit: BRANCH_LOOKUP_LIMIT,
      });
    }
    // The marker and the branch name can be written by anyone, so a
    // candidate must also be in this repository, on this head and base.
    const here = listed.filter(
      (found) => found.head === head && found.headRepository === repository,
    );
    const openHere = here.filter((found) => found.state === "open");
    const said = job.intent?.base;
    const [elsewhere] = openHere;
    if (
      said !== undefined &&
      elsewhere !== undefined &&
      openHere.every((found) => found.base !== said)
    ) {
      return stop("failed", "base_differs", {
        number: elsewhere.number,
        url: elsewhere.url,
        base: elsewhere.base,
      });
    }
    // With no base named, the session's own open pull request stays on the
    // one it is into: a later push does not open a second one.
    const earlier = await store.findBranchPullRequest(
      job.ownerId,
      job.sessionId,
      job.repositoryId,
      head,
    );
    const base =
      said ??
      openHere.find((found) => found.number === earlier?.number)?.base ??
      entry.branch;
    const candidates = here.filter((found) => found.base === base);
    const open = candidates.filter((found) => found.state === "open");
    const tail = await tailFor(job);
    if (open.length > 1) {
      return stop("uncertain", "duplicate_pull_request", {
        numbers: open.map((found) => found.number),
      });
    }
    const [adopted] = open;
    if (adopted !== undefined) {
      if (adopted.headSha !== job.gitCommit) return headMoved(forge, adopted);
      // A later push request of the session reuses the branch's open
      // pull request; its tail names this push's commit from now on.
      try {
        await forge.updatePullRequestBody(adopted.number, (current) =>
          withPullRequestTail(current, tail),
        );
      } catch (error) {
        logger.warn("Pull request tail not updated", {
          session_id: job.sessionId,
          push_request_id: job.id,
          number: adopted.number,
          error: error instanceof Error ? error.name : "error",
        });
      }
      return {
        kind: "opened",
        pullRequest: {
          number: adopted.number,
          url: adopted.url,
          head,
          base: adopted.base,
          headSha: adopted.headSha,
          title: null,
          created: false,
        },
      };
    }
    // A pull request created while GitHub still showed the old head is
    // this request's too, so a person closing it must not make the next
    // claim create another.
    const marked: typeof candidates = [];
    for (const found of candidates) {
      if (pushRequestMarkerOf(found.body) !== job.id) continue;
      if (
        found.headSha === job.gitCommit ||
        (await lagsBehind(forge, found.headSha))
      ) {
        marked.push(found);
      }
    }
    if (marked.length > 0) {
      return stop("closed_unrecorded", "closed_unrecorded", {
        numbers: marked.map((found) => found.number),
        urls: marked.map((found) => found.url),
        merged: marked.some((found) => found.mergedAt !== null),
      });
    }
    if (said !== undefined) {
      try {
        if (!(await forge.hasBranch(said))) {
          return stop("failed", "base_not_found", { base: said });
        }
      } catch (error) {
        if (!isForgeFailure(error)) throw error;
        return unclear("lookup_failed");
      }
    }
    // The body can take several forge reads (the repository template), so
    // it is built first and the lease checked right before the create.
    const title = cleanTitle(
      job.intent?.title ?? `Agent session ${job.sessionId}`,
      redact,
    );
    const written = await bodyFor(forge, job, job.intent ?? {}, tail);
    // Too little lease left to create and still record it. This attempt
    // created nothing, but the row does not say whether an earlier one
    // reached the create, so even on the last attempt this is a retry: the
    // next claim ends `uncertain` rather than `failed` (a failed stage
    // invites a second request, and a second pull request).
    if (Date.now() >= options.deadline) {
      return { kind: "retry", error: "lease_expired", delayMs: 0 };
    }
    let made: Awaited<ReturnType<typeof forge.createPullRequest>>;
    try {
      made = await forge.createPullRequest({
        head,
        base,
        title,
        body: written.body,
      });
    } catch (error) {
      if (!isForgeFailure(error)) throw error;
      // Unknown whether GitHub took it; the next claim looks first.
      return unclear("forge_failed");
    }
    // A create the forge answered with an existing pull request (422) was
    // found by head alone; it is held to the same repository, head and
    // base as a listed candidate.
    if (made.head !== head || made.base !== base) {
      return stop("uncertain", "duplicate_pull_request", {
        numbers: [made.number],
        urls: [made.url],
      });
    }
    if (made.headSha !== job.gitCommit) return headMoved(forge, made);
    return {
      kind: "opened",
      pullRequest: {
        number: made.number,
        url: made.url,
        head,
        base: made.base,
        headSha: made.headSha,
        title: made.created ? title : null,
        created: made.created,
        template: made.created ? written.template : null,
      },
    };
  };
}
