import type {
  DependabotAlertsState,
  DependabotPackage,
  PullRequestChecks,
  RepositoryLockedVersion,
  VulnerablePackage,
} from "./package-records.ts";
import type { PackageVersion } from "./package-security-store.ts";

export type LockfileRepositoryKey = {
  workspaceId: string;
  repositoryId: string;
};

export type LockfileReadDue = LockfileRepositoryKey & {
  /** The commit its lockfiles were last read at. */
  commitSha: string | null;
};

export type PackageFindingsStore = {
  /**
   * Keeps an eye on the repositories of sessions that took packages, of
   * `sessionId` alone when given, whose lockfiles are then due sooner.
   */
  trackRepositories(sessionId?: string): Promise<void>;
  /**
   * The repositories whose default branch is due a look, or those of
   * `sessionId` never read, taken by this caller alone.
   */
  claimLockfileReads(
    limit: number,
    sessionId?: string,
  ): Promise<LockfileReadDue[]>;
  saveLockfiles(
    key: LockfileRepositoryKey,
    read: {
      commitSha: string;
      versions: RepositoryLockedVersion[];
      /** Whether that is all they hold: false where one could not be read. */
      whole: boolean;
    },
  ): Promise<void>;
  /**
   * Those whose vulnerable packages `sha256`, a list, did not yet say, in one
   * order, after `after`.
   */
  uncheckedRepositories(
    sha256: string,
    limit: number,
    after: LockfileRepositoryKey | null,
  ): Promise<
    (LockfileRepositoryKey & {
      commitSha: string;
      versions: RepositoryLockedVersion[];
    })[]
  >;
  /** Nothing is saved where the lockfiles were read again meanwhile. */
  saveVulnerable(
    of: LockfileRepositoryKey & { commitSha: string },
    sha256: string,
    packages: readonly VulnerablePackage[],
  ): Promise<void>;
  /** Remembers that no list says which of its packages are vulnerable. */
  forgetChecked(
    of: LockfileRepositoryKey & { commitSha: string },
  ): Promise<void>;

  /**
   * The repositories whose Dependabot alerts are due a read, taken by this
   * caller alone: those an agent uses, and any other only as it was asked for.
   */
  claimDependabotReads(limit: number): Promise<LockfileRepositoryKey[]>;
  /** One claimed was not read after all: it is due at once. */
  releaseDependabotRead(key: LockfileRepositoryKey): Promise<void>;
  /**
   * `packages` go with `read` alone. A failed read keeps those of the last,
   * and leaves one that was not permitted as it was.
   */
  saveDependabotAlerts(
    key: LockfileRepositoryKey,
    state: DependabotAlertsState,
    packages?: readonly DependabotPackage[],
  ): Promise<void>;

  /** Open pull requests of update sessions whose checks are due a look. */
  claimChecksReads(
    limit: number,
  ): Promise<
    (LockfileRepositoryKey & { sessionId: string; pullRequest: number })[]
  >;
  saveChecks(
    sessionId: string,
    checks: PullRequestChecks | null,
  ): Promise<void>;

  /** Whether every version taken was checked against the list. */
  installsChecked(sha256: string): Promise<boolean>;
  markInstallsChecked(sha256: string): Promise<void>;
  /** The versions sessions took, in one order, after `after`. */
  versionsTaken(
    after: PackageVersion | null,
    limit: number,
  ): Promise<PackageVersion[]>;
  /**
   * Raises an alert in each workspace that took a version now known to be
   * malicious without an owner having let it in, and tells its owners and
   * those who started the sessions. Once a workspace and version.
   */
  raiseAlerts(
    versions: readonly (PackageVersion & { advisoryId: string })[],
  ): Promise<void>;

  /**
   * What the lockfiles of the session's repositories hold; null while one of
   * them could not be read.
   */
  lockedOfSession(sessionId: string): Promise<RepositoryLockedVersion[] | null>;
  /** Has the session's agent told of them, each package once. */
  addNotices(
    sessionId: string,
    packages: readonly VulnerablePackage[],
  ): Promise<void>;
};
