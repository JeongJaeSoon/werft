import { createHash } from "node:crypto";
import type { open } from "node:fs/promises";
import type { CheckpointRef } from "@werft-ai/contracts";
import {
  type CheckpointManifest,
  type CheckpointObjectStore,
  ignoredPathsKey,
  type ObjectRef,
  type RuntimeFingerprint,
  storedOutputs,
  type TranscriptSizeProblem,
} from "@werft-ai/runtime-core";
import type { ManifestVerdict } from "./checkpoint-service-types.ts";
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

export function noop() {
  return undefined;
}

export type Problem = {
  damaged: boolean;
  limit?: TranscriptSizeProblem["reason"];
  reason: string;
};

export function broken(reason: string): Problem {
  return { damaged: true, reason };
}

export function refused(reason: string): Problem {
  return { damaged: false, reason };
}

export type Judgement =
  | ManifestVerdict
  | { damaged: true; reason: string; status: "rejected" };

export function damaged(reason: string): Judgement {
  return { damaged: true, reason, status: "rejected" };
}

export function rejected(reason: string): ManifestVerdict {
  return { reason, status: "rejected" };
}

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

export function checkpointRefOf(checkpoint: CheckpointPointer): CheckpointRef {
  return {
    manifest_ref: checkpoint.manifestRef,
    manifest_sha256: checkpoint.manifestSha256,
    ...(checkpoint.manifestVersion == null
      ? {}
      : { manifest_version: checkpoint.manifestVersion }),
    revision: checkpoint.revision,
  };
}

/**
 * Reads one object through once, hashing it as it arrives and handing each
 * chunk to `sink` before asking for the next; nothing is kept. Undefined for
 * an absent object. Stops at the first chunk that takes the total past
 * `limit`, so an object that is larger than it claimed costs at most that
 * much to find out.
 */
export async function digestObject(
  objects: CheckpointObjectStore,
  key: string,
  version: string | undefined,
  limit: number,
  sink?: (chunk: Uint8Array) => Promise<void>,
): Promise<
  | { bytes: number; sha256: string; status: "read" }
  | { status: "over" }
  | undefined
> {
  const chunks = await objects.stream(key, version);
  if (chunks === undefined) return undefined;
  const hash = createHash("sha256");
  let bytes = 0;
  // Returning from inside the loop ends the iteration, which lets go of the
  // store's connection.
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > limit) return { status: "over" };
    hash.update(chunk);
    await sink?.(chunk);
  }
  return { bytes, sha256: hash.digest("hex"), status: "read" };
}

/**
 * Passes `chunks` through while holding them to `ref`'s size and digest.
 * The last chunk is held back until the digest matches, so a reader counting
 * on `Content-Length` never receives a complete body of the wrong bytes: a
 * mismatch ends the stream with an error one chunk short. In `locked` the
 * pinned version cannot differ; an `unversioned` key can be overwritten.
 */
export async function* verifiedBody(
  chunks: AsyncIterable<Uint8Array>,
  ref: ObjectRef,
): AsyncGenerator<Uint8Array> {
  const hash = createHash("sha256");
  let bytes = 0;
  let held: Uint8Array | undefined;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > ref.bytes) {
      throw new Error(`${ref.key} holds more than its ${ref.bytes} bytes`);
    }
    hash.update(chunk);
    if (held !== undefined) yield held;
    held = chunk;
  }
  const digest = hash.digest("hex");
  if (bytes !== ref.bytes || digest !== ref.sha256) {
    throw new Error(
      `${ref.key} holds ${bytes} bytes hashing to ${digest}, not ${ref.bytes} hashing to ${ref.sha256}`,
    );
  }
  if (held !== undefined) yield held;
}

/** `FileHandle.write` may take less than it was handed. */
export async function writeFully(
  file: Awaited<ReturnType<typeof open>>,
  chunk: Uint8Array,
): Promise<void> {
  for (let offset = 0; offset < chunk.byteLength; ) {
    const { bytesWritten } = await file.write(chunk, offset);
    offset += bytesWritten;
  }
}

// Only a versioned ref has one. Key and digest alone are not enough: an
// unversioned key can be overwritten with different bytes of the same length,
// which passes the HEAD that still runs and would then skip the hash. A
// version cannot be rewritten, so its token stays true. The size is in it
// because a finalize that matches the token skips the HEAD that checks it.
export function refToken(ref: ObjectRef): string | undefined {
  return ref.version === undefined
    ? undefined
    : JSON.stringify([ref.key, ref.sha256, ref.version, ref.bytes]);
}

export function versionSuffix(version: string | undefined): string {
  return version === undefined ? "" : ` (version ${version})`;
}

export type PinnedVersions = ReturnType<typeof pinnedVersions>;

/** The versions one validation read, deduplicated, and which are held. */
export function pinnedVersions() {
  const seen = new Map<
    string,
    { held: boolean; key: string; version: string }
  >();
  return {
    note(key: string, version: string, head: { held?: boolean }) {
      const id = JSON.stringify([key, version]);
      const held = (seen.get(id)?.held ?? false) || head.held === true;
      seen.set(id, { held, key, version });
    },
    unheld() {
      return [...seen.values()]
        .filter((entry) => !entry.held)
        .map(({ key, version }) => ({ key, version }));
    },
  };
}
