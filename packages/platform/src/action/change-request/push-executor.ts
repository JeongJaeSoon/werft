import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isSessionPushBranch,
  PUSH_BRANCH_PREFIX,
  type PushRefusal,
} from "@werft-ai/contracts";
import { messageOf } from "@werft-ai/runtime-core";
import { repositoryBinding, type SessionCatalog } from "../../catalog/index.ts";
import type { PushBundlesResult } from "../../checkpoints/index.ts";
import type { AgentPushedBranches } from "../../github/ports/agent-pushed-branches.ts";
import type { GitHubGate } from "../../github/ports/github-gate.ts";
import { startPolling } from "../../polling.ts";
import type { CommitAttributionLedger } from "../ports/commit-attributions.ts";
import type { Pushable } from "../ports/git-push.ts";
import type {
  PushJob,
  PushOutcome,
  PushRequestStore,
} from "../ports/push-requests.ts";
import { createPushSender } from "./push-sender.ts";

/**
 * How long a claim holds its row. The push's git is cut off at
 * `PUSH_DEADLINE_SHARE` of it, so only a dead pusher loses its row, and the
 * rest is slack for clock skew between this host and the database.
 */
export const PUSH_LEASE_MS = 15 * 60_000;
export const PUSH_DEADLINE_SHARE = 0.8;
/** Claims of one request before it is failed instead of taken up again. */
export const PUSH_MAX_ATTEMPTS = 3;
export const PUSH_POLL_INTERVAL_MS = 3_000;

export type PushExecutorLogger = {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

export interface PushBundleSource {
  spoolPushBundles(input: {
    directory: string;
    gitCommit: string;
    revision: number;
    sessionId: string;
  }): Promise<PushBundlesResult>;
}

/**
 * The platform's half of a push request: takes an approved request,
 * checks it may still go where it was pinned, and pushes exactly its commit to
 * `agent/<session-id>` without force. Every way it ends is a `push` receipt.
 *
 * Only `approved` rows are ever claimed (and `pushing` rows whose pusher died),
 * so a request still waiting, rejected or already finished cannot reach git.
 */
export function createPushExecutor(deps: {
  store: PushRequestStore;
  catalog: SessionCatalog;
  gate: GitHubGate;
  bundles: PushBundleSource;
  pusher: Pushable;
  attributions?: CommitAttributionLedger;
  branches: Pick<AgentPushedBranches, "markPushed">;
  logger: PushExecutorLogger;
  leaseMs?: number;
  maxAttempts?: number;
  tempRoot?: string;
}) {
  const { store, catalog, logger } = deps;
  const sender = createPushSender(deps);
  const leaseMs = deps.leaseMs ?? PUSH_LEASE_MS;
  const maxAttempts = deps.maxAttempts ?? PUSH_MAX_ATTEMPTS;

  async function execute(job: PushJob, deadline: number): Promise<PushOutcome> {
    const refuse = (
      refusal: PushRefusal,
      remote?: { remoteUrl: string; remoteRef: string },
    ): PushOutcome => ({ state: "failed", refusal, ...remote });
    if (job.attempt > maxAttempts) return refuse("lease_expired");
    /** The catalog's entry while it is still the one that was asked for. */
    const pinned = () => {
      const entry = Object.hasOwn(catalog.repositories, job.repositoryId)
        ? catalog.repositories[job.repositoryId]
        : undefined;
      return entry !== undefined &&
        repositoryBinding(job.repositoryId, entry) === job.repositoryBinding
        ? entry
        : undefined;
    };
    const repository = pinned();
    if (repository === undefined) return refuse("catalog_changed");
    const branch = job.targetBranch;
    const remote = {
      remoteUrl: repository.url,
      remoteRef: `refs/heads/${branch}`,
    };
    if (
      !isSessionPushBranch(job.sessionId, branch) ||
      !branch.startsWith(PUSH_BRANCH_PREFIX)
    ) {
      return refuse("target_refused", remote);
    }
    const directory = await mkdtemp(
      join(deps.tempRoot ?? tmpdir(), "platform-push-"),
    );
    try {
      const spool = join(directory, "bundles");
      await mkdir(spool);
      const source = await deps.bundles.spoolPushBundles({
        directory: spool,
        gitCommit: job.gitCommit,
        revision: job.checkpointRevision,
        sessionId: job.sessionId,
      });
      if (source.status !== "ready") {
        logger.warn("Push source is unavailable", {
          push_request_id: job.id,
          reason: source.reason,
        });
        return refuse("checkpoint_unavailable", remote);
      }
      const work = join(directory, "git");
      await mkdir(work);
      // A light checkpoint's base is a commit of the session's own
      // repository; another repository does not have it.
      const { remoteBase } = source;
      const baseRepository =
        remoteBase === undefined
          ? null
          : (await store.findSession(job.ownerId, job.sessionId))?.repositoryId;
      return await sender.send(
        {
          sessionId: job.sessionId,
          repositoryId: job.repositoryId,
          repository,
          branch,
        },
        {
          ...(remoteBase === undefined
            ? {}
            : {
                remoteBase: {
                  ...remoteBase,
                  fetch: baseRepository === job.repositoryId,
                },
              }),
          directory: work,
          bundles: source.files,
          commit: job.gitCommit,
          deadline,
          stillAllowed: async () =>
            pinned() !== undefined && (await store.stillAllowed(job)),
        },
        { push_request_id: job.id },
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  }

  /** Runs one claimed request to its end. False when none was waiting. */
  async function runOnce(): Promise<boolean> {
    // Read before the claim, so the deadline cannot trail the lease the
    // database starts at the claim.
    const claimedAt = Date.now();
    const job = await store.claimNextApproved(leaseMs);
    if (job === null) return false;
    let outcome: PushOutcome;
    try {
      outcome = await execute(job, claimedAt + leaseMs * PUSH_DEADLINE_SHARE);
    } catch (error) {
      // A forge or git failure carries no secret in its message
      // (ForgeCredentialError, the pusher's own wording).
      logger.warn("Push failed", {
        push_request_id: job.id,
        error: messageOf(error),
      });
      outcome = { state: "failed", refusal: "push_failed" };
    }
    const finished = await store.finish(job, outcome);
    logger.info(
      finished ? "Push request finished" : "Push request was taken over",
      {
        push_request_id: job.id,
        attempt: job.attempt,
        state: outcome.state,
        ...(outcome.state === "failed" ? { refusal: outcome.refusal } : {}),
      },
    );
    return true;
  }

  /**
   * Polls until stopped. Each replica of the API runs one; the claim's
   * SKIP LOCKED keeps them off each other's rows.
   */
  function start(intervalMs = PUSH_POLL_INTERVAL_MS) {
    return startPolling(
      intervalMs,
      async (stopped) => {
        while (!stopped() && (await runOnce())) {}
      },
      (error) =>
        logger.warn("Push executor could not claim", {
          error: messageOf(error),
        }),
    );
  }

  return { runOnce, start };
}
