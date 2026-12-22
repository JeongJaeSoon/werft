import type { WorkerReadyRequest } from "@werft-ai/contracts";
import type { ReadyInput } from "./ports/worker-unit-of-work.ts";

/**
 * What a ready report says the restored checkpoint left out. A fresh start
 * restored nothing, so nothing it names was left out.
 */
export function readyLeftOut(
  request: Pick<
    WorkerReadyRequest,
    | "restored_revision"
    | "unrestored_paths"
    | "stash_left_out"
    | "replaced_base"
  >,
): Pick<ReadyInput, "unrestoredPaths" | "stashLeftOut" | "replacedBase"> {
  const { unrestored_paths: paths, stash_left_out: stash } = request;
  // A workspace brought back alone reports no restored revision, and may
  // still have been merged onto a new base.
  const replaced =
    request.replaced_base === undefined
      ? {}
      : { replacedBase: request.replaced_base };
  if (request.restored_revision === null) return replaced;
  return {
    ...replaced,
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
