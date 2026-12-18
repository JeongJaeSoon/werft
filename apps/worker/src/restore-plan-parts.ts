import { readdir } from "node:fs/promises";
import type { RestorePlanWire } from "@werft-ai/contracts";
import type {
  CheckpointTranscripts,
  ObjectRef,
  TranscriptRevision,
  WorkspaceArtifact,
} from "@werft-ai/runtime-core";
import type { WorkerLogger } from "./console-logger.ts";
import { messageOf } from "./message-of.ts";

/** The version of each object a restore plan pins, by key. */
export function versionsOf(plan: RestorePlanWire): Map<string, string> {
  const versions = new Map<string, string>();
  for (const artifact of plan.artifacts) {
    for (const object of artifact.objects) {
      if (object.version !== undefined)
        versions.set(object.key, object.version);
    }
  }
  return versions;
}

export function transcriptsWith(
  transcripts: CheckpointTranscripts,
  pinned: (ref: ObjectRef) => ObjectRef,
): CheckpointTranscripts {
  const revision = (value: TranscriptRevision): TranscriptRevision => ({
    ...value,
    parts: value.parts.map(pinned),
  });
  return {
    root: revision(transcripts.root),
    subagents: Object.fromEntries(
      Object.entries(transcripts.subagents).map(([subpath, value]) => [
        subpath,
        revision(value),
      ]),
    ),
  };
}

/** One download per stored object, however many paths share its bytes. */
export function distinctRefs(
  untracked: readonly WorkspaceArtifact[],
): ObjectRef[] {
  const byKey = new Map<string, ObjectRef>();
  for (const file of untracked) byKey.set(file.key, file);
  return [...byKey.values()];
}

/** A 503: the store, or the proxy in front of it, had no room for the body. */
export function answeredBusy(error: unknown): boolean {
  return (
    (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata
      ?.httpStatusCode === 503
  );
}

/**
 * One wait before the object store is asked again, after `retries` earlier
 * ones. A wait that the startup budget or a stop ended, not an answer, is
 * said once with what the store last answered, since the stop itself names
 * only the budget; then it throws as the signal does. Nothing is said while
 * the worker goes on.
 */
export async function storeWait(
  options: {
    logger: Pick<WorkerLogger, "error">;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  },
  ms: number,
  signal: AbortSignal,
  caught: unknown,
  retries: number,
): Promise<void> {
  await (options.sleep ?? sleepUnlessAborted)(ms, signal);
  if (!signal.aborted) return;
  options.logger.error("worker.checkpoint.store_wait_ended", {
    reason: messageOf(caught),
    tries: retries + 1,
  });
  signal.throwIfAborted();
}

export function sleepUnlessAborted(
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** What a restore spools into before it writes the tree (`mkdtemp`'s prefix). */
export const RESTORE_SPOOL_PREFIX = ".werft-restore-";

/**
 * Whether the workspace root holds nothing a worker would keep: it is missing
 * or empty, or a restore that cleared it was stopped before it finished (its
 * spool is still at the root). Anything else is the workspace preparer's to
 * judge, a checkout to reuse included.
 */
export async function workspaceIsGone(root: string): Promise<boolean> {
  const entries = await readdir(root).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === "ENOENT") return [];
    throw error;
  });
  return (
    entries.length === 0 ||
    entries.some((entry) => entry.startsWith(RESTORE_SPOOL_PREFIX))
  );
}
