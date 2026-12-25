import { refusedReadNames } from "@werft-ai/runtime-core";
import type { SecretScanFailure } from "../../extensions/index.ts";

/** One file a push adds, written out for the scan. */
export type PushScanFile = {
  /** Where its bytes are. */
  readonly from: string;
  /** Its name in the repository, which some rules go by. */
  readonly path: string;
};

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
 * Looks for secrets in the files a push adds. `scanned` means every file was
 * read whole, whatever its type, and no comment or settings file in them was
 * heeded.
 */
export interface PushScanner {
  /** `deadline`: epoch milliseconds past which the answer comes too late. */
  scan(
    files: readonly PushScanFile[],
    deadline: number,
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

/** The files among a refused push's lines that their names kept out. */
export const secretFilesOf = (places: readonly string[]): string[] => [
  ...new Set(
    places.flatMap(
      (place) =>
        /^(.+) \(secret file name, commit [0-9a-f]+\)$/.exec(place)?.[1] ?? [],
    ),
  ),
];

/** The file on the default branch that names what a scan got wrong. */
export const SCAN_IGNORE_FILE = ".gitleaksignore";

/**
 * Whether the file sets what a secret scan looks for or lets by. Only a
 * person merges a change to one.
 */
export const isScanSettingsFile = (path: string): boolean =>
  /(?:^|\/)(?:\.?gitleaks\.toml|\.gitleaksignore)$/i.test(path);
