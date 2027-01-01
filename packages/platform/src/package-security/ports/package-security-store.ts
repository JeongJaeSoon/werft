import type { RepositoryUpdateView } from "@werft-ai/contracts/package-security";
import type { Principal } from "../../access-control/index.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type {
  DependabotPackage,
  PackageHoldReason,
  PullRequestChecks,
  RepositoryLockedVersion,
  UpdateUnderWay,
  VulnerablePackage,
} from "./package-records.ts";

/** One version of a package; `*` is the package itself, every version. */
export type PackageVersion = {
  registry: string;
  name: string;
  version: string;
};

/** A session the viewer sees that took the version, or was refused it. */
export type PackageSessionRow = {
  sessionId: string;
  title: string | null;
  agentId: string | null;
  at: Date;
};

/** The sessions of one version: those the viewer sees, and how many more. */
export type PackageSessions = {
  sessions: PackageSessionRow[];
  /** How many of those the viewer sees there are, listed or not. */
  sessionCount: number;
  hiddenSessionCount: number;
};

export type PackageAllowanceRow = {
  id: string;
  allowedByUserId: string;
  allowedAt: Date;
  until: Date;
};

export type PackageBlockRow = PackageVersion & {
  reason: PackageHoldReason;
  /** The advisory that says it is malicious. */
  advisoryId: string | null;
  /** When a release that is too new is taken. */
  availableAt: Date | null;
  blockedAt: Date;
  allowance: PackageAllowanceRow | null;
};

export type PackageInstallRow = PackageVersion & {
  installedAt: Date;
  sessionCount: number;
  /** What says it is malicious, found once it was taken; resolved or not. */
  advisoryId: string | null;
};

type Page = { cursor?: string | undefined; limit: number };
type Reader = { workspaceId: string; viewer: SessionViewer };

export type PackageBlockFilter = PackageHoldReason | "allowed";

/** A repository's vulnerable packages, as the viewer sees them. */
export type RepositoryUpdateRow = {
  repositoryId: string;
  /** `owner/name`. */
  name: string;
  /** Those a session the viewer sees took and the lockfiles still hold. */
  packages: VulnerablePackage[];
  /** What Dependabot last found in it; null where its alerts are not read. */
  alerts: DependabotPackage[] | null;
  /**
   * When `alerts` were read, where the latest read of them failed since; null
   * where they are the latest, or none was ever read.
   */
  alertsFrom: Date | null;
  /**
   * Whether its lockfiles, if any are read, were read whole and checked, and
   * its alerts, if any are read, the last time they were asked for: else
   * there may be more.
   */
  judged: boolean;
  /** Whether some of its lockfiles, or all, were tried and not read. */
  lockfilesUnread: boolean;
  /** The agent of the latest of those sessions. */
  lastAgentId: string | null;
  /** Whether any session, seen or not, works at them now. */
  underWay: boolean;
  /** The session the viewer sees that updates them. */
  session: {
    sessionId: string;
    title: string | null;
    agentId: string | null;
    status: string;
    checks: PullRequestChecks | null;
    /** Its open pull request. */
    pullRequest: { number: number; url: string } | null;
  } | null;
  /** The routine that updates them on its own. */
  automatic: {
    routineId: string;
    agentId: string;
    schedule: NonNullable<RepositoryUpdateView["automatic"]>["schedule"];
    timeZone: string;
    channelId: string;
    on: boolean;
    /**
     * Those of `packages` no session tells it of: of the sessions the viewer
     * sees that took one, none is open to everyone in its channel.
     */
    untold: RepositoryLockedVersion[];
    /** Whether it is told of what Dependabot found. */
    includesAlerts: boolean;
  } | null;
};

/** How the reads of the workspace's Dependabot alerts went. */
export type DependabotReads = {
  /** The repositories whose alerts the App was not granted to read. */
  notPermitted: number;
  /** Those whose latest read failed. */
  failed: number;
  /** Those never read to an end yet. */
  unread: number;
  /** Whether one is being read now. */
  reading: boolean;
};

export type PackageAlertRow = PackageVersion & {
  id: string;
  advisoryId: string;
  installedAt: Date;
  foundAt: Date;
};

export type PackageSecurityStore = {
  /**
   * The repositories sessions the viewer sees took packages in and those whose
   * Dependabot alerts are read, unordered, and how many of the other sessions
   * took a version one of them still has to update.
   */
  updates(query: Reader & { repositoryId?: string | undefined }): Promise<{
    repositories: RepositoryUpdateRow[];
    hiddenSessionCount: number;
    dependabot: DependabotReads;
  }>;
  /**
   * Has the alerts read anew, where due, of the repositories agents use and
   * of those sessions the viewer sees took packages in.
   */
  askDependabotReads(reader: Reader): Promise<void>;
  /**
   * The vulnerable packages that sessions open to everyone in the channel of
   * the repository's routine took, beside what Dependabot found, which it is
   * told of where `includesAlerts`. Nothing of either, and `unread`, while the
   * routine's agent has GitHub or the repository off. Null without a routine.
   */
  automaticUpdates(
    workspaceId: string,
    repositoryId: string,
  ): Promise<{
    name: string;
    packages: VulnerablePackage[];
    alerts: DependabotPackage[];
    /** Whether `alerts` are of an earlier read, the latest having failed. */
    stale: boolean;
    includesAlerts: boolean;
    /** Whether there may be more of what it is told of. */
    unread: boolean;
  } | null>;
  /**
   * The session at the repository's updates, or that left a pull request open,
   * whoever may see it; null for none.
   */
  updateUnderWay(
    workspaceId: string,
    repositoryId: string,
  ): Promise<UpdateUnderWay | null>;
  /** Holds the repository while an update is started; false where another is. */
  claimUpdate(workspaceId: string, repositoryId: string): Promise<boolean>;
  releaseUpdate(workspaceId: string, repositoryId: string): Promise<void>;
  /** Remembers what a session was started for; once a session. */
  startedUpdate(sessionId: string, repositoryId: string): Promise<void>;
  /** The alerts nobody resolved, the latest found first. */
  alerts(query: Reader): Promise<(PackageAlertRow & PackageSessions)[]>;
  /** False for one that is not there or was resolved. */
  resolveAlert(input: {
    workspaceId: string;
    alertId: string;
    userId: string;
    principal: Principal;
    receiptId: string;
  }): Promise<boolean>;
  /**
   * The versions refused, latest first. A malicious one is there whoever's
   * session asked for it; one that is too new only by the sessions the viewer
   * sees, and no longer once it can be taken.
   */
  blocks(
    query: Reader & Page & { filter?: PackageBlockFilter | undefined },
  ): Promise<{ items: PackageBlockRow[]; nextCursor: string | null }>;
  block(
    query: Reader & PackageVersion & { reason: PackageHoldReason },
  ): Promise<(PackageBlockRow & PackageSessions) | null>;
  /** The versions taken by the sessions the viewer sees, latest first. */
  installs(
    query: Reader & Page & { name?: string | undefined },
  ): Promise<{ items: PackageInstallRow[]; nextCursor: string | null }>;
  install(
    query: Reader & PackageVersion,
  ): Promise<(PackageInstallRow & PackageSessions) | null>;
  /** Lets a refused version in until `until`; one already let in stays as it was. */
  allow(input: {
    workspaceId: string;
    version: PackageVersion;
    reason: PackageHoldReason;
    until: Date;
    userId: string;
    principal: Principal;
    receiptId: string;
  }): Promise<PackageAllowanceRow>;
  /** Refuses it again from now on. False where nothing of that id lets it in. */
  endAllowance(input: {
    workspaceId: string;
    allowanceId: string;
    principal: Principal;
    receiptId: string;
  }): Promise<boolean>;
};
