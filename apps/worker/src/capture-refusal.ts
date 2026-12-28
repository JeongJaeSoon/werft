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
