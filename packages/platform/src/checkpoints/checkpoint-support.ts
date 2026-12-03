import {
  type CheckpointManifest,
  ignoredPathsKey,
  type ObjectRef,
  storedOutputs,
} from "@werft-ai/runtime-core";

import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointPointer,
} from "./ports/checkpoint-store.ts";

/**
 * The revision a checkpoint's state was built on. Rows from before the
 * parent was recorded come from a history with no fallback in it
 * where that is always the revision before.
 */
export function parentOf(checkpoint: CheckpointPointer): number | null {
  if (checkpoint.parentRevision === CHECKPOINT_ROOT_PARENT) return null;
  if (checkpoint.parentRevision != null) return checkpoint.parentRevision;
  return checkpoint.revision > 0 ? checkpoint.revision - 1 : null;
}

/**
 * Reads only the engine discriminator, to pick the codec that validates the
 * rest. The platform never interprets a manifest body itself.
 */
export function engineOf(bytes: Uint8Array): string | undefined {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const engine = (parsed as { engine?: unknown }).engine;
    return typeof engine === "string" ? engine : undefined;
  } catch {
    return undefined;
  }
}

/** Maps `items` in fixed-size waves, keeping the results in input order. */
export async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  map: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(
      ...(await Promise.all(items.slice(start, start + size).map(map))),
    );
  }
  return results;
}

/**
 * Runs reads so that the bytes they read at once stay within `limit`; one
 * read larger than it runs alone. A long-lived process frees the chunks of
 * reads running side by side later than they arrive, so reading a large
 * checkpoint all at once costs a multiple of its size for a while.
 */
export function readGate(limit: number) {
  let held = 0;
  let waiting: Array<() => void> = [];
  return async function read<T>(
    bytes: number,
    run: () => Promise<T>,
  ): Promise<T> {
    const need = Math.min(Math.max(bytes, 0), limit);
    while (held > 0 && held + need > limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    held += need;
    try {
      return await run();
    } finally {
      held -= need;
      const woken = waiting;
      waiting = [];
      for (const wake of woken) wake();
    }
  };
}

// Codec registries are plain objects; inherited keys are not codecs.
export function own<T>(record: Readonly<Record<string, T>>, key: string) {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export { sha256Hex as sha256 } from "@werft-ai/runtime-core";

/** Every bundle a workspace needs, in the order a restore fetches them. */
export function chainOf(
  workspace: CheckpointManifest["workspace"],
): readonly ObjectRef[] {
  return [...(workspace.baseBundles ?? []), workspace.bundle];
}

/**
 * Versions to keep, and keys whose every version is kept. Only a row a locked
 * finalize committed (`versionsHeld`) vouches for the versions it names. Any
 * other named whatever the worker reported, which a restore re-reads by key
 * and re-holds, so every version of those keys stays.
 */
/**
 * What a checkpoint pins of the workspace: its bundle chain and every
 * untracked object, one stored object counted once however many files or
 * parts name it.
 */
export function checkpointWorkspaceBytes(
  workspace: CheckpointManifest["workspace"],
): number {
  const untracked = new Map(
    workspace.untracked.map((ref) => [ref.key, ref.bytes]),
  );
  let total = 0;
  for (const ref of chainOf(workspace)) total += ref.bytes;
  for (const bytes of untracked.values()) total += bytes;
  return total;
}

export function keepSet() {
  const keys = new Set<string>();
  const versions = new Set<string>();
  const add = (key: string, version: string | undefined) => {
    if (version === undefined) keys.add(key);
    else versions.add(JSON.stringify([key, version]));
  };
  return {
    /** The committed checkpoint's manifest and every object it names. */
    addManifest(
      checkpoint: CheckpointPointer,
      manifest: CheckpointManifest,
    ): void {
      const trusted = checkpoint.versionsHeld === true;
      add(
        checkpoint.manifestRef,
        trusted ? (checkpoint.manifestVersion ?? undefined) : undefined,
      );
      // Written once beside the manifest and named by no version.
      add(ignoredPathsKey(checkpoint.manifestRef), undefined);
      for (const ref of [
        ...manifest.transcripts.root.parts,
        ...Object.values(manifest.transcripts.subagents).flatMap(
          (revision) => revision.parts,
        ),
        // A bundle's bases live in the directories of the checkpoints that
        // wrote them; this one keeps them for as long as it is kept.
        ...chainOf(manifest.workspace),
        ...manifest.workspace.untracked,
        // An output a later checkpoint inherited stays in the directory of
        // the one that uploaded it, kept for as long as either is.
        ...storedOutputs(manifest.outputs),
      ]) {
        add(ref.key, trusted ? ref.version : undefined);
      }
    },
    has(entry: { key: string; version?: string | undefined }): boolean {
      return (
        keys.has(entry.key) ||
        (entry.version !== undefined &&
          versions.has(JSON.stringify([entry.key, entry.version])))
      );
    },
  };
}
