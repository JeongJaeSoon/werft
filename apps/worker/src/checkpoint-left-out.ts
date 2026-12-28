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
import { loggedMessageOf } from "./message-of.ts";
import type { WorkspaceCapture } from "./workspace-capture.ts";

/** Twenty short names and a count fit many times over. */
const MAX_BYTES = 64 * 1024;

/**
 * What a capture left out of the checkpoint, kept beside its manifest for
 * the restore to tell: the paths .gitignore kept out, and how many stash
 * entries could not be carried. Undefined when nothing was left out.
 */
export function leftOutRecord(
  capture: Pick<WorkspaceCapture, "ignored" | "stashLeftOut">,
): Uint8Array | undefined {
  const { ignored, stashLeftOut } = capture;
  if (ignored.count === 0 && stashLeftOut === undefined) return undefined;
  return new TextEncoder().encode(
    JSON.stringify({
      ...ignored,
      ...(stashLeftOut === undefined ? {} : { stash: stashLeftOut }),
    }),
  );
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
  unrestored?: { count: number; paths: string[] };
  stashLeftOut?: StashLeftOut;
}> {
  const key = ignoredPathsKey(manifestRef);
  let unrestored: { count: number; paths: string[] } | null = null;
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
      unrestored = unrestoredPathsOf({
        ...record,
        type: "system",
        subtype: WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
      });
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
      // What does not parse is named by the error it raised, not quoted.
      reason:
        error instanceof SyntaxError ? "not JSON" : loggedMessageOf(error),
    });
  }
  return {
    ...(unrestored === null || unrestored.count === 0 ? {} : { unrestored }),
    ...(ignored + overLimit + stashesSkipped === 0
      ? {}
      : { stashLeftOut: { ignored, overLimit, skipped: stashesSkipped } }),
  };
}
