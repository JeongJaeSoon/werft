import { GITHUB_CI_RUNS_MAX } from "@werft-ai/contracts";
import {
  type AdvisoryList,
  JUDGED_ECOSYSTEMS,
  type JudgedRegistry,
} from "@werft-ai/system/package-advisories";
import type { GitHubCommitCi } from "../action/ports/github-api.ts";
import {
  type GitHubDependabotAlertsReadGate,
  type GitHubLockfileReadGate,
  GitHubPermissionError,
  type GitHubPullRequestChecksReadGate,
} from "../github/ports/github-gate.ts";
import { lockedVersionsNow } from "./default-branch-versions.ts";
import { dependabotPackages } from "./dependabot-packages.ts";
import type {
  LockfileReadDue,
  LockfileRepositoryKey,
  PackageFindingsStore,
} from "./ports/package-findings-store.ts";
import type {
  PullRequestChecks,
  RepositoryLockedVersion,
} from "./ports/package-records.ts";
import type { PackageVersion } from "./ports/package-security-store.ts";
import {
  ecosystemOf,
  packageKey,
  vulnerableAmong,
} from "./vulnerable-packages.ts";

const REPOSITORIES_AT_ONCE = 10;
const VERSIONS_AT_ONCE = 2_000;

const REGISTRY_OF = Object.fromEntries(
  Object.entries(JUDGED_ECOSYSTEMS).map(([registry, ecosystem]) => [
    ecosystem,
    registry as JudgedRegistry,
  ]),
) as Record<(typeof JUDGED_ECOSYSTEMS)[JudgedRegistry], JudgedRegistry>;

/**
 * Whether a registry could serve it: a lockfile is text anyone wrote, and the
 * database takes no name that is too long or holds what is no character.
 */
const mayBeTaken = ({ name, version }: { name: string; version: string }) =>
  name.length <= 512 &&
  version.length <= 256 &&
  !/[\p{Cc}\p{Cs}]/u.test(name) &&
  !/[\p{Cc}\p{Cs}]/u.test(version);

const PASSED = new Set(["success", "neutral", "skipped"]);

/** How a commit's checks stand; null where it has none. */
export function checksOf(ci: GitHubCommitCi): PullRequestChecks | null {
  const runs = [...ci.checkRuns, ...ci.workflowRuns];
  const done = runs.filter(({ status }) => status === "completed");
  if (done.some(({ conclusion }) => !PASSED.has(conclusion ?? ""))) {
    return "failing";
  }
  if (done.length < runs.length || ci.truncated) return "running";
  return runs.length === 0 ? null : "passing";
}

export type AdvisoriesInUse = { sha256: string; list: AdvisoryList };

/**
 * Finds out what the package security screen and the agents are told: which
 * vulnerable packages the repositories still hold, how the checks of the pull
 * requests that update them stand, and which versions sessions took have
 * since become known as malicious.
 */
export function createPackageFindings(deps: {
  store: PackageFindingsStore;
  gate: GitHubLockfileReadGate &
    GitHubPullRequestChecksReadGate &
    GitHubDependabotAlertsReadGate;
  /** The advisory list in use; null while there is none. */
  advisories(): Promise<AdvisoriesInUse | null>;
  /** Aborted as the server stops: no answer of GitHub's is waited for then. */
  stopping: AbortSignal;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
}) {
  const { store, gate, logger, stopping } = deps;
  let tracked = false;

  /** Does one part of the work; false, and the rest goes on, where it failed. */
  async function tried(
    what: string,
    part: () => Promise<unknown>,
    of: Record<string, unknown> = {},
  ): Promise<boolean> {
    try {
      await part();
      return true;
    } catch (error) {
      logger.warn(what, { ...of, error });
      return false;
    }
  }

  /** What `ask` answers; throws as the server stops, leaving it to itself. */
  async function untilStopping<T>(ask: () => Promise<T>): Promise<T> {
    stopping.throwIfAborted();
    const stop = Promise.withResolvers<never>();
    const cut = () => stop.reject(stopping.reason);
    stopping.addEventListener("abort", cut, { once: true });
    try {
      return await Promise.race([ask(), stop.promise]);
    } finally {
      stopping.removeEventListener("abort", cut);
    }
  }

  const readLockfiles = (due: readonly LockfileReadDue[]) =>
    Promise.all(
      due.map(async ({ commitSha, ...key }) => {
        try {
          const read = await untilStopping(async () => {
            const repository = await gate.lockfileRead(key);
            return (
              repository && lockedVersionsNow({ logger }, repository, commitSha)
            );
          });
          if (read === null) return;
          await store.saveLockfiles(key, {
            commitSha: read.commitSha,
            versions: read.versions
              .filter(mayBeTaken)
              .map(({ ecosystem, name, version }) => [
                REGISTRY_OF[ecosystem],
                name,
                version,
              ]),
            whole: read.whole,
          });
        } catch (error) {
          if (stopping.aborted) return;
          logger.warn("Lockfiles of a repository not read", {
            repository_id: key.repositoryId,
            error,
          });
        }
      }),
    );

  const readChecks = async () =>
    Promise.all(
      (await store.claimChecksReads(REPOSITORIES_AT_ONCE)).map(
        async ({ sessionId, pullRequest, ...key }) => {
          try {
            const ci = await untilStopping(async () => {
              const api = await gate.pullRequestChecksRead(key);
              if (api === null) return null;
              const { headSha } = (await api.getPullRequest(pullRequest))
                .pullRequest;
              return api.getCommitCi(headSha, GITHUB_CI_RUNS_MAX);
            });
            if (ci !== null) await store.saveChecks(sessionId, checksOf(ci));
          } catch (error) {
            if (stopping.aborted) return;
            logger.warn("Checks of a package update not read", {
              repository_id: key.repositoryId,
              error,
            });
          }
        },
      ),
    );

  /** Reads and saves one repository's alerts; false where GitHub gave none. */
  async function readAlertsOf(key: LockfileRepositoryKey): Promise<boolean> {
    try {
      const alerts = await untilStopping(async () => {
        const api = await gate.dependabotAlertsRead(key);
        return api === null ? null : api.getDependabotAlerts();
      });
      await (alerts === null
        ? store.saveDependabotAlerts(key, "off")
        : store.saveDependabotAlerts(
            key,
            "read",
            dependabotPackages(alerts).filter(mayBeTaken),
          ));
    } catch (error) {
      if (stopping.aborted) {
        await store.releaseDependabotRead(key);
        return false;
      }
      const refused = error instanceof GitHubPermissionError;
      if (!refused) {
        logger.warn("Dependabot alerts of a repository not read", {
          repository_id: key.repositoryId,
          error,
        });
      }
      await store.saveDependabotAlerts(
        key,
        refused ? "not_permitted" : "failed",
      );
      return refused;
    }
    return true;
  }

  const maliciousAmong = (
    list: AdvisoryList,
    versions: readonly PackageVersion[],
  ) =>
    versions.flatMap((taken) => {
      const ecosystem = ecosystemOf(taken.registry);
      const found =
        ecosystem && list.malicious(ecosystem, taken.name, taken.version);
      return found ? [{ ...taken, advisoryId: found.id }] : [];
    });

  /** Raises an alert of each that is malicious; false where one was not. */
  async function alertOf(
    list: AdvisoryList,
    versions: readonly PackageVersion[],
  ): Promise<boolean> {
    let all = true;
    for (const { advisoryId, ...taken } of maliciousAmong(list, versions)) {
      const raised = await tried(
        "A malicious package not told of",
        () => store.raiseAlerts([{ ...taken, advisoryId }]),
        taken,
      );
      all &&= raised;
    }
    return all;
  }

  async function checkInstalls({
    sha256,
    list,
  }: AdvisoriesInUse): Promise<void> {
    if (await store.installsChecked(sha256)) return;
    let after: PackageVersion | null = null;
    let all = true;
    for (;;) {
      const versions: PackageVersion[] = await store.versionsTaken(
        after,
        VERSIONS_AT_ONCE,
      );
      const told = await alertOf(list, versions);
      all &&= told;
      if (stopping.aborted) return;
      after = versions.at(-1) ?? null;
      if (versions.length < VERSIONS_AT_ONCE) break;
    }
    // One not told of is looked at again by the next pass.
    if (all) await store.markInstallsChecked(sha256);
  }

  /** Works out which packages of each repository are vulnerable. */
  async function checkRepositories({
    sha256,
    list,
  }: AdvisoriesInUse): Promise<void> {
    let after: LockfileRepositoryKey | null = null;
    while (!stopping.aborted) {
      const due: Awaited<
        ReturnType<PackageFindingsStore["uncheckedRepositories"]>
      > = await store.uncheckedRepositories(
        sha256,
        REPOSITORIES_AT_ONCE,
        after,
      );
      for (const { versions, ...of } of due) {
        const about = { repository_id: of.repositoryId };
        const judged = await tried(
          "Vulnerable packages of a repository not worked out",
          () =>
            store.saveVulnerable(of, sha256, vulnerableAmong(list, versions)),
          about,
        );
        if (!judged) {
          await tried(
            "A repository not worked out is not remembered as such",
            () => store.forgetChecked(of),
            about,
          );
        }
      }
      after = due.at(-1) ?? null;
      if (due.length < REPOSITORIES_AT_ONCE) break;
    }
  }

  return {
    /**
     * Each part goes on where another failed: no repository, whatever its
     * lockfiles hold, keeps a malicious package from being told of.
     */
    async pass(): Promise<void> {
      if (!tracked) {
        tracked = await tried("Repositories with packages not found", () =>
          store.trackRepositories(),
        );
      }
      await tried("Lockfiles not read", async () =>
        readLockfiles(await store.claimLockfileReads(REPOSITORIES_AT_ONCE)),
      );
      await tried("Checks of package updates not read", readChecks);
      const advisories = await deps.advisories();
      if (advisories === null) return;
      await tried("Vulnerable packages not worked out", () =>
        checkRepositories(advisories),
      );
      await checkInstalls(advisories);
    },

    /**
     * Reads the Dependabot alerts that are due, all of them unless GitHub
     * fails: what is left then waits for the next pass.
     */
    async readDependabotAlerts(): Promise<void> {
      let going = true;
      while (going && !stopping.aborted) {
        const due = await store.claimDependabotReads(REPOSITORIES_AT_ONCE);
        const read = await Promise.all(due.map(readAlertsOf));
        going = due.length === REPOSITORIES_AT_ONCE && !read.includes(false);
      }
    },

    /** What follows from a session having just taken these versions. */
    async tookPackages(
      sessionId: string,
      versions: readonly PackageVersion[],
    ): Promise<void> {
      await tried("Repositories of a session not found", () =>
        store.trackRepositories(sessionId),
      );
      const advisories = await deps.advisories();
      if (advisories === null) return;
      const { list } = advisories;
      await alertOf(list, versions);
      const vulnerable = vulnerableAmong(
        list,
        versions.map(
          ({ registry, name, version }): RepositoryLockedVersion => [
            registry,
            name,
            version,
          ],
        ),
      );
      if (vulnerable.length === 0) return;
      // What the repository held already is not the session's doing.
      await readLockfiles(
        await store.claimLockfileReads(REPOSITORIES_AT_ONCE, sessionId),
      );
      const locked = await store.lockedOfSession(sessionId);
      if (locked === null) return;
      const held = new Set(locked.map((version) => packageKey(...version)));
      const added = vulnerable.filter(
        ({ registry, name, version }) =>
          !held.has(packageKey(registry, name, version)),
      );
      if (added.length > 0) await store.addNotices(sessionId, added);
    },
  };
}

export type PackageFindings = ReturnType<typeof createPackageFindings>;
