import { GITHUB_CI_RUNS_MAX } from "@werft-ai/contracts";
import {
  type AdvisoryList,
  JUDGED_ECOSYSTEMS,
  type JudgedRegistry,
} from "@werft-ai/system/package-advisories";
import type { GitHubCommitCi } from "../action/ports/github-api.ts";
import type {
  GitHubLockfileReadGate,
  GitHubPullRequestChecksReadGate,
} from "../github/ports/github-gate.ts";
import { lockedVersionsNow } from "./default-branch-versions.ts";
import type {
  LockfileReadDue,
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
  gate: GitHubLockfileReadGate & GitHubPullRequestChecksReadGate;
  /** The advisory list in use; null while there is none. */
  advisories(): Promise<AdvisoriesInUse | null>;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
}) {
  const { store, gate, logger } = deps;
  let tracked = false;

  const readLockfiles = (due: readonly LockfileReadDue[]) =>
    Promise.all(
      due.map(async ({ commitSha, ...key }) => {
        try {
          const repository = await gate.lockfileRead(key);
          const read =
            repository &&
            (await lockedVersionsNow({ logger }, repository, commitSha));
          if (read === null) return;
          await store.saveLockfiles(key, {
            commitSha: read.commitSha,
            versions: read.versions.map(({ ecosystem, name, version }) => [
              REGISTRY_OF[ecosystem],
              name,
              version,
            ]),
          });
        } catch (error) {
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
            const api = await gate.pullRequestChecksRead(key);
            if (api === null) return;
            const { headSha } = (await api.getPullRequest(pullRequest))
              .pullRequest;
            await store.saveChecks(
              sessionId,
              checksOf(await api.getCommitCi(headSha, GITHUB_CI_RUNS_MAX)),
            );
          } catch (error) {
            logger.warn("Checks of a package update not read", {
              repository_id: key.repositoryId,
              error,
            });
          }
        },
      ),
    );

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

  async function checkInstalls(
    { sha256, list }: AdvisoriesInUse,
    stopped: () => boolean,
  ): Promise<void> {
    if (await store.installsChecked(sha256)) return;
    let after: PackageVersion | null = null;
    for (;;) {
      const versions: PackageVersion[] = await store.versionsTaken(
        after,
        VERSIONS_AT_ONCE,
      );
      const malicious = maliciousAmong(list, versions);
      if (malicious.length > 0) await store.raiseAlerts(malicious);
      if (stopped()) return;
      after = versions.at(-1) ?? null;
      if (versions.length < VERSIONS_AT_ONCE) break;
    }
    await store.markInstallsChecked(sha256);
  }

  return {
    async pass(stopped: () => boolean = () => false): Promise<void> {
      if (!tracked) {
        await store.trackRepositories();
        tracked = true;
      }
      await readLockfiles(await store.claimLockfileReads(REPOSITORIES_AT_ONCE));
      await readChecks();
      const advisories = await deps.advisories();
      if (advisories === null) return;
      const { sha256, list } = advisories;
      while (!stopped()) {
        const due = await store.uncheckedRepositories(
          sha256,
          REPOSITORIES_AT_ONCE,
        );
        for (const { versions, ...of } of due) {
          await store.saveVulnerable(
            of,
            sha256,
            vulnerableAmong(list, versions),
          );
        }
        if (due.length < REPOSITORIES_AT_ONCE) break;
      }
      await checkInstalls(advisories, stopped);
    },

    /** What follows from a session having just taken these versions. */
    async tookPackages(
      sessionId: string,
      versions: readonly PackageVersion[],
    ): Promise<void> {
      await store.trackRepositories(sessionId);
      const advisories = await deps.advisories();
      if (advisories === null) return;
      const { list } = advisories;
      const malicious = maliciousAmong(list, versions);
      if (malicious.length > 0) await store.raiseAlerts(malicious);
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
