import type { CheckpointVerdict } from "../checkpoints/ports/checkpoint-verifier.ts";
import type { CommitCheckpointInput } from "./ports/worker-unit-of-work.ts";

export type VerdictFields = Pick<
  CommitCheckpointInput,
  | "checkpointVersionsHeld"
  | "checkpointTranscriptBytes"
  | "checkpointOutputs"
  | "checkpointOutputsDigest"
  | "checkpointChangedOutputs"
  | "checkpointRemoteBaseAttached"
  | "checkpointRemoteBaseCommit"
  | "checkpointRuntime"
  | "checkpointChanges"
>;

/** What the pointer row records of a manifest the verifier accepted. */
export function verdictFields({
  status: _status,
  versionsHeld,
  changes,
  transcriptBytes,
  outputs,
  outputsDigest,
  changedOutputs,
  remoteBaseAttached,
  remoteBaseCommit,
  runtime,
}: Extract<CheckpointVerdict, { status: "verified" }>): VerdictFields {
  return {
    checkpointVersionsHeld: versionsHeld === true,
    ...(transcriptBytes === undefined
      ? {}
      : { checkpointTranscriptBytes: transcriptBytes }),
    ...(outputs === undefined ? {} : { checkpointOutputs: outputs }),
    ...(outputsDigest === undefined
      ? {}
      : { checkpointOutputsDigest: outputsDigest }),
    ...(changedOutputs && { checkpointChangedOutputs: changedOutputs }),
    ...(remoteBaseAttached && {
      checkpointRemoteBaseAttached: remoteBaseAttached,
    }),
    ...(remoteBaseCommit === undefined
      ? {}
      : { checkpointRemoteBaseCommit: remoteBaseCommit }),
    ...(runtime === undefined ? {} : { checkpointRuntime: runtime }),
    checkpointChanges: changes,
  };
}
