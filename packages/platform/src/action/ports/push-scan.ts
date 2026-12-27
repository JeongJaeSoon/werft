import { refusedReadNames } from "@werft-ai/runtime-core";
import type { SecretScanFailure } from "../../extensions/index.ts";

/** One file a push adds, written out for the scan, or a text in memory. */
export type PushScanFile = {
  /** Its name in the repository, which some rules go by. */
  readonly path: string;
} & (
  | {
      /** Where its bytes are. */
      readonly from: string;
    }
  | { readonly bytes: Uint8Array }
);

/** A rule that matched and the lines it matched on. Never the value. */
export type PushScanFinding = {
  /** The file's place in the list given. */
  readonly at: number;
  readonly rule: string;
  readonly line: number;
  readonly lastLine: number;
};

export type PushScanResult =
  | { readonly kind: "scanned"; readonly findings: readonly PushScanFinding[] }
  | {
      readonly kind: "failed";
      readonly reason: SecretScanFailure;
      /** For logs: the scanner's exit status or first error line. */
      readonly detail?: string;
    };

/**
 * Looks for secrets in what goes to GitHub: the files a push adds and the
 * texts written there. `scanned` means every file was read whole, whatever its
 * type, and no comment or settings file in them was heeded.
 */
export interface PushScanner {
  /**
   * What the scan writes for itself goes in `directory`, or without one with
   * the other temporary files, which a server may hold in memory.
   */
  scan(
    files: readonly PushScanFile[],
    directory?: string,
  ): Promise<PushScanResult>;
}

const SECRET_FILE = new RegExp(
  `(?:^|/)(?:${refusedReadNames()
    .map((name) =>
      name
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*"),
    )
    .join("|")})(?:/|$)`,
  "i",
);

/** Whether a session may not read a file of this name. */
export const isSecretFileName = (path: string): boolean =>
  SECRET_FILE.test(path);

/** A refused push's line for a file kept out by its name. */
export const secretFilePlace = (path: string, commit: string): string =>
  `${path} (secret file name, commit ${commit})`;

/** The file on the default branch that names what a scan got wrong. */
export const SCAN_IGNORE_FILE = ".gitleaksignore";

/**
 * Whether the file sets what a secret scan looks for or lets by. Only a
 * person merges a change to one.
 */
export const isScanSettingsFile = (path: string): boolean =>
  /(?:^|\/)(?:\.?gitleaks\.toml|\.gitleaksignore)$/i.test(path);
