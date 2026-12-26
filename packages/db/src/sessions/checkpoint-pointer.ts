import type { CheckpointRef } from "@werft-ai/contracts";
import type { CheckpointPointer } from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { checkpoints, turns } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import { hasRestorePoint } from "./pause-policy.ts";

/**
 * The pointer as the session row states it, read inside the caller's
 * transaction so it belongs to the same snapshot as the fence. A row that
 * points at a revision with no checkpoint row is corruption, not a state, and
 * is reported rather than read around as "no checkpoint".
 */
export async function readCheckpointPointer(
  tx: Database,
  session: Pick<
    SessionRow,
    "id" | "checkpointRevision" | "checkpointCommittedAt"
  >,
): Promise<CheckpointPointer | null> {
  if (session.checkpointRevision === null) return null;
  const [checkpoint] = await tx
    .select({
      manifestRef: checkpoints.manifestRef,
      manifestSha256: checkpoints.manifestSha256,
      manifestVersion: checkpoints.manifestVersion,
      versionsHeld: checkpoints.versionsHeld,
      parentRevision: checkpoints.parentRevision,
      committedAt: checkpoints.committedAt,
      turnSequence: turns.sequence,
    })
    .from(checkpoints)
    .leftJoin(turns, eq(turns.id, checkpoints.turnId))
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, session.checkpointRevision),
      ),
    )
    .limit(1);
  if (!checkpoint) {
    throw new Error(
      `Session ${session.id} points at checkpoint revision ${session.checkpointRevision}, which has no row`,
    );
  }
  return {
    committedAt: session.checkpointCommittedAt ?? checkpoint.committedAt,
    manifestRef: checkpoint.manifestRef,
    manifestSha256: checkpoint.manifestSha256,
    manifestVersion: checkpoint.manifestVersion,
    parentRevision: checkpoint.parentRevision,
    revision: session.checkpointRevision,
    versionsHeld: checkpoint.versionsHeld,
    turnId:
      checkpoint.turnSequence === null ? null : String(checkpoint.turnSequence),
  };
}

/**
 * What the claim tells the worker to restore: the trusted pointer, the same
 * checkpoint the context verdict was judged against — not the newest row,
 * which a blocker or a start_fresh decision may have left untrusted.
 */
export async function restoreRef(
  tx: Database,
  session: Parameters<typeof hasRestorePoint>[0] &
    Parameters<typeof readCheckpointPointer>[1],
): Promise<CheckpointRef | null> {
  if (!hasRestorePoint(session)) return null;
  const pointer = await readCheckpointPointer(tx, session);
  if (pointer === null) return null;
  return {
    revision: pointer.revision,
    manifest_ref: pointer.manifestRef,
    manifest_sha256: pointer.manifestSha256,
    ...(pointer.manifestVersion === null
      ? {}
      : { manifest_version: pointer.manifestVersion }),
  };
}
