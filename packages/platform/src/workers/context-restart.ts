import type {
  BootstrapClaimResponse,
  CheckpointRef,
} from "@werft-ai/contracts";
import type { CheckpointPointer } from "../checkpoints/ports/checkpoint-store.ts";
import type { WorkerBinding } from "./ports/worker-unit-of-work.ts";
import type { RestorePlanInput } from "./restorable-runtimes.ts";

/**
 * The claim's `workspace_restore`, `workspace_stale`, `workspace_damaged` and
 * `workspace_reuse`, where it has them. A volume is reused only by a claim handed every additional
 * repository the session ever had: a restore is what leaves one out of the disk.
 */
export function workspaceRestoreOnWire(
  binding: {
    workspaceRestore?: CheckpointRef | undefined;
    workspaceStale?: true | undefined;
    workspaceDamaged?: true | undefined;
    workspaceReuse?: WorkerBinding["workspaceReuse"];
  },
  handed: ReadonlyArray<{ id: string }>,
): {
  workspace_restore?: CheckpointRef;
  workspace_stale?: true;
  workspace_damaged?: true;
  workspace_reuse?: BootstrapClaimResponse["workspace_reuse"];
} {
  const { workspaceRestore, workspaceStale, workspaceDamaged, workspaceReuse } =
    binding;
  return {
    ...(workspaceRestore === undefined
      ? {}
      : { workspace_restore: workspaceRestore }),
    ...(workspaceStale === undefined ? {} : { workspace_stale: true }),
    ...(workspaceDamaged === undefined ? {} : { workspace_damaged: true }),
    ...(workspaceReuse === undefined ||
    !workspaceReuse.heldRepositoryIds.every((id) =>
      handed.some((repository) => repository.id === id),
    )
      ? {}
      : {
          workspace_reuse: {
            nonce: workspaceReuse.nonce,
            fingerprint: workspaceReuse.fingerprint,
            ...(workspaceReuse.instructionsCommit === undefined
              ? {}
              : { instructions_commit: workspaceReuse.instructionsCommit }),
          },
        }),
  };
}

/**
 * The plan of the workspace of a pointer a restart retired: the engine session
 * is not resumed, so no runtime is refused, no earlier revision stands in for
 * a damaged one, and the session's restore base is left as it is.
 */
export function workspaceOnlyPlan(
  request: {
    runtime: {
      cli_version: string;
      engine: string;
      profile_sha256: string;
      sdk_version: string;
    };
  },
  sessionId: string,
  state: { pointer: CheckpointPointer | null; workspaceRestore?: boolean },
): RestorePlanInput {
  return {
    runtime: {
      cliVersion: request.runtime.cli_version,
      engine: request.runtime.engine,
      profileSha256: request.runtime.profile_sha256,
      sdkVersion: request.runtime.sdk_version,
    },
    sessionId,
    pointer: state.workspaceRestore ? state.pointer : null,
    workspaceOnly: true,
  };
}
