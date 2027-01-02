import type { ImageRuntime } from "@werft-ai/runtime-core";

/**
 * The earlier builds whose checkpoints the pinned build resumes, for an
 * installation that configures no image runtime. A release records its own
 * list (`.github/scripts/restorable-runtimes.sh`), which this never adds to.
 *
 * The pinned build is spelled out instead of read from `versions.ts`, so that
 * moving the pin leaves this list behind: it then applies to no worker, and
 * its test fails until someone decides it again. List only a build whose
 * resume test passed on the new pin (`worker-compat.yml`, stages 5 and 6 of
 * `tests/compat/run.sh`), or leave the list empty.
 */
export const CLAUDE_RESTORABLE_RUNTIMES = {
  engine: "claude",
  sdkVersion: "0.3.358",
  cliVersion: "2.1.358",
  restorableRuntimes: [{ sdkVersion: "0.3.334", cliVersion: "2.1.334" }],
} as const satisfies Omit<ImageRuntime, "profileDigestScheme">;
