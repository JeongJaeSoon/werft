import type {
  BootstrapClaimResponse,
  CheckpointRef,
} from "@werft-ai/contracts";
import { clearWorkspace } from "./checkpoint-restore.ts";
import type { WorkerLogger } from "./console-logger.ts";
import { workspaceIsGone } from "./restore-plan-parts.ts";

/**
 * The claim's `workspace_restore` when the volume holds no workspace to keep:
 * a restarted session's checkpoint, restored without its conversation. With a
 * workspace there, that one is kept as it is and nothing is restored, unless
 * the claim says it is stale.
 */
export async function workspaceToRestore(
  claim: BootstrapClaimResponse,
  workspaceRoot: string,
): Promise<CheckpointRef | null> {
  const kept = claim.restore === null ? claim.workspace_restore : undefined;
  if (kept === undefined) return null;
  return claim.workspace_stale === true ||
    (await workspaceIsGone(workspaceRoot))
    ? kept
    : null;
}

/** Clears a stale volume the claim names nothing to write over it. */
export async function clearStaleVolume(
  claim: BootstrapClaimResponse,
  { logger, workspaceRoot }: { logger: WorkerLogger; workspaceRoot: string },
  signal: AbortSignal,
): Promise<boolean> {
  if (
    claim.workspace_stale !== true ||
    claim.restore !== null ||
    claim.workspace_restore !== undefined
  ) {
    return false;
  }
  await clearWorkspace(workspaceRoot, signal);
  logger.warn("worker.workspace.stale_cleared", {
    execution_generation: claim.execution_generation,
  });
  return true;
}
