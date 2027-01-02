import {
  PULL_REQUEST_OUTCOME_TITLE_MAX_LENGTH,
  type SessionOutcomeCheckError,
} from "@werft-ai/contracts";
import {
  ForgeCredentialError,
  type RepoRef,
  repoRefOf,
} from "../action/ports/forge.ts";
import {
  GITHUB_PAGE_ITEMS,
  type GitHubApi,
  type GitHubRateLimit,
} from "../action/ports/github-api.ts";
import type { SessionCatalog } from "../catalog/index.ts";
import {
  createGitHubConnectionResolver,
  type GitHubConnectionResolver,
} from "../github/index.ts";
import {
  GitHubCallError,
  type GitHubConnections,
  type GitHubGate,
  GitHubGateError,
  GitHubUnavailableError,
} from "../github/ports/github-gate.ts";
import { startPolling } from "../polling.ts";
import type {
  ClaimedOutcome,
  FilesRead,
  OutcomeCheck,
  OutcomeFileChanges,
  SessionOutcomeStore,
} from "./ports/session-outcomes.ts";
import type { TaskCloses } from "./ports/task-closes.ts";

export const OUTCOME_REFRESH_INTERVAL_MS = 60_000;
/** A claimed row a dead replica held is claimed again after this. */
export const OUTCOME_LEASE_MS = 120_000;
/** The most rows one claim of a unit leases. */
export const OUTCOME_CLAIM_MAX = 50;
/** Tasks closed on their settled pull requests per pass. */
const TASK_CLOSES_PER_PASS = 100;
/** Below this share of the limit left, the unit pauses until its reset. */
const PAUSE_BELOW_SHARE = 0.2;
const PAUSE_WITHOUT_RESET_MS = 60_000;

type Logger = {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

/** The most files GitHub lists for a pull request; past it the list is cut. */
const PULL_REQUEST_FILES_LISTED_MAX = 3000;
const PULL_REQUEST_FILES_PER_PAGE = 100;

// GitHub's file statuses by what each did to the file: a copy adds one, a
// rename or a mode change modifies one, and `unchanged` counts as none.
const FILE_CHANGE_OF: Readonly<Record<string, keyof OutcomeFileChanges>> = {
  added: "added",
  copied: "added",
  modified: "modified",
  renamed: "modified",
  changed: "modified",
  removed: "removed",
};

export function fileChangesOf(statuses: readonly string[]): OutcomeFileChanges {
  const counts = { added: 0, modified: 0, removed: 0 };
  for (const status of statuses) {
    const kind = Object.hasOwn(FILE_CHANGE_OF, status)
      ? FILE_CHANGE_OF[status]
      : undefined;
    if (kind !== undefined) counts[kind] += 1;
  }
  return counts;
}

function rateLimited(error: GitHubCallError): boolean {
  return (
    error.status === 429 ||
    (error.status === 403 &&
      (error.rateLimit?.remaining === 0 ||
        error.rateLimit?.retryAfterSeconds != null))
  );
}

/**
 * Reads the state of the pull requests the platform recorded, one GET each, within each rate-limit unit's budget.
 * Each API replica runs one; a claim leases its rows, so no database lock is
 * held while GitHub answers and a late answer never overwrites a newer one.
 */
export function createOutcomeRefresher(deps: {
  store: SessionOutcomeStore;
  /** Closes the tasks whose pull requests this and earlier passes saw settle. */
  tasks?: Pick<TaskCloses, "closeOnPullRequests">;
  /**
   * The file whose change makes this pull request the one its session was
   * asked for; null when it was asked for none.
   */
  askedFile?(outcome: ClaimedOutcome): Promise<string | null>;
  gate: GitHubGate;
  catalog: SessionCatalog;
  connections: GitHubConnections;
  resolver?: GitHubConnectionResolver;
  logger: Logger;
  claimMax?: number;
  leaseMs?: number;
  now?: () => Date;
}) {
  const { store, gate, catalog, logger } = deps;
  const resolver =
    deps.resolver ??
    createGitHubConnectionResolver({
      connections: deps.connections,
      pins: null,
    });
  const claimMax = deps.claimMax ?? OUTCOME_CLAIM_MAX;
  const leaseMs = deps.leaseMs ?? OUTCOME_LEASE_MS;
  const now = deps.now ?? (() => new Date());
  const limits = new Map<string, number>();

  /**
   * Why an App could not reach the repository: its own JWT says whether it is
   * still installed there. A pinned or cached installation id hides that
   * until a token is asked for.
   */
  async function appFailure(
    repositoryId: string,
    repo: RepoRef,
  ): Promise<SessionOutcomeCheckError> {
    const installed = await resolver
      .installed(repositoryId, "author", repo)
      .catch(() => null);
    return installed === false ? "not_found" : "forge_failed";
  }

  /**
   * The due repositories under the unit each one's next request spends from,
   * and those no read can reach with the check error their rows get instead.
   */
  async function units(repositoryIds: readonly string[]) {
    const byKey = new Map<string, string[]>();
    const unreachable = new Map<SessionOutcomeCheckError, string[]>();
    const fail = (id: string, checkError: SessionOutcomeCheckError) =>
      unreachable.set(checkError, [...(unreachable.get(checkError) ?? []), id]);
    for (const id of repositoryIds) {
      const entry = Object.hasOwn(catalog.repositories, id)
        ? catalog.repositories[id]
        : undefined;
      const repo = entry ? repoRefOf(entry.url) : null;
      if (repo === null) continue;
      const choice = await resolver.resolve(id, "author", repo, { pin: false });
      // The gate would refuse every grant: no App or PAT serves it now, or
      // the repository's pin cannot be served.
      if (choice.kind === "none" || choice.kind === "refused") {
        fail(id, "github_refused");
        continue;
      }
      if (choice.kind === "unreachable") {
        fail(
          id,
          choice.pinState === "none_unreachable" ? "not_found" : "forge_failed",
        );
        continue;
      }
      const { connection } = choice;
      let key: string;
      try {
        key = await connection.quotaKey(repo);
      } catch (error) {
        logger.warn("Outcome refresh: rate-limit unit unknown", {
          repository_id: id,
          error: error instanceof Error ? error.name : "error",
        });
        // A PAT whose user is unknown waits out its hour unread; an App's
        // installation lookup failing is the read's own failure.
        if (connection.kind === "app") {
          fail(id, await appFailure(id, repo));
        }
        continue;
      }
      byKey.set(key, [...(byKey.get(key) ?? []), id]);
    }
    return { byKey, unreachable };
  }

  async function reachFailure(
    repositoryId: string,
  ): Promise<SessionOutcomeCheckError> {
    const entry = Object.hasOwn(catalog.repositories, repositoryId)
      ? catalog.repositories[repositoryId]
      : undefined;
    const repo = entry ? repoRefOf(entry.url) : null;
    const source = deps.connections(repositoryId, "author");
    const app =
      source?.kind === "registered" ||
      (source?.kind === "fixed" && source.connection.kind === "app");
    return repo !== null && app
      ? await appFailure(repositoryId, repo)
      : "forge_failed";
  }

  async function read(
    outcome: ClaimedOutcome,
    leased: () => boolean,
    quotaKey: string,
  ): Promise<{
    check: OutcomeCheck;
    rateLimit: GitHubRateLimit | null;
    limited: boolean;
  }> {
    const failed = (checkError: SessionOutcomeCheckError) => ({
      check: { kind: "error" as const, checkError },
      rateLimit: null,
      limited: false,
    });
    const release = {
      check: { kind: "release" as const },
      rateLimit: null,
      limited: false,
    };
    let grant: Awaited<ReturnType<GitHubGate["grant"]>>;
    try {
      grant = await gate.grant({
        sessionId: outcome.sessionId,
        purpose: "outcome_refresh",
        repositoryId: outcome.repositoryId,
        actor: null,
      });
    } catch (error) {
      if (error instanceof GitHubGateError) return failed("github_refused");
      if (error instanceof ForgeCredentialError) {
        return failed(await reachFailure(outcome.repositoryId));
      }
      if (error instanceof GitHubUnavailableError) {
        const source = deps.connections(outcome.repositoryId, "author");
        return failed(
          source?.kind === "registered"
            ? await reachFailure(outcome.repositoryId)
            : "forge_failed",
        );
      }
      throw error;
    }
    if (grant === null) return release;
    // The App was replaced, or its installation moved, after the claim: this
    // read would spend from a unit other than the one that paid for it.
    const unit = await grant.unit().catch(() => null);
    // A slow grant or unit lookup can outlast the lease; another replica may
    // read the row by now.
    if (unit !== quotaKey || !leased()) return release;
    let answer: Awaited<ReturnType<typeof grant.api.getPullRequest>>;
    try {
      answer = await grant.api.getPullRequest(outcome.number);
    } catch (error) {
      if (!(error instanceof GitHubCallError)) {
        return failed("forge_failed");
      }
      if (rateLimited(error)) {
        return {
          check: { kind: "release" },
          rateLimit: error.rateLimit,
          limited: true,
        };
      }
      return {
        ...failed(error.status === 404 ? "not_found" : "forge_failed"),
        rateLimit: error.rateLimit,
      };
    }
    const { pullRequest, rateLimit } = answer;
    const state =
      pullRequest.mergedAt !== null
        ? "merged"
        : pullRequest.state === "closed"
          ? "closed"
          : "open";
    const files =
      state === "merged"
        ? await mergedFiles(grant.api, outcome, pullRequest.changedFiles, {
            quotaKey,
            leased,
          })
        : null;
    if (files?.kind === "release") {
      return {
        check: { kind: "release" },
        rateLimit: files.rateLimit ?? rateLimit,
        limited: files.limited,
      };
    }
    const asked =
      state === "open" ? ((await deps.askedFile?.(outcome)) ?? null) : null;
    const filesRead =
      asked === null
        ? null
        : await changesFile(grant.api, outcome, asked, pullRequest, {
            quotaKey,
            leased,
          });
    if (filesRead !== null && "limitedBy" in filesRead) {
      return {
        check: { kind: "release" },
        rateLimit: filesRead.limitedBy,
        limited: true,
      };
    }
    const time = (value: string | null) =>
      value === null ? null : new Date(value);
    return {
      check: {
        kind: "state",
        state,
        mergedAt: time(pullRequest.mergedAt),
        closedAt: time(pullRequest.closedAt),
        metadata: {
          title: pullRequest.title.slice(
            0,
            PULL_REQUEST_OUTCOME_TITLE_MAX_LENGTH,
          ),
          merge_commit_sha: pullRequest.mergeCommitSha,
          additions: pullRequest.additions,
          deletions: pullRequest.deletions,
          changed_files: pullRequest.changedFiles,
          commits: pullRequest.commits,
          base: pullRequest.base,
          ...(filesRead === null ? {} : { files_read: filesRead }),
          ...(filesRead === null || filesRead.changes === null
            ? {}
            : { changes_environment: filesRead.changes }),
        },
        fileChanges: files?.fileChanges ?? null,
      },
      rateLimit: files?.rateLimit ?? rateLimit,
      limited: false,
    };
  }

  /**
   * Whether an open pull request changes `file`, read once for what it is
   * now. Null, logged, when another read may still tell: no budget left for
   * its pages, or one that failed. A rate limit stops the unit.
   */
  async function changesFile(
    api: Pick<GitHubApi, "listPullRequestFiles">,
    outcome: ClaimedOutcome,
    file: string,
    pullRequest: {
      changedFiles: number | null;
      headSha: string;
      base: string;
    },
    unit: { quotaKey: string; leased: () => boolean },
  ): Promise<FilesRead | { limitedBy: GitHubRateLimit | null } | null> {
    const { changedFiles, headSha, base } = pullRequest;
    const before = outcome.filesRead;
    if (before?.head_sha === headSha && before.base === base) return before;
    const known = (changes: boolean | null) => ({
      head_sha: headSha,
      base,
      changes,
    });
    const unknown = (reason: string) => {
      logger.info("Outcome files not read", {
        outcome_id: outcome.id,
        pull_request: outcome.number,
        reason,
      });
      return null;
    };
    if (changedFiles === null) return unknown("size_unknown");
    const listed = Math.min(changedFiles, PULL_REQUEST_FILES_LISTED_MAX);
    let seen = 0;
    for (let page = 1; seen < listed; page += 1) {
      if (!unit.leased() || !(await store.spend(unit.quotaKey, 1))) {
        return unknown("no_budget");
      }
      try {
        const { files } = await api.listPullRequestFiles(outcome.number, page);
        if (
          files.some(
            ({ filename, previousFilename }) =>
              filename === file || previousFilename === file,
          )
        ) {
          return known(true);
        }
        seen += files.length;
        if (files.length < GITHUB_PAGE_ITEMS) break;
      } catch (error) {
        return error instanceof GitHubCallError && rateLimited(error)
          ? { limitedBy: error.rateLimit }
          : unknown("read_failed");
      }
    }
    if (seen === changedFiles) return known(false);
    unknown("incomplete");
    return changedFiles > PULL_REQUEST_FILES_LISTED_MAX ? known(null) : null;
  }

  /**
   * A merged pull request's files counted by what the merge did to each. It
   * is their only read, as a merged row is never read again; null, logged,
   * when the list cannot be read whole. Its pages spend from the unit as the
   * claim's read does, and a unit without enough left reads it next pass.
   */
  async function mergedFiles(
    api: Pick<GitHubApi, "listPullRequestFileStatuses">,
    outcome: ClaimedOutcome,
    changedFiles: number | null,
    unit: { quotaKey: string; leased: () => boolean },
  ): Promise<
    | {
        kind: "read";
        fileChanges: OutcomeFileChanges | null;
        rateLimit: GitHubRateLimit | null;
      }
    | { kind: "release"; rateLimit: GitHubRateLimit | null; limited: boolean }
  > {
    const unread = (reason: string, rateLimit: GitHubRateLimit | null) => {
      logger.info("Outcome file changes not recorded", {
        outcome_id: outcome.id,
        pull_request: outcome.number,
        reason,
      });
      return { kind: "read" as const, fileChanges: null, rateLimit };
    };
    if (changedFiles === null) return unread("size_unknown", null);
    if (changedFiles > PULL_REQUEST_FILES_LISTED_MAX) {
      return unread("too_many_files", null);
    }
    if (changedFiles === 0) {
      return {
        kind: "read",
        fileChanges: { added: 0, modified: 0, removed: 0 },
        rateLimit: null,
      };
    }
    const pages = Math.ceil(changedFiles / PULL_REQUEST_FILES_PER_PAGE);
    if (!unit.leased() || !(await store.spend(unit.quotaKey, pages))) {
      return { kind: "release", rateLimit: null, limited: false };
    }
    try {
      const { statuses, rateLimit } = await api.listPullRequestFileStatuses(
        outcome.number,
        pages,
      );
      return statuses.length === changedFiles
        ? { kind: "read", fileChanges: fileChangesOf(statuses), rateLimit }
        : unread("incomplete", rateLimit);
    } catch (error) {
      if (!(error instanceof GitHubCallError)) {
        return unread("read_failed", null);
      }
      if (rateLimited(error)) {
        return { kind: "release", rateLimit: error.rateLimit, limited: true };
      }
      return unread("read_failed", error.rateLimit);
    }
  }

  /** When the unit must stop, by what the response said; null to go on. */
  function pauseUntil(
    rateLimit: GitHubRateLimit | null,
    limited: boolean,
  ): Date | null {
    const low =
      limited ||
      (rateLimit?.limit != null &&
        rateLimit.remaining != null &&
        rateLimit.remaining < rateLimit.limit * PAUSE_BELOW_SHARE);
    if (!low) return null;
    if (rateLimit?.retryAfterSeconds != null) {
      return new Date(now().getTime() + rateLimit.retryAfterSeconds * 1000);
    }
    return (
      rateLimit?.reset ?? new Date(now().getTime() + PAUSE_WITHOUT_RESET_MS)
    );
  }

  /** One pass over every unit. Returns how many pull requests it read. */
  async function runOnce(): Promise<number> {
    const { byKey, unreachable } = await units(await store.dueRepositories());
    for (const [checkError, repositoryIds] of unreachable) {
      await store.failDue(repositoryIds, checkError, claimMax);
    }
    let reads = 0;
    for (const [quotaKey, repositoryIds] of byKey) {
      // The lease runs from the claim's transaction start, which is no
      // earlier than this, so the rows are surely still ours before it.
      const leasedUntil = now().getTime() + leaseMs;
      const leased = () => now().getTime() < leasedUntil;
      const claimed = await store.claim({
        quotaKey,
        repositoryIds,
        max: claimMax,
        leaseMs,
      });
      let paused = false;
      for (const outcome of claimed) {
        // Once the unit pauses, the rest go back unread; so do rows whose
        // lease ran out meanwhile, which another replica may hold by now.
        if (paused || !leased()) {
          await store.finish(outcome, { kind: "release" });
          continue;
        }
        const { check, rateLimit, limited } = await read(
          outcome,
          leased,
          quotaKey,
        );
        reads += 1;
        const kept = await store.finish(outcome, check);
        if (!kept) {
          logger.info("Outcome refresh was taken over", {
            outcome_id: outcome.id,
          });
        }
        const until = pauseUntil(rateLimit, limited);
        const limit = rateLimit?.limit ?? null;
        if (
          until !== null ||
          (limit !== null && limits.get(quotaKey) !== limit)
        ) {
          await store.noteRateLimit(quotaKey, { limit, pausedUntil: until });
          if (limit !== null) limits.set(quotaKey, limit);
        }
        if (until !== null) {
          paused = true;
          logger.warn("Outcome refresh paused for a GitHub rate limit", {
            quota_key: quotaKey,
            paused_until: until.toISOString(),
          });
        }
      }
    }
    if (deps.tasks !== undefined) {
      // Its own failure leaves the reads above standing; the next pass tries again.
      try {
        const closed =
          await deps.tasks.closeOnPullRequests(TASK_CLOSES_PER_PASS);
        if (closed > 0) {
          logger.info("Tasks closed on their pull requests", { closed });
        }
      } catch (error) {
        logger.warn("Closing tasks on their pull requests failed", {
          error: error instanceof Error ? error.name : String(error),
        });
      }
    }
    return reads;
  }

  function start(intervalMs = OUTCOME_REFRESH_INTERVAL_MS) {
    return startPolling(
      intervalMs,
      () => runOnce(),
      (error) =>
        logger.warn("Outcome refresh pass failed", {
          error: error instanceof Error ? error.name : String(error),
        }),
    );
  }

  return { runOnce, start };
}
