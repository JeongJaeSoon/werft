import {
  type SaveBlockKind,
  UNRESTORED_PATH_PATTERN,
} from "@werft-ai/contracts";

/**
 * Why a capture refuses the workspace: `reason` for the log, in full, and
 * `cause` for people and the agent. A refusal nobody has words for has no
 * cause, and is told of as unknown.
 */
export type Refusal = {
  reason: string;
  cause?: { kind: SaveBlockKind; path?: string };
};

/** `path` is named only where its name may be shown. */
export const because = (
  kind: SaveBlockKind,
  reason: string,
  path?: string,
): Refusal => ({
  reason,
  cause: {
    kind,
    ...(path !== undefined && UNRESTORED_PATH_PATTERN.test(path)
      ? { path }
      : {}),
  },
});

export type CaptureRefused = Refusal & {
  status: "refused";
  /**
   * Set when what the workspace holds is too large to pin: the untracked
   * files over `maxUntrackedBytes` or `maxUntrackedFiles`, the bundle over
   * `maxBundleBytes`, or the tracked files over `maxFileBytes` or
   * `maxStagedBytes`. Fixed by removing files, never by trying again.
   */
  overLimit?: true;
  /** Set with it when a light bundle that builds on none came out too large. */
  measured?: true;
  /**
   * Set when the bundle needs contents the workspace lacks and the capture was
   * not to download them. It says nothing of the size.
   */
  lacking?: true;
};

/** A bare reason is one with no words for people: its cause is unknown. */
export const refused = (
  why: string | Refusal,
  overLimit = false,
): CaptureRefused => ({
  status: "refused",
  ...(typeof why === "string" ? { reason: why } : why),
  ...(overLimit ? { overLimit: true } : {}),
});

export const NO_REPOSITORY = because(
  "git_setup",
  "the workspace .git is not a directory",
);
export const NO_COMMIT = because("git_setup", "HEAD has no commit yet");

const FOUND = { gone: "changing", no_regular_file: "file_type" } as const;

/** Why an untracked file `openWorkspaceFile` would not open is not stored. */
export const unreadable = (
  path: string,
  { found, reason }: { found?: keyof typeof FOUND; reason: string },
): Refusal =>
  found === undefined ? { reason } : because(FOUND[found], reason, path);
