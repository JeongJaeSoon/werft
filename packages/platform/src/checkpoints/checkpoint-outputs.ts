import { type FilesWithheld, saidOfWithheld } from "@werft-ai/contracts";
import {
  type CheckpointManifest,
  type CheckpointOutput,
  type ObjectRef,
  type StoredOutput,
  storedOutputs,
  workspacePathsProblem,
} from "@werft-ai/runtime-core";
import type { CheckpointCore } from "./checkpoint-service.ts";
import type { CheckpointStore } from "./ports/checkpoint-store.ts";

/** Why a manifest's outputs are refused by their paths; undefined for none. */
export function outputPathsProblem(
  outputs: readonly CheckpointOutput[] = [],
): string | undefined {
  const unsafe = workspacePathsProblem(outputs.map(({ path }) => path));
  if (unsafe !== undefined) return `manifest lists outputs unsafely: ${unsafe}`;
  const outside = outputs.find(({ path }) => !path.startsWith("out/"));
  return outside && `manifest lists output ${outside.path} outside out/`;
}

/**
 * Whether a ref is one of `outputs` that is deleted for its age, or being
 * deleted, under the checkpoints that name it. Nothing restores from it: its
 * file is in the workspace's own refs. The store is asked once, when first
 * needed.
 */
export function deletedForAge(
  store: CheckpointStore,
  sessionId: string,
  outputs: readonly ObjectRef[],
): (ref: ObjectRef) => Promise<boolean> {
  const named = new Set(outputs);
  let ended: Promise<ReadonlyMap<string, boolean>> | undefined;
  return async (ref) => {
    if (!named.has(ref)) return false;
    ended ??= store.endedOutputs?.(sessionId);
    return (await ended)?.get(ref.key) === true;
  };
}

/**
 * Whether a ref that is not in the store is no fault of the checkpoint that
 * names it: one of `outputs`, as nothing restores from them, whatever is
 * recorded of it. The publish that `stores` it answers for it alone.
 */
export const mayBeMissing = (
  ref: ObjectRef,
  outputs: readonly ObjectRef[],
  stores: (ref: ObjectRef) => boolean,
): boolean => outputs.includes(ref) && !stores(ref);

/**
 * The digests of the outputs `manifest` names that are past their end: stored
 * again where the file is still there, not named from it. Left out for none.
 */
export async function endedDigests(
  store: CheckpointStore,
  sessionId: string,
  manifest: () => Promise<CheckpointManifest | undefined>,
): Promise<{ endedOutputs?: string[] }> {
  const ended = await store.endedOutputs?.(sessionId);
  if (!ended?.size) return {};
  const endedOutputs = storedOutputs((await manifest())?.outputs)
    .filter(({ key }) => ended.has(key))
    .map(({ sha256 }) => sha256);
  return endedOutputs.length === 0 ? {} : { endedOutputs };
}

/** An output past its end: nobody is given its bytes any more. */
export type ExpiredOutput = {
  readonly bytes: number;
  readonly expired: true;
  readonly path: string;
};

export type ListedOutput = CheckpointOutput | ExpiredOutput;

/** Whether its bytes are there to give. */
export const isStored = (output: ListedOutput): output is StoredOutput =>
  "key" in output;

export type SessionOutputsResult =
  | {
      outputs: readonly ListedOutput[];
      revision: number;
      status: "ready";
      /** Why files of the session, `outputs` or not, are left out. */
      withheld?: FilesWithheld | null;
    }
  | { status: "none"; withheld?: FilesWithheld | null }
  | { reason: string; status: "unavailable" };

export type SessionOutputBodyResult =
  | { body: AsyncIterable<Uint8Array>; output: StoredOutput; status: "ready" }
  /** No checkpoint, no such path, or a path listed without its bytes. */
  | { status: "missing" }
  /** Listed, and not in the store: its bytes are nowhere to be given from. */
  | { status: "lost" }
  | { reason: string; status: "unavailable" };

export function checkpointOutputs(core: CheckpointCore) {
  const {
    committedManifest,
    deps,
    objects,
    pinnedVersion,
    store,
    verifiedBody,
  } = core;
  async function committedOutputs(
    sessionId: string,
  ): Promise<SessionOutputsResult> {
    if (deps.withheld === undefined) {
      return {
        status: "unavailable",
        reason: "nothing here says which files nobody is given",
      };
    }
    const pointer = await store.readPointer(sessionId);
    // After the pointer: what it names was written before it was judged.
    const files = await deps.withheld.withheldFiles(sessionId);
    const reasons = new Set(files.unnamed);
    if (pointer === null) {
      return { status: "none", withheld: saidOfWithheld(reasons) };
    }
    const manifest = await committedManifest(pointer);
    if (manifest === undefined) {
      return {
        status: "unavailable",
        reason: `the manifest of checkpoint revision ${pointer.revision} is missing, damaged or unreadable`,
      };
    }
    const ended = await store.endedOutputs?.(sessionId);
    const outputs: ListedOutput[] = [];
    for (const output of manifest.outputs ?? []) {
      const reason = files.output(
        output.path,
        "omitted" in output ? {} : { key: output.key },
      );
      if (reason !== null) reasons.add(reason);
      else if (isStored(output) && ended?.has(output.key)) {
        const { bytes, path } = output;
        outputs.push({ path, bytes, expired: true });
      } else outputs.push(output);
    }
    return {
      status: "ready",
      revision: pointer.revision,
      outputs,
      withheld: saidOfWithheld(reasons),
    };
  }

  return {
    /**
     * The `out/` files the pointer's own checkpoint lists, but for those a
     * deleted request withholds. Finalize verified and held every stored one
     * before the pointer could name it, so only the manifest is read again
     * here, by its pinned version and digest.
     */
    readOutputs: committedOutputs,

    /**
     * One stored output of the pointer's checkpoint, matched by its exact
     * manifest path: the key and version come from the manifest, never from
     * `path`.
     */
    async openOutput(
      sessionId: string,
      path: string,
    ): Promise<SessionOutputBodyResult> {
      const listed = await committedOutputs(sessionId);
      if (listed.status === "none") return { status: "missing" };
      if (listed.status === "unavailable") return listed;
      const output = listed.outputs
        .filter(isStored)
        .find((candidate) => candidate.path === path);
      if (output === undefined) return { status: "missing" };
      const chunks = await objects.stream(
        output.key,
        pinnedVersion(output.version),
      );
      if (chunks === undefined) return { status: "lost" };
      return { status: "ready", output, body: verifiedBody(chunks, output) };
    },
  };
}
