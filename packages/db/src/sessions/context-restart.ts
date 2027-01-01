import { type CheckpointRef, CUT_OFF_TURN_REASONS } from "@werft-ai/contracts";
import type { WorkerBinding } from "@werft-ai/platform";
import { and, desc, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  attempts,
  checkpoints,
  sessionRepositoryAttachments,
  sessionRepositoryPins,
  sessions,
  turns,
} from "../schema.ts";
import { contextCoverage } from "./context-gap.ts";
import type { SessionRow } from "./fence.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import { cancelParkedRequests } from "./pending-requests.ts";
import { RESTORE_FAILURES_CLEARED } from "./restore-failures.ts";
import type { RestartColumn } from "./session-state.ts";
import { restartedWorkspace, volumeIsStale } from "./workspace-volume.ts";

/** Nothing of what SESSION_STATE says a restart leaves. */
type RestartWrites = Partial<Record<RestartColumn, unknown>>;

/**
 * What giving a session's context up writes on its row, whoever decides it
 * (an operator's start_fresh, a person's restart): the turns up to
 * `turnSequence` stop counting as a context gap, the pointer is retired, and
 * what was recorded about restoring it goes with it.
 *
 * The row remembers the last pointer retired only, as the threshold below
 * which nothing is built on. Every one retired is marked on its own
 * checkpoint row here, which is what collection keeps by: the transcript and
 * workspace of a context given up are not deleted with it. A session running
 * on a fallback base has its pointer damaged, and the base is the last state
 * of that context that verified, so the base is marked with it. What the
 * session row named before is marked too: a context given up before rows were
 * marked is kept by that column alone, and this retirement moves it.
 */
export async function retireContext(
  tx: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "checkpointFallbackRevision"
    | "checkpointRevision"
    | "contextResetCheckpointRevision"
  >,
  turnSequence: number | null,
  now: Date,
) {
  const retired = [
    session.checkpointRevision,
    session.checkpointFallbackRevision,
    session.contextResetCheckpointRevision,
  ].filter((revision) => revision !== null);
  if (retired.length > 0) {
    await tx
      .update(checkpoints)
      .set({ contextRetiredAt: now })
      .where(
        and(
          eq(checkpoints.sessionId, session.id),
          inArray(checkpoints.revision, retired),
          // A restart before any checkpoint of the new context retires the
          // same pointer again: when it was first given up stays.
          isNull(checkpoints.contextRetiredAt),
        ),
      );
  }
  return {
    contextResetTurnSequence: turnSequence,
    contextResetCheckpointRevision:
      session.checkpointRevision ?? session.contextResetCheckpointRevision,
    checkpointPendingReason: null,
    checkpointPendingCause: null,
    checkpointPendingAttemptId: null,
    // A fallback base is at or below the retired pointer, so it goes with it.
    checkpointFallbackRevision: null,
    checkpointRestoreAttemptId: null,
    // The failing restore was of a checkpoint that is retired now.
    ...RESTORE_FAILURES_CLEARED,
  } as const satisfies RestartWrites;
}

/** Nothing of a restart is left: none asked, no workspace to bring back. */
export const CONTEXT_RESTART_CLEARED = {
  contextRestartRequestedAt: null,
  workspaceRestoreRevision: null,
} as const;

type RestartColumns = Pick<
  SessionRow,
  "contextRestartRequestedAt" | "workspaceRestoreRevision"
>;

/**
 * Whether the session's next worker has to know of a restart: one is asked
 * for, or one was applied and no checkpoint of the new context has committed.
 */
export function restartsContext(session: RestartColumns): boolean {
  return (
    session.contextRestartRequestedAt !== null ||
    session.workspaceRestoreRevision !== null
  );
}

/**
 * What keeps a worker from carrying the session's restore: a restart it would
 * not know of, a volume it would not know is behind the workspace, or a
 * checkpoint that leaves out what the remote has. The
 * pointer is what a restore opens, whether as the session's context or as a
 * workspace alone.
 */
export async function restoreUnmet(
  tx: Database,
  worker: {
    executionId: string;
    workspaceRestore?: boolean;
    workspaceStale?: boolean;
    remoteBaseRestore?: boolean;
    attachedBaseRestore?: boolean;
  },
  session: SessionRow,
) {
  if (worker.workspaceRestore !== true && restartsContext(session)) {
    return { outcome: "workspace_restore_unsupported" } as const;
  }
  // It would go on from what the volume holds. A restore replaces that.
  if (
    worker.workspaceStale !== true &&
    !hasRestorePoint(session) &&
    (await volumeIsStale(tx, session, worker.executionId))
  ) {
    return { outcome: "workspace_restore_unsupported" } as const;
  }
  const restores = hasRestorePoint(session) || holdsWorkspaceRestore(session);
  if (worker.attachedBaseRestore === true || !restores) return null;
  const [pointer] = await tx
    .select({
      remoteBaseCommit: checkpoints.remoteBaseCommit,
      remoteBaseAttached: checkpoints.remoteBaseAttached,
    })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, session.checkpointRevision as number),
      ),
    );
  if (pointer?.remoteBaseAttached) {
    return { outcome: "attached_base_restore_unsupported" } as const;
  }
  return pointer?.remoteBaseCommit && worker.remoteBaseRestore !== true
    ? ({ outcome: "remote_base_restore_unsupported" } as const)
    : null;
}

/**
 * Whether a turn belongs to a context given up, so it is not carried on: one a
 * restart is asked over, or one at or before the last context reset.
 */
export function givenUpContext(
  session: Pick<
    SessionRow,
    "contextRestartRequestedAt" | "contextResetTurnSequence"
  >,
  turnSequence: number,
): boolean {
  return (
    session.contextRestartRequestedAt !== null ||
    turnSequence <= (session.contextResetTurnSequence ?? 0)
  );
}

/**
 * Whether the pointer is the one a restart retired and kept for its workspace
 * alone. Any commit clears the column, so while it is set it names the pointer.
 */
export function holdsWorkspaceRestore(
  session: RestartColumns & Pick<SessionRow, "checkpointRevision">,
): boolean {
  return (
    session.workspaceRestoreRevision !== null &&
    session.workspaceRestoreRevision === session.checkpointRevision
  );
}

/**
 * What a claim hands its worker of the seal on `session`: only to one that
 * asks, for the revision it restores, on the image that made it.
 */
export async function reusableStamp(
  tx: Database,
  session: Pick<SessionRow, "id" | "workspaceStamp" | "revision">,
  input: {
    restore: CheckpointRef | null;
    image: string | null;
    asked: boolean;
    /** The attempt this claim has just opened; none is before a claim. */
    attemptId?: string;
  },
): Promise<WorkerBinding["workspaceReuse"]> {
  const stamp = session.workspaceStamp;
  if (
    !input.asked ||
    stamp === null ||
    input.restore?.revision !== stamp.revision ||
    input.restore.manifest_sha256 !== stamp.manifestSha256 ||
    input.image !== stamp.image ||
    session.revision !== stamp.sessionRevision
  ) {
    return undefined;
  }
  // A control-host that knows no stamp clears none when it claims.
  const [before] = await tx
    .select({ id: attempts.id })
    .from(attempts)
    .where(
      and(
        eq(attempts.sessionId, session.id),
        input.attemptId === undefined
          ? undefined
          : ne(attempts.id, input.attemptId),
      ),
    )
    .orderBy(desc(attempts.leaseEpoch))
    .limit(1);
  if (before?.id !== stamp.attemptId) return undefined;
  // A worker pins an additional repository before its engine sees it, and an
  // attached one keeps its row after a detach: together, all the volume may
  // hold something of.
  const held = await tx
    .select({ id: sessionRepositoryPins.repositoryId })
    .from(sessionRepositoryPins)
    .where(eq(sessionRepositoryPins.sessionId, session.id))
    .union(
      tx
        .select({ id: sessionRepositoryAttachments.repositoryId })
        .from(sessionRepositoryAttachments)
        .where(eq(sessionRepositoryAttachments.sessionId, session.id)),
    );
  return {
    heldRepositoryIds: held.map(({ id }) => id),
    nonce: stamp.nonce,
    fingerprint: stamp.fingerprint,
    ...(stamp.instructionsCommit === undefined
      ? {}
      : { instructionsCommit: stamp.instructionsCommit }),
  };
}

/** The claim's `workspace_restore`: that checkpoint, or nothing. */
export async function workspaceRestoreOf(
  tx: Database,
  session: RestartColumns & Pick<SessionRow, "id" | "checkpointRevision">,
): Promise<{ workspaceRestore?: CheckpointRef }> {
  if (!holdsWorkspaceRestore(session)) return {};
  const [checkpoint] = await tx
    .select({
      revision: checkpoints.revision,
      manifestRef: checkpoints.manifestRef,
      manifestSha256: checkpoints.manifestSha256,
      manifestVersion: checkpoints.manifestVersion,
    })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, session.workspaceRestoreRevision as number),
      ),
    )
    .limit(1);
  if (!checkpoint) {
    throw new Error(
      `Session ${session.id} keeps checkpoint revision ${session.workspaceRestoreRevision} for its workspace, which has no row`,
    );
  }
  return {
    workspaceRestore: {
      revision: checkpoint.revision,
      manifest_ref: checkpoint.manifestRef,
      manifest_sha256: checkpoint.manifestSha256,
      ...(checkpoint.manifestVersion === null
        ? {}
        : { manifest_version: checkpoint.manifestVersion }),
    },
  };
}

/**
 * A person asked for a new context on a session that takes work. Only the
 * mark is written, under the caller's session lock: the worker bound now may
 * still end its turn and commit a checkpoint, so what is retired is decided
 * at the next claim (`applyContextRestart`), when no worker of the old
 * context is left. A parked turn waits on answers that would carry it on in
 * the new context: its requests settle as cancelled here.
 */
export async function requestContextRestart(
  tx: Database,
  session: Pick<SessionRow, "id">,
  now: Date,
): Promise<void> {
  await cancelParkedRequests(tx, { sessionId: session.id }, now, {
    code: "CONTROL_SUPERSEDED",
    message:
      "the parked request was cancelled by a restart of the session's context",
  });
  await tx
    .update(sessions)
    .set({
      revision: sql`${sessions.revision} + 1`,
      contextRestartRequestedAt: now,
      updatedAt: now,
    } satisfies RestartWrites)
    .where(eq(sessions.id, session.id));
}

/**
 * The claim's part of a restart, under its session lock and before its
 * context verdict: every turn that ended so far is written off, the pointer
 * is retired as a start_fresh retires it, and the mark is cleared, so it is
 * done once. The retired pointer stays the checkpoint whose workspace a
 * worker brings back, at this claim and at each one after it until a
 * checkpoint of the new context commits. Returns the row as it is now.
 */
export async function applyContextRestart(
  tx: Database,
  session: SessionRow,
  now: Date,
): Promise<SessionRow> {
  if (session.contextRestartRequestedAt === null) return session;
  const coverage = await contextCoverage(tx, session);
  const { lastRanTurn } = coverage;
  // A cut-off turn did not run to its end, so coverage leaves it out; it is
  // of the old context all the same, and is not carried on from here.
  const [cut] = await tx
    .select({ sequence: max(turns.sequence) })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        eq(turns.status, "failed"),
        inArray(turns.terminalReason, [...CUT_OFF_TURN_REASONS]),
      ),
    );
  const gaveUp = Math.max(
    lastRanTurn ?? 0,
    cut?.sequence ?? 0,
    session.contextResetTurnSequence ?? 0,
  );
  const retired = await retireContext(
    tx,
    session,
    gaveUp === 0 ? null : gaveUp,
    now,
  );
  const [row] = await tx
    .update(sessions)
    .set({
      ...retired,
      contextRestartRequestedAt: null,
      // A second restart before any checkpoint of the new context finds the
      // pointer where the first left it: the same workspace is brought back.
      ...(await restartedWorkspace(tx, session, coverage)),
      updatedAt: now,
    } satisfies RestartWrites)
    .where(eq(sessions.id, session.id))
    .returning();
  if (!row) throw new Error(`Session ${session.id} vanished under its lock`);
  return row;
}
