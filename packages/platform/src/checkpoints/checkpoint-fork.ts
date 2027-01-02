import { createHash } from "node:crypto";
import {
  type CheckpointCodec,
  type CheckpointManifest,
  type CheckpointObjectStore,
  type CheckpointOutput,
  ignoredPathsKey,
  type ObjectRef,
  storedOutputs,
  TRANSCRIPT_MIRROR_DIRECTORY,
  type TranscriptRevision,
  transcriptBytes,
  transcriptGenerationOf,
  transcriptParts,
} from "@werft-ai/runtime-core";
import { sessionObjectPrefix } from "./checkpoint-service.ts";
import {
  chainOf,
  engineOf,
  inBatches,
  own,
  sha256,
} from "./checkpoint-support.ts";
import {
  changedOutputs,
  checkpointOutputObjects,
  checkpointOutputsDigest,
} from "./ports/checkpoint-verifier.ts";
import type {
  ForkedCheckpoint,
  SessionForkAsker,
  SessionForkCopy,
  SessionForkCopyOutcome,
  SessionForkCopyStore,
} from "./ports/session-fork-store.ts";

/**
 * The revision a forked session's first checkpoint takes. Its row records no
 * parent (CHECKPOINT_ROOT_PARENT), as the first checkpoint after a
 * start_fresh does, so nothing looks for a revision below it.
 */
export const FORK_REVISION = 1;

// `<revision>/<attempt>/` as the collector reads a checkpoint directory: the
// copies sit under the new session's pointer revision, in an attempt
// directory no worker is handed.
const FORK_DIRECTORY = `checkpoints/${String(FORK_REVISION).padStart(10, "0")}/fork/`;

// Object store requests in flight for one fork: copies, reads and holds.
const COPIES_AT_ONCE = 32;

/**
 * The id of the session a fork opens: the same for the same asker and
 * request key, so asking twice names one session and one place for its
 * objects, and two people's same key names two.
 */
export function forkSessionId(
  asker: SessionForkAsker,
  requestKey: string,
): string {
  const hex = createHash("sha256")
    .update(
      JSON.stringify(["session-fork", asker.ownerId, asker.userId, requestKey]),
    )
    .digest("hex");
  const variant = "89ab"[Number.parseInt(hex.charAt(16), 16) & 3];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Where a copy of the source session's object goes under the new session's
 * prefix; undefined for a key outside what a checkpoint names. A checkpoint
 * directory keeps its path below the fork's own directory, and a transcript
 * part keeps its generation directory: a worker reads a part's transcript and
 * generation back from its key, and two generations number their parts alike.
 */
export function forkedKey(
  sourceSessionId: string,
  forkId: string,
  key: string,
): string | undefined {
  const from = sessionObjectPrefix(sourceSessionId);
  if (!key.startsWith(from) || key.split("/").includes("..")) return undefined;
  const rest = key.slice(from.length);
  const to = sessionObjectPrefix(forkId);
  if (rest.startsWith("checkpoints/")) {
    return `${to}${FORK_DIRECTORY}${rest.slice("checkpoints/".length)}`;
  }
  return rest.startsWith(`${TRANSCRIPT_MIRROR_DIRECTORY}/`)
    ? `${to}${rest}`
    : undefined;
}

export type SessionForkCopierDependencies = {
  codecs: Readonly<Record<string, CheckpointCodec>>;
  /**
   * The digest a codec holds a transcript part list to, which covers the
   * keys: a manifest whose parts moved needs it computed again.
   */
  digestParts: (parts: readonly ObjectRef[]) => string;
  now?: () => number;
  /** Must offer `copy` and `hold`; a fork fails on a store without them. */
  objects: CheckpointObjectStore;
  store: SessionForkCopyStore;
};

type Failed = Extract<SessionForkCopyOutcome, { status: "failed" }>;

const failed = (reason: Failed["reason"], detail: string): Failed => ({
  status: "failed",
  reason,
  detail,
});

function everyRef(manifest: CheckpointManifest): ObjectRef[] {
  return [
    ...transcriptParts(manifest.transcripts),
    ...chainOf(manifest.workspace),
    ...manifest.workspace.untracked,
    ...storedOutputs(manifest.outputs),
  ];
}

/**
 * Copies a session's pointer checkpoint to the place of a session that does
 * not exist yet, so that session's first worker restores it as its own.
 *
 * The objects the manifest names are copied inside the store, each from the
 * version the source checkpoint pinned, so a source collected meanwhile fails
 * the fork instead of copying other bytes. The manifest is then written anew
 * for the new session, and only once it is stored is anything held: a copy
 * given up before that leaves nothing a delete would be refused for.
 *
 * Two passes may work on one fork. Both write the same keys, and the manifest
 * stored first decides which versions the checkpoint names: a pass that finds
 * one takes it as it is. Versions it does not name are left to the new
 * session's own collection.
 */
export function createSessionForkCopier(deps: SessionForkCopierDependencies) {
  const { codecs, digestParts, objects, store } = deps;
  const now = deps.now ?? Date.now;

  function decode(bytes: Uint8Array): CheckpointManifest | undefined {
    const engine = engineOf(bytes);
    const codec = engine === undefined ? undefined : own(codecs, engine);
    try {
      return codec?.decode(bytes);
    } catch {
      return undefined;
    }
  }

  /** Holds everything the stored manifest names, then says what it holds. */
  async function settle(
    fork: SessionForkCopy,
    stored: { bytes: Uint8Array; ref: string; version: string },
  ): Promise<SessionForkCopyOutcome> {
    const hold = objects.hold?.bind(objects);
    const manifest = decode(stored.bytes);
    if (
      hold === undefined ||
      manifest === undefined ||
      manifest.sessionId !== fork.id ||
      manifest.revision !== FORK_REVISION
    ) {
      return failed(
        "source_damaged",
        `${stored.ref} is not the fork's own manifest`,
      );
    }
    const refs = everyRef(manifest);
    const loose = refs.find((ref) => ref.version === undefined);
    if (loose !== undefined) {
      return failed("source_damaged", `${loose.key} names no version`);
    }
    await inBatches(refs, COPIES_AT_ONCE, (ref) =>
      hold(ref.key, ref.version as string),
    );
    await hold(stored.ref, stored.version);
    const prefix = sessionObjectPrefix(fork.id);
    const checkpoint: ForkedCheckpoint = {
      generation: transcriptParts(manifest.transcripts).reduce(
        (highest, part) =>
          Math.max(highest, transcriptGenerationOf(part.key, prefix) ?? 0),
        0,
      ),
      manifestRef: stored.ref,
      manifestSha256: sha256(stored.bytes),
      manifestVersion: stored.version,
      model: fork.source.model,
      outputs: [...checkpointOutputObjects(manifest.outputs)],
      outputsDigest: checkpointOutputsDigest(manifest.outputs),
      takenOutputs: changedOutputs([], manifest.outputs ?? []),
      runtime: manifest.runtime,
      runtimeProfileScheme: fork.source.runtimeProfileScheme,
      transcriptBytes: transcriptBytes(transcriptParts(manifest.transcripts)),
    };
    return { status: "copied", checkpoint };
  }

  async function storedManifest(
    ref: string,
  ): Promise<{ bytes: Uint8Array; ref: string; version: string } | undefined> {
    const head = await objects.head(ref);
    if (head?.version === undefined) return undefined;
    const bytes = await objects.get(ref, head.version);
    return bytes === undefined
      ? undefined
      : { bytes, ref, version: head.version };
  }

  async function copy(
    fork: SessionForkCopy,
    deadline: number,
  ): Promise<SessionForkCopyOutcome> {
    const { source } = fork;
    const copyObject = objects.copy?.bind(objects);
    if (copyObject === undefined || objects.hold === undefined) {
      return failed(
        "store_unsupported",
        "the object store keeps no versions to copy and hold",
      );
    }
    const target = forkedKey(source.sessionId, fork.id, source.manifestRef);
    if (target === undefined) {
      return failed(
        "source_damaged",
        `${source.manifestRef} is not a checkpoint of session ${source.sessionId}`,
      );
    }
    // What earlier passes left. Read from the store each time, since a pass
    // is a process of its own and keeps nothing for the next.
    const left = new Set(await objects.list(sessionObjectPrefix(fork.id)));
    if (left.has(target)) {
      const written = await storedManifest(target);
      if (written !== undefined) return settle(fork, written);
    }

    const bytes = await objects.get(source.manifestRef, source.manifestVersion);
    if (bytes === undefined) {
      return failed("source_missing", `${source.manifestRef} is gone`);
    }
    const named =
      sha256(bytes) === source.manifestSha256 ? decode(bytes) : undefined;
    if (named === undefined || named.sessionId !== source.sessionId) {
      return failed(
        "source_damaged",
        `${source.manifestRef} is not the manifest the source pointer recorded`,
      );
    }
    const ended = await store.endedOutputs(source.sessionId);
    const { outputs: listed = [], ...rest } = named;
    const outputs = listed.filter(
      (output) => "omitted" in output || !ended.has(output.key),
    );
    const manifest: CheckpointManifest = { ...rest, outputs };
    const outputRefs = new Set<ObjectRef>(storedOutputs(outputs));
    const missing = (key: string) => failed("source_missing", `${key} is gone`);
    const tokenOf = (ref: ObjectRef) => JSON.stringify([ref.key, ref.version]);
    type Wanted = {
      key: string;
      ref: ObjectRef;
      token: string;
      version: string;
    };
    const wanted = new Map<string, Wanted>();
    const claims = new Map<string, number>();
    for (const ref of everyRef(manifest)) {
      const token = tokenOf(ref);
      if (wanted.has(token)) continue;
      const key = forkedKey(source.sessionId, fork.id, ref.key);
      if (key === undefined || ref.version === undefined) {
        return failed(
          "source_damaged",
          `${ref.key} is not a versioned object of session ${source.sessionId}`,
        );
      }
      wanted.set(token, { key, ref, token, version: ref.version });
      claims.set(key, (claims.get(key) ?? 0) + 1);
    }
    const copies = new Map<string, { key: string; version: string }>();
    const seen: { gone?: string; late: boolean } = { late: false };
    const copyOf = async ({ key, ref, token, version }: Wanted) => {
      const made = await copyObject(
        { bytes: ref.bytes, key: ref.key, version },
        key,
      );
      if (made !== undefined) copies.set(token, { key, version: made });
      // The new session starts without an output that is not in the store,
      // as it restores without one.
      else if (!outputRefs.has(ref)) seen.gone = ref.key;
    };
    // What is not there yet, for as long as the pass has. A key two source
    // versions share is copied every time: its copy there may be the other's.
    await inBatches([...wanted.values()], COPIES_AT_ONCE, async (want) => {
      if (left.has(want.key) && claims.get(want.key) === 1) return;
      seen.late ||= now() > deadline;
      if (!seen.late) await copyOf(want);
    });
    if (seen.gone !== undefined) return missing(seen.gone);
    if (seen.late) return { status: "pending" };
    // Every object is there: the versions of the copies earlier passes made.
    // Not cut by the pass's time, which would start it over each pass; what
    // one manifest may name bounds it. The bytes are the source version's
    // whoever copied them, so any copy of the right size is taken.
    await inBatches(
      [...wanted.values()].filter((want) => !copies.has(want.token)),
      COPIES_AT_ONCE,
      async (want) => {
        const found = await objects.head(want.key);
        if (found?.version !== undefined && found.bytes === want.ref.bytes) {
          copies.set(want.token, { key: want.key, version: found.version });
        } else {
          await copyOf(want);
        }
      },
    );
    if (seen.gone !== undefined) return missing(seen.gone);
    // Beside the manifest and named by no version: what .gitignore kept out.
    const ignored = ignoredPathsKey(source.manifestRef);
    const ignoredHead = await objects.head(ignored);
    if (
      ignoredHead?.version !== undefined &&
      !left.has(ignoredPathsKey(target))
    ) {
      await copyObject(
        {
          bytes: ignoredHead.bytes,
          key: ignored,
          version: ignoredHead.version,
        },
        ignoredPathsKey(target),
      );
    }
    const moved = <T extends ObjectRef>(ref: T): T => ({
      ...ref,
      ...copies.get(tokenOf(ref)),
    });
    const carried = outputs.flatMap<CheckpointOutput>((output) =>
      "omitted" in output
        ? [output]
        : copies.has(tokenOf(output))
          ? [moved(output)]
          : [],
    );
    const revision = (value: TranscriptRevision): TranscriptRevision => {
      const parts = value.parts.map(moved);
      return { ...value, parts, sha256: digestParts(parts) };
    };
    const codec = own(codecs, manifest.engine) as CheckpointCodec;
    const kept = Object.fromEntries(
      Object.entries(manifest).filter(
        ([part]) =>
          part !== "outputs" &&
          !deps.store.leavesOut.some((left) => left === part),
      ),
    ) as CheckpointManifest;
    const encoded = codec.encode({
      ...kept,
      // A manifest lists its outputs or has no list, never an empty one.
      ...(carried.length > 0 && { outputs: carried }),
      revision: FORK_REVISION,
      sessionId: fork.id,
      transcripts: {
        root: revision(manifest.transcripts.root),
        subagents: Object.fromEntries(
          Object.entries(manifest.transcripts.subagents).map(
            ([label, value]) => [label, revision(value)],
          ),
        ),
      },
      workspace: {
        ...manifest.workspace,
        ...(manifest.workspace.baseBundles === undefined
          ? {}
          : { baseBundles: manifest.workspace.baseBundles.map(moved) }),
        bundle: moved(manifest.workspace.bundle),
        untracked: manifest.workspace.untracked.map(moved),
      },
    });
    const put = await objects.putImmutable(target, encoded.bytes);
    if (put.outcome !== "conflict" && put.version !== undefined) {
      return settle(fork, {
        bytes: encoded.bytes,
        ref: target,
        version: put.version,
      });
    }
    // Another pass stored its manifest first: that one is the checkpoint.
    const theirs = await storedManifest(target);
    return theirs === undefined ? { status: "pending" } : settle(fork, theirs);
  }

  return {
    /**
     * Works on the fork that has waited longest, for about `budgetMs`: the
     * time is looked at before each object, so one copy may run past it. A
     * fork not finished stays for the next pass, which goes on from the
     * copies this one left. An error is the store's or the database's, not a
     * verdict on the fork: it is handed back with the fork left waiting.
     */
    async pass(options: { budgetMs: number }): Promise<{
      error?: unknown;
      forkId: string;
      outcome: SessionForkCopyOutcome;
    } | null> {
      const fork = await store.nextToCopy();
      if (fork === null) return null;
      let outcome: SessionForkCopyOutcome;
      let error: unknown;
      try {
        outcome = await copy(fork, now() + options.budgetMs);
      } catch (thrown) {
        error = thrown;
        outcome = { status: "pending" };
      }
      await store.recordCopy(fork.id, outcome);
      return {
        forkId: fork.id,
        outcome,
        ...(error === undefined ? {} : { error }),
      };
    },
  };
}
