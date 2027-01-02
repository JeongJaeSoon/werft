import { createHash } from "node:crypto";
import {
  type CheckpointManifest,
  type CheckpointObjectStore,
  ignoredPathsKey,
  type ObjectRef,
  type RuntimeFingerprint,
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

/**
 * The pointer row copies `runtime` so a launch can pick an image without the
 * object store. A codec is the engine's own, so the platform does not trust
 * it to have refused a fingerprint naming another engine or an empty field:
 * the row would then send the session to an image for something else.
 */
export function runtimeProblem(
  runtime: RuntimeFingerprint,
  engine: string,
): string | undefined {
  if (runtime.engine !== engine) {
    return `manifest runtime engine ${runtime.engine} is not ${engine}`;
  }
  for (const field of ["cliVersion", "profileSha256", "sdkVersion"] as const) {
    if (typeof runtime[field] !== "string" || runtime[field] === "") {
      return `manifest runtime ${field} is empty`;
    }
  }
  return undefined;
}

/** Every bundle a workspace needs, in the order a restore fetches them. */
export function chainOf(
  workspace: CheckpointManifest["workspace"],
): readonly ObjectRef[] {
  return [...(workspace.baseBundles ?? []), workspace.bundle];
}

/**
 * Names one passing bundle verification by everything it depended on: the
 * verifier's version, the digest of every bundle in the chain in order (the
 * earlier checkpoints' bundles this one builds on, then its own), the
 * commit and source branches asked of them, and the remote base they leave
 * history to. Change any one and it is another verification.
 *
 * The digests are the ones the manifest names, and a manifest is the
 * worker's. They stand for the stored bytes only because the control plane
 * holds the bytes to them on both sides: a pass is recorded after it read
 * every link and hashed it to its digest, and reused only after the store's
 * own checksum, or another read, says each link still is (`unchanged`).
 */
export function bundleVerdictKey(
  verifierVersion: string,
  workspace: CheckpointManifest["workspace"],
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        1,
        verifierVersion,
        chainOf(workspace).map((link) => link.sha256),
        workspace.gitCommit,
        (workspace.sources ?? []).map((source) => [source.name, source.commit]),
        // Only when there is one, so a version 2 key is what it was.
        ...(workspace.remoteBase === undefined
          ? []
          : [[workspace.remoteBase.commits, workspace.remoteBase.needs]]),
      ]),
    )
    .digest("hex");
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
    add,
    /**
     * The committed checkpoint's manifest and every object it names, but for
     * the outputs in `ended`.
     */
    addManifest(
      checkpoint: CheckpointPointer,
      manifest: CheckpointManifest,
      ended: ReadonlySet<string> = new Set(),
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
        ...storedOutputs(manifest.outputs).filter(({ key }) => !ended.has(key)),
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

/** An object's bytes, or "over" as soon as it passes `limit`. */
export async function readBounded(
  objects: CheckpointObjectStore,
  key: string,
  version: string | undefined,
  limit: number,
): Promise<Uint8Array | "over" | undefined> {
  const chunks = await objects.stream(key, version);
  if (chunks === undefined) return undefined;
  // Copied into one buffer of our own as it arrives: a store may refill the
  // chunk it handed over, and keeping chunk after chunk would let a body
  // split into tiny pieces cost far more than its bytes.
  let kept = new Uint8Array(Math.min(limit, 64 * 1024));
  let bytes = 0;
  for await (const chunk of chunks) {
    if (bytes + chunk.byteLength > limit) return "over";
    if (bytes + chunk.byteLength > kept.byteLength) {
      const grown = new Uint8Array(
        Math.min(
          limit,
          Math.max(kept.byteLength * 2, bytes + chunk.byteLength),
        ),
      );
      grown.set(kept.subarray(0, bytes));
      kept = grown;
    }
    kept.set(chunk, bytes);
    bytes += chunk.byteLength;
  }
  return kept.subarray(0, bytes);
}

/**
 * The manifest as an `unversioned` deployment reads it: by key alone. The
 * versions are dropped rather than honoured because a store that is not
 * versioned the same way cannot answer them — a bucket restored from a backup
 * gives every object a new version id — and a plan naming them would send the
 * worker after versions that are not there.
 */
export function withoutVersions(
  manifest: CheckpointManifest,
): CheckpointManifest {
  const strip = <T extends ObjectRef>(ref: T): T => {
    const { version: _version, ...rest } = ref;
    return rest as T;
  };
  const revision = (value: CheckpointManifest["transcripts"]["root"]) => ({
    ...value,
    parts: value.parts.map(strip),
  });
  return {
    ...manifest,
    ...(manifest.outputs === undefined
      ? {}
      : {
          outputs: manifest.outputs.map((output) =>
            "omitted" in output ? output : strip(output),
          ),
        }),
    transcripts: {
      root: revision(manifest.transcripts.root),
      subagents: Object.fromEntries(
        Object.entries(manifest.transcripts.subagents).map(([label, value]) => [
          label,
          revision(value),
        ]),
      ),
    },
    workspace: {
      ...manifest.workspace,
      ...(manifest.workspace.baseBundles === undefined
        ? {}
        : { baseBundles: manifest.workspace.baseBundles.map(strip) }),
      bundle: strip(manifest.workspace.bundle),
      untracked: manifest.workspace.untracked.map(strip),
    },
  };
}
