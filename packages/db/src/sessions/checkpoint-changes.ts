import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointChanges,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { checkpointFileChanges } from "../schema.ts";
import type { SessionRow } from "./fence.ts";

/**
 * What the committing attempt's state was built on: the fallback's revision
 * when the row records one for this very attempt, the pointer otherwise.
 * Another attempt's fallback says nothing about what this one restored. A
 * base at or below the revision a start_fresh decision retired is
 * no base at all: the engine session started empty, and a fallback past this
 * checkpoint must not restore the history the operator gave up.
 */
export function parentRevisionOf(
  session: Pick<
    SessionRow,
    | "checkpointFallbackRevision"
    | "checkpointRestoreAttemptId"
    | "checkpointRevision"
    | "contextResetCheckpointRevision"
  >,
  attemptId: string,
) {
  const base =
    (session.checkpointRestoreAttemptId === attemptId
      ? session.checkpointFallbackRevision
      : null) ?? session.checkpointRevision;
  return base !== null &&
    session.contextResetCheckpointRevision !== null &&
    base <= session.contextResetCheckpointRevision
    ? CHECKPOINT_ROOT_PARENT
    : base;
}

/**
 * Changes counted against another base than the row's parent describe some
 * other revision: the pointer moved between the count and the commit.
 */
function counted(
  changes: CheckpointChanges | undefined,
  parent: number | null,
) {
  return changes !== undefined && changes.baseRevision === parent
    ? changes
    : undefined;
}

export function checkpointChangeColumns(
  changes: CheckpointChanges | undefined,
  parentRevision: number | null,
) {
  const kept = counted(changes, parentRevision);
  return kept === undefined
    ? {}
    : {
        changedFiles: kept.filesChanged,
        linesAdded: kept.additions,
        linesDeleted: kept.deletions,
      };
}

export async function insertCheckpointFileChanges(
  tx: Database,
  checkpoint: { sessionId: string; revision: number },
  changes: CheckpointChanges | undefined,
  parentRevision: number | null,
): Promise<void> {
  const files = counted(changes, parentRevision)?.files ?? [];
  if (files.length === 0) return;
  await tx.insert(checkpointFileChanges).values(
    files.map((file, position) => ({
      ...checkpoint,
      position,
      path: file.path,
      previousPath: file.previousPath,
      additions: file.additions,
      deletions: file.deletions,
      binary: file.binary,
      untracked: file.untracked,
    })),
  );
}
