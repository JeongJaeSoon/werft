import {
  type StashLeftOut,
  unrestoredPathsOf,
  WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
} from "@werft-ai/contracts";
import {
  type CheckpointObjectStore,
  ignoredPathsKey,
} from "@werft-ai/runtime-core";
import type { WorkerLogger } from "./console-logger.ts";
import { messageOf } from "./message-of.ts";
import type { WorkspaceCapture } from "./workspace-capture.ts";

/** Twenty short names and a count fit many times over. */
const MAX_BYTES = 64 * 1024;

type LeftOutPaths = { count: number; paths: string[] };

/**
 * What a capture left out of the checkpoint, kept beside its manifest for
 * the restore to tell: the paths .gitignore kept out, the submodules whose
 * files it goes without, and how many stash entries could not be carried.
 * Undefined when nothing was left out.
 */
export function leftOutRecord(
  capture: Pick<WorkspaceCapture, "ignored" | "stashLeftOut" | "submodules">,
): Uint8Array | undefined {
  const { ignored, stashLeftOut, submodules } = capture;
  if (
    ignored.count === 0 &&
    stashLeftOut === undefined &&
    submodules === undefined
  ) {
    return undefined;
  }
  return new TextEncoder().encode(
    JSON.stringify({
      ...ignored,
      ...(stashLeftOut === undefined ? {} : { stash: stashLeftOut }),
      ...(submodules && {
        submodules: showable(submodules, submodules.length),
      }),
    }),
  );
}

/** Those of `paths` that may be shown, and how many there were in all. */
function showable(paths: unknown, count: unknown): LeftOutPaths | undefined {
  const read = unrestoredPathsOf({
    paths,
    count,
    type: "system",
    subtype: WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
  });
  return read === null || read.count === 0 ? undefined : read;
}

/**
 * What the restore of `manifestRef` left out, read back from beside its
 * manifest, with the stash entries git would not put back. Only what may
 * be shown is read; a missing or unreadable record says nothing about what
 * the capture left out, and does not fail the restore.
 */
export async function readLeftOut(
  objects: CheckpointObjectStore,
  logger: WorkerLogger,
  manifestRef: string,
  stashesSkipped: number,
): Promise<{
  unrestored?: LeftOutPaths;
  emptySubmodules?: LeftOutPaths;
  stashLeftOut?: StashLeftOut;
}> {
  const key = ignoredPathsKey(manifestRef);
  let unrestored: LeftOutPaths | undefined;
  let emptySubmodules: LeftOutPaths | undefined;
  let ignored = 0;
  let overLimit = 0;
  try {
    const head = await objects.head(key);
    const bytes =
      head === undefined || head.bytes > MAX_BYTES
        ? undefined
        : await objects.get(key);
    if (bytes !== undefined) {
      const record = JSON.parse(new TextDecoder().decode(bytes));
      unrestored = showable(record.paths, record.count);
      emptySubmodules = showable(
        record.submodules?.paths,
        record.submodules?.count,
      );
      const count = (value: unknown) =>
        typeof value === "number" && Number.isSafeInteger(value) && value > 0
          ? value
          : 0;
      ignored = count(record.stash?.ignored);
      overLimit = count(record.stash?.overLimit);
    }
  } catch (error) {
    logger.warn("worker.checkpoint.ignored_paths_unread", {
      key,
      reason: messageOf(error),
    });
  }
  return {
    ...(unrestored && { unrestored }),
    ...(emptySubmodules && { emptySubmodules }),
    ...(ignored + overLimit + stashesSkipped === 0
      ? {}
      : { stashLeftOut: { ignored, overLimit, skipped: stashesSkipped } }),
  };
}
