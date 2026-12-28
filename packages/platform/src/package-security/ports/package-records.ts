/** A download the packages route refused a session. */
export type PackageHoldReport = {
  /** sha256 of the packages token the refused request carried. */
  tokenHash: Uint8Array;
  registry: string;
  package: string;
  /** `*` when the package itself was refused, every version of it. */
  version: string;
} & (
  | { publishedAt: Date; minReleaseAgeDays: number }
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

/** The packed advisory list, and the sha256 of it. */
export type PackedAdvisoryList = { sha256: string; content: Uint8Array };
