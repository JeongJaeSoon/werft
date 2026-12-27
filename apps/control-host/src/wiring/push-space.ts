import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diskRoom } from "@werft-ai/system";

/**
 * What the pushes under way may take of the disk together. GitHub takes one of
 * 2 GiB at most and git keeps its objects beside the pack that came, so two of
 * the largest fit. The chart's volume allows for twice this: two gits that
 * start at the same time each count on what is left.
 */
export const PUSH_SPACE_BYTES = 8 * 1024 ** 3;

/**
 * A directory for bodies on their way through, under `PUSH_SCRATCH_DIR`. The
 * installations name one on the disk there, since their /tmp is memory or
 * small.
 */
export function scratchDirectory(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const path = join(environment.PUSH_SCRATCH_DIR?.trim() || tmpdir(), name);
  mkdirSync(path, { recursive: true });
  return path;
}

/** Where a session's push is held while it is checked and sent. */
export function pushSpaceFromEnv(
  environment: Readonly<Record<string, string | undefined>>,
) {
  const tempRoot = scratchDirectory(environment, "werft-session-pushes");
  return { tempRoot, roomOf: () => diskRoom(tempRoot, PUSH_SPACE_BYTES) };
}
