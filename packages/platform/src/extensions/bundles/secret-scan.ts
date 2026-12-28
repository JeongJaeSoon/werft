/**
 * The secret check of the skill gate (rule 4): what a scanner is given and
 * what it answers. The scanner itself runs outside this package
 * (apps/control-host/src/wiring/secret-scan.ts), because it keeps a thread.
 */

/** One file of a skill version, by its path inside the skill. */
export type SecretScanFile = {
  /** Relative, `/`-separated, no `.` or `..` segment. */
  readonly path: string;
  readonly bytes: Uint8Array;
};

/** A rule that matched, and where. The matched value is never carried. */
export type SecretFinding = {
  readonly rule: string;
  readonly path: string;
  readonly line: number;
};

/**
 * Why a scan has no answer. None of them is a pass: the version is not
 * judged clean, and the next check runs the scan again.
 */
export type SecretScanFailure =
  /** A path that names no file of a skill (absolute, `..`, duplicate). */
  | "input_rejected"
  /**
   * The scan ran past its time limit and was stopped, or the caller's
   * deadline passed while it waited its turn.
   */
  | "timeout"
  /** More findings than the scanner reports. */
  | "output_limit"
  /** The scanner broke, or a file could not be read. */
  | "tool_failed";

export type SecretScanResult =
  | {
      readonly kind: "scanned";
      readonly findings: readonly SecretFinding[];
    }
  | {
      readonly kind: "failed";
      readonly reason: SecretScanFailure;
      /** For logs: the scanner's error code. */
      readonly detail?: string;
    };

/**
 * `scanned` means every file given was read to its end, text or not, the way a
 * push's files are read. What a file holds compressed is not unpacked.
 */
export interface SecretScanner {
  /**
   * A scan past the scanner's concurrency waits its turn; a `scheduled` one
   * (nobody waiting on it) after every other.
   */
  scan(
    files: readonly SecretScanFile[],
    scheduled: ScheduledCheck | undefined,
    /** Whose own rules are looked by, beside Werft's. */
    workspaceId: string,
  ): Promise<SecretScanResult>;
}

/**
 * A check nobody waits on, which goes after every check a person waits on: the
 * push's first, then the daily one's.
 */
export type ScheduledCheck = "push" | "daily";
