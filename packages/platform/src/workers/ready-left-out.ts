import type { WorkerReadyRequest } from "@werft-ai/contracts";
import type { ReadyInput } from "./ports/worker-unit-of-work.ts";

/**
 * What a ready report says the restored checkpoint left out. A fresh start
 * restored nothing, so nothing it names was left out.
 */
export function readyLeftOut(
  request: Pick<
    WorkerReadyRequest,
    "restored_revision" | "unrestored_paths" | "stash_left_out"
  >,
): Pick<ReadyInput, "unrestoredPaths" | "stashLeftOut"> {
  if (request.restored_revision === null) return {};
  const { unrestored_paths: paths, stash_left_out: stash } = request;
  return {
    ...(paths === undefined ? {} : { unrestoredPaths: paths }),
    ...(stash === undefined
      ? {}
      : {
          stashLeftOut: {
            ignored: stash.ignored,
            overLimit: stash.over_limit,
            skipped: stash.skipped,
          },
        }),
  };
}
