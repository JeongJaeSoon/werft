import { storedOutputs } from "@werft-ai/runtime-core";
import type {
  CheckpointCore,
  SessionOutputBodyResult,
  SessionOutputsResult,
} from "./checkpoint-service.ts";

export function checkpointOutputs(core: CheckpointCore) {
  const { committedManifest, objects, pinnedVersion, store, verifiedBody } =
    core;
  async function committedOutputs(
    sessionId: string,
  ): Promise<SessionOutputsResult> {
    const pointer = await store.readPointer(sessionId);
    if (pointer === null) return { status: "none" };
    const manifest = await committedManifest(pointer);
    if (manifest === undefined) {
      return {
        status: "unavailable",
        reason: `the manifest of checkpoint revision ${pointer.revision} is missing, damaged or unreadable`,
      };
    }
    return {
      status: "ready",
      revision: pointer.revision,
      outputs: manifest.outputs ?? [],
    };
  }

  return {
    /**
     * The `out/` files the pointer's own checkpoint lists. Finalize verified
     * and held every stored one before the pointer could name it, so only
     * the manifest is read again here, by its pinned version and digest.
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
      const output = storedOutputs(listed.outputs).find(
        (candidate) => candidate.path === path,
      );
      if (output === undefined) return { status: "missing" };
      const chunks = await objects.stream(
        output.key,
        pinnedVersion(output.version),
      );
      if (chunks === undefined) {
        return {
          status: "unavailable",
          reason: `output ${output.key} is not stored`,
        };
      }
      return { status: "ready", output, body: verifiedBody(chunks, output) };
    },
  };
}
