import type { CheckpointRef } from "@werft-ai/contracts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointChanges,
  TRANSCRIPT_LIMITS,
  transcriptWarnBytes,
  type WorkerFence,
} from "@werft-ai/platform";
import { and, desc, eq, gt, gte, lt } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  achievementJudgments,
  checkpointFileChanges,
  checkpoints,
} from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import { recordEvent } from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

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
 * Whether this checkpoint's out/ list is new evidence: it differs from the
 * parent revision's, path by path, or the session's latest judgment could not
 * read out/ and gave up.
 */
export async function outputsAreEvidence(
  tx: Database,
  sessionId: string,
  parentRevision: number | null,
  digest: string | null,
): Promise<boolean> {
  const [parent] =
    parentRevision === null
      ? []
      : await tx
          .select({
            digest: checkpoints.outputsDigest,
            recorded: checkpoints.outputsRecorded,
          })
          .from(checkpoints)
          .where(
            and(
              eq(checkpoints.sessionId, sessionId),
              eq(checkpoints.revision, parentRevision),
            ),
          );
  // A parent that recorded no list is read as differing.
  if (parent !== undefined && !parent.recorded) return true;
  if ((parent?.digest ?? null) !== digest) return true;
  const [latest] = await tx
    .select({
      status: achievementJudgments.status,
      errorCode: achievementJudgments.errorCode,
    })
    .from(achievementJudgments)
    .where(eq(achievementJudgments.sessionId, sessionId))
    .orderBy(desc(achievementJudgments.createdAt))
    .limit(1);
  return (
    latest?.status === "failed" && latest.errorCode === "outputs_unavailable"
  );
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

export async function warnNearTranscriptLimit(
  tx: Database,
  input: {
    notices: SessionThreadNotices;
    fence: WorkerFence;
    session: SessionRow;
    checkpoint: CheckpointRef;
    turnRowId: number | null;
    now: Date;
  },
  bytes: number,
): Promise<void> {
  const warn = transcriptWarnBytes();
  if (bytes < warn) return;
  // Any earlier checkpoint past the threshold, not just the pointer: a
  // fallback restore resumes a smaller one without the warning becoming news
  // again. Revisions start_fresh retired belong to the engine session it gave up.
  const retired = input.session.contextResetCheckpointRevision;
  const [warned] = await tx
    .select({ revision: checkpoints.revision })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, input.fence.sessionId),
        lt(checkpoints.revision, input.checkpoint.revision),
        retired === null ? undefined : gt(checkpoints.revision, retired),
        gte(checkpoints.transcriptBytes, warn),
      ),
    )
    .limit(1);
  if (warned) return;
  await recordEvent(tx, {
    sessionId: input.fence.sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: "transcript_near_limit",
      transcript_bytes: bytes,
      warn_bytes: warn,
      limit_bytes: TRANSCRIPT_LIMITS.totalBytes,
      checkpoint_revision: input.checkpoint.revision,
    },
    turnRowId: input.turnRowId,
    attemptId: input.fence.attemptId,
    now: input.now,
  });
  await input.notices.enqueueTranscriptNearFullNotices(
    tx,
    input.fence.sessionId,
    bytes,
  );
}
