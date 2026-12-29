import { saidOfWithheld } from "@werft-ai/contracts";
import { type CheckpointOutput, storedOutputs } from "@werft-ai/runtime-core";
import type {
  CheckpointCore,
  SessionOutputBodyResult,
  SessionOutputsResult,
} from "./checkpoint-service.ts";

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
    const outputs: CheckpointOutput[] = [];
    for (const output of manifest.outputs ?? []) {
      const reason = files.output(
        output.path,
        "omitted" in output ? {} : { key: output.key },
      );
      if (reason === null) outputs.push(output);
      else reasons.add(reason);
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
