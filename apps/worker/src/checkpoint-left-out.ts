import {
  type BootstrapClaimResponse,
  type StashLeftOut,
  unrestoredPathsOf,
  WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
} from "@werft-ai/contracts";
import {
  type CheckpointObjectStore,
  ignoredPathsKey,
  isOwnershipLost,
} from "@werft-ai/runtime-core";
import type { CommitsById } from "./attached-commits.ts";
import { localGit } from "./checkpoint-restore.ts";
import type { WorkerLogger } from "./console-logger.ts";
import { loggedMessageOf } from "./message-of.ts";
import type { WorkspaceCapture } from "./workspace-capture.ts";

/** Thousands of attached repositories fit, and the rest is a few names. */
const MAX_BYTES = 1024 * 1024;

type LeftOutPaths = { count: number; paths: string[] };

/**
 * What a capture left out of the checkpoint, kept beside its manifest for
 * the restore to tell: the paths .gitignore kept out, the submodules whose
 * files or commits it goes without, and how many stash entries could not be
 * carried. Undefined when nothing was left out. `began` goes with it, the
 * commit with submodules that the session's work started from, by which later
 * runs know which of their commits came with the repository. So does `before`,
 * the lost submodules the restore this work goes on from read: the conversation
 * that was told of them may not be the one the next restore opens. `given` is
 * the commit each attached repository was at before the session worked on it,
 * written even where it names none: that none is known is what it says then.
 */
export function leftOutRecord(
  capture: Pick<WorkspaceCapture, "ignored" | "stashLeftOut" | "submodules">,
  began?: string,
  before: LeftOutPaths = { count: 0, paths: [] },
  given?: CommitsById,
): Uint8Array | undefined {
  const { ignored, stashLeftOut, submodules } = capture;
  const filled = submodules && showable(submodules.filled);
  const names = [...new Set([...before.paths, ...(submodules?.lost ?? [])])];
  const unnamed = before.count - before.paths.length;
  const lost = showable(names, names.length + unnamed);
  if (
    ignored.count === 0 &&
    [stashLeftOut, filled, lost, began, given].every((one) => one === undefined)
  ) {
    return undefined;
  }
  return new TextEncoder().encode(
    JSON.stringify({
      ...ignored,
      ...(stashLeftOut === undefined ? {} : { stash: stashLeftOut }),
      ...(filled && { submodules: filled }),
      ...(lost && { lostSubmodules: lost }),
      ...(began === undefined ? {} : { began }),
      ...(given && { given }),
    }),
  );
}

/**
 * Stores what `capture` left out for the manifest at `manifestRef`, which is
 * written after it, so a restore that finds the manifest finds this too. Its
 * put failing costs a restore only what this says.
 */
export async function storeLeftOut(
  capture: WorkspaceCapture,
  to: {
    root: string;
    /** The commit the session's work started from. */
    began: string | null | undefined;
    /** The lost submodules an earlier restore read. */
    lost: LeftOutPaths | undefined;
    /** What `attachedCommits` answered. */
    given: CommitsById | undefined;
    manifestRef: string;
    put: (key: string, bytes: Uint8Array) => Promise<unknown>;
    logger: WorkerLogger;
  },
): Promise<void> {
  const { root, began, manifestRef, put, logger } = to;
  const { signal } = new AbortController();
  const listed = began
    ? await localGit(root, signal, {})(["ls-tree", began, ".gitmodules"])
    : undefined;
  const had = listed?.code === 0 && listed.stdout !== "";
  const lost = capture.submodules?.lost.length ?? 0;
  if (lost > 0) {
    logger.warn("worker.checkpoint.submodules_lost", { count: lost });
  }
  const from = had && began ? began : undefined;
  const record = leftOutRecord(capture, from, to.lost, to.given);
  if (record === undefined) return;
  try {
    await put(ignoredPathsKey(manifestRef), record);
  } catch (error) {
    if (isOwnershipLost(error)) throw error;
    logger.warn("worker.checkpoint.ignored_paths_failed", {
      reason: loggedMessageOf(error),
    });
  }
}

/** Those of `paths` that may be shown, and how many there were in all. */
function showable(
  paths: unknown,
  count: unknown = Array.isArray(paths) ? paths.length : 0,
): LeftOutPaths | undefined {
  const read = unrestoredPathsOf({
    paths,
    count,
    type: "system",
    subtype: WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE,
  });
  return read === null || read.count === 0 ? undefined : read;
}

/**
 * What a new conversation on a volume kept as it is still has to know of the
 * session's last checkpoint, which that volume may have been restored from:
 * the commits its repositories were given at and the submodules it went without.
 */
export async function readKept(
  { objects, logger }: { objects: CheckpointObjectStore; logger: WorkerLogger },
  { workspace_restore: last }: BootstrapClaimResponse,
): Promise<Pick<LeftOut, "began" | "given" | "lostSubmodules">> {
  return last ? await readLeftOut(objects, logger, last.manifest_ref, 0) : {};
}

type LeftOut = {
  unrestored?: LeftOutPaths;
  emptySubmodules?: LeftOutPaths;
  lostSubmodules?: LeftOutPaths;
  stashLeftOut?: StashLeftOut;
  began?: string;
  given?: CommitsById;
};

const COMMIT = /^[0-9a-f]{40,64}$/;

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
): Promise<LeftOut> {
  const key = ignoredPathsKey(manifestRef);
  let unrestored: LeftOutPaths | undefined;
  let emptySubmodules: LeftOutPaths | undefined;
  let lostSubmodules: LeftOutPaths | undefined;
  let began: string | undefined;
  let given: CommitsById | undefined;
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
      lostSubmodules = showable(
        record.lostSubmodules?.paths,
        record.lostSubmodules?.count,
      );
      if (COMMIT.test(record.began)) began = record.began;
      if (typeof record.given === "object" && record.given !== null) {
        given = Object.fromEntries(
          Object.entries(record.given).filter(
            (one): one is [string, string] =>
              typeof one[1] === "string" && COMMIT.test(one[1]),
          ),
        );
      }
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
    ...(unrestored && { unrestored }),
    ...(emptySubmodules && { emptySubmodules }),
    ...(lostSubmodules && { lostSubmodules }),
    ...(began === undefined ? {} : { began }),
    ...(given && { given }),
    ...(ignored + overLimit + stashesSkipped === 0
      ? {}
      : { stashLeftOut: { ignored, overLimit, skipped: stashesSkipped } }),
  };
}
