import type { FlawSeverity } from "@werft-ai/system/package-advisories";

/** A download the packages route refused a session. */
export type PackageHoldReport = {
  /** sha256 of the packages token the refused request carried. */
  tokenHash: Uint8Array;
  registry: string;
  package: string;
  /** `*` when the package itself was refused, every version of it. */
  version: string;
} & (
  | {
      /** Null when the registry does not say. */
      publishedAt: Date | null;
      minReleaseAgeDays: number;
    }
  /** The advisory that says it is malicious. */
  | { advisoryId: string }
);

export type PackageHoldOutcome =
  | { outcome: "recorded"; receiptId: string }
  | { outcome: "duplicate" }
  /** Unknown, revoked, expired, or a token of another purpose. */
  | { outcome: "invalid_token" };

/** The ways a version comes in before it is old enough. */
export const EARLY_PACKAGE_WAYS = ["fix", "lockfile"] as const;
export type EarlyPackageWay = (typeof EARLY_PACKAGE_WAYS)[number];

/** A version a session took. */
export type PackageInstall = {
  registry: string;
  package: string;
  version: string;
  early: EarlyPackageWay | null;
};

/** Why the packages route refuses a version. */
export type PackageHoldReason = "known_malware" | "release_too_new";

/** A version an admin let in, as the packages route is told of it. */
export type PackageAllowance = {
  registry: string;
  package: string;
  /** `*` is every version. */
  version: string;
  reason: PackageHoldReason;
};

/** A version a repository's lockfile holds: its registry, name and version. */
export type RepositoryLockedVersion = [
  registry: string,
  name: string,
  version: string,
];

export type PackageAdvisoryNote = {
  id: string;
  summary: string;
};

/** A version with a known serious vulnerability that has a fix. */
export type VulnerablePackage = {
  registry: string;
  name: string;
  version: string;
  /** Of the worst of `advisories`, which comes first. */
  severity: FlawSeverity;
  /** The version that fixes all of them. */
  fixed: string;
  advisories: PackageAdvisoryNote[];
};

/** A vulnerable version a session added, as its agent is told of it. */
export type PackageNotice = {
  name: string;
  version: string;
  severity: FlawSeverity;
  advisoryId: string;
  fixed: string;
};

/** How the checks of a pull request stand. */
export type PullRequestChecks = "failing" | "running" | "passing";

/** The packed advisory list, and the sha256 of it. */
export type PackedAdvisoryList = { sha256: string; content: Uint8Array };
