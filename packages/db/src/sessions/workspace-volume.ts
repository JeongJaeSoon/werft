import { WORKSPACE_STARTED_OVER_SUBTYPE } from "@werft-ai/contracts";
import { isRestoreRefusedReason } from "@werft-ai/runtime-core";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  attempts,
  checkpoints,
  launchPlans,
  sessions,
  workerLaunches,
} from "../schema.ts";
import {
  type ContextCoverage,
  contextCoverage,
  contextGap,
} from "./context-gap.ts";
import type { AttemptRow, SessionRow } from "./fence.ts";
import { hasRestorePoint } from "./pause-policy.ts";
import {
  RESTORE_FAILURE_LIMIT,
  RESTORE_SUCCEEDED,
} from "./restore-failures.ts";
import { saveBlockOfRow } from "./save-block-row.ts";
import { recordEvent } from "./session-events.ts";

/**
 * Whether the session's own volume is behind its workspace: the last worker
 * that started ran on another one, a warm launch's, which went with its Pod,
 * or the one the session has for its launches with Docker (`withDocker`).
 * What the volume holds is then no workspace to go on from, whatever the claim
 * restores. The mark moves to each attempt a claim opens until one starts, so
 * an attempt it does not name was opened by a control-host that knows no mark
 * and let its worker go on from the volume: that one is the workspace again.
 *
 * Or it holds work a person gave up as they started over (`givenUpBy`), and
 * then only while there is a checkpoint to write over it.
 *
 * With `executionId`, whether the volume that launch runs on is: for one with
 * Docker its own, behind unless the last worker that started ran there too.
 */
export async function volumeIsStale(
  tx: Database,
  session: Pick<
    SessionRow,
    | "id"
    | "contextRestartRequestedAt"
    | "workspaceAwayAttemptId"
    | "workspaceRestoreRevision"
  >,
  executionId?: string,
): Promise<boolean> {
  const mark = session.workspaceAwayAttemptId;
  const docker =
    executionId !== undefined && (await launchedWithDocker(tx, executionId));
  if (mark === null && !docker) return false;
  const last = await lastAttemptId(tx, session.id);
  if (last === null) return false;
  if (docker) {
    return mark !== withDocker(last) && (await ranWithoutDocker(tx, session));
  }
  return (
    mark === last ||
    mark === withDocker(last) ||
    (mark === givenUpBy(last) &&
      session.contextRestartRequestedAt === null &&
      session.workspaceRestoreRevision !== null)
  );
}

async function launchedWithDocker(
  tx: Database,
  executionId: string,
): Promise<boolean> {
  const [launch] = await tx
    .select({ docker: launchPlans.docker })
    .from(workerLaunches)
    .innerJoin(launchPlans, eq(launchPlans.id, workerLaunches.planId))
    .where(eq(workerLaunches.executionId, executionId));
  return launch?.docker === true;
}

/** Whether any attempt of the session ran on a launch without Docker. */
async function ranWithoutDocker(
  tx: Database,
  { id }: Pick<SessionRow, "id">,
): Promise<boolean> {
  const [found] = await tx
    .select({ id: attempts.id })
    .from(attempts)
    .leftJoin(
      workerLaunches,
      eq(workerLaunches.executionId, attempts.executionId),
    )
    .leftJoin(launchPlans, eq(launchPlans.id, workerLaunches.planId))
    .where(
      and(eq(attempts.sessionId, id), sql`${launchPlans.docker} IS NOT TRUE`),
    )
    .limit(1);
  return found !== undefined;
}

const WITH_DOCKER = "docker:";

/** The mark of a workspace on the volume of that attempt's launch with Docker. */
const withDocker = (attemptId: string) => `${WITH_DOCKER}${attemptId}`;

const GIVEN_UP = "unsaved:";

/**
 * The mark of a volume whose unsaved work was given up after that attempt. No
 * attempt has such an id, so a control-host that knows no such mark keeps the
 * volume.
 */
const givenUpBy = (attemptId: string) => `${GIVEN_UP}${attemptId}`;

/** The mark of a `stale` volume, for the attempt a claim opens on it. */
export function staleMarkFor(
  stale: boolean,
  { workspaceAwayAttemptId: mark }: Pick<SessionRow, "workspaceAwayAttemptId">,
  { attemptId }: { attemptId: string },
): string | null {
  if (!stale) return null;
  if (mark?.startsWith(WITH_DOCKER)) return withDocker(attemptId);
  return mark?.startsWith(GIVEN_UP) ? givenUpBy(attemptId) : attemptId;
}

async function lastAttemptId(
  tx: Database,
  sessionId: string,
): Promise<string | null> {
  const [last] = await tx
    .select({ id: attempts.id })
    .from(attempts)
    .where(eq(attempts.sessionId, sessionId))
    .orderBy(desc(attempts.leaseEpoch))
    .limit(1);
  return last?.id ?? null;
}

/**
 * Whether the session's own volume holds work that could not be saved: a save
 * of it is refused now, or its worker went without one and no turn ran since.
 */
function volumeUnsaved(session: SessionRow, coverage: ContextCoverage) {
  return (
    saveBlockOfRow(session) !== null ||
    (coverage.unsavedTurn !== null &&
      coverage.unsavedTurn === coverage.lastRanTurn &&
      contextGap(session, { ...coverage, unsavedTurn: null }))
  );
}

/**
 * What a restart leaves of work that could not be saved, null with none. It
 * stays on the session's own volume, unless `discard`: whoever starts over
 * was told that it goes, and there is a checkpoint to write over it. `lost`
 * too on a volume that goes with its worker.
 */
export async function unsavedAtRestart(
  tx: Database,
  session: SessionRow,
  discard: boolean,
): Promise<"kept" | "lost" | null> {
  if (!volumeUnsaved(session, await contextCoverage(tx, session))) return null;
  const last = await lastAttemptId(tx, session.id);
  if (last === null) return null;
  const mark = session.workspaceAwayAttemptId;
  if (mark === last || mark === givenUpBy(last)) return "lost";
  if (!discard || (await pointerWorkspace(tx, session)) === null) return "kept";
  await tx
    .update(sessions)
    .set({
      // Given up on the volume for Docker, both are behind the checkpoint, and
      // the other one stays so if the work is saved after all.
      workspaceAwayAttemptId:
        mark === withDocker(last) ? last : givenUpBy(last),
    })
    .where(eq(sessions.id, session.id));
  return "lost";
}

/**
 * What a restart takes for the workspace. Its volume is kept as it is, unless
 * it is behind the workspace, or holds unsaved work that was given up
 * (`unsavedAtRestart`) and is not saved since: the next worker writes the last
 * checkpoint over it, once it has that checked. One behind the workspace
 * starts over where that checkpoint has no objects any more.
 */
export async function restartedWorkspace(
  tx: Database,
  session: SessionRow,
  coverage: ContextCoverage,
): Promise<
  Pick<SessionRow, "workspaceAwayAttemptId" | "workspaceRestoreRevision">
> {
  const last = await lastAttemptId(tx, session.id);
  const mark = session.workspaceAwayAttemptId;
  const saved = await pointerWorkspace(tx, session);
  const stale =
    last !== null &&
    (mark === last ||
      mark === withDocker(last) ||
      (mark === givenUpBy(last) &&
        saved !== null &&
        volumeUnsaved(session, coverage)));
  return stale
    ? { workspaceAwayAttemptId: mark, workspaceRestoreRevision: saved }
    : {
        workspaceAwayAttemptId: null,
        workspaceRestoreRevision: session.checkpointRevision,
      };
}

/**
 * The pointer, when its checkpoint still has its objects: what a stale volume
 * is written over with once the conversation is given up. Null otherwise.
 */
export async function pointerWorkspace(
  tx: Database,
  session: Pick<SessionRow, "id" | "checkpointRevision">,
): Promise<number | null> {
  if (session.checkpointRevision === null) return null;
  const [kept] = await tx
    .select({ revision: checkpoints.revision })
    .from(checkpoints)
    .where(
      and(
        eq(checkpoints.sessionId, session.id),
        eq(checkpoints.revision, session.checkpointRevision),
        isNull(checkpoints.collectedAt),
      ),
    )
    .limit(1);
  return kept?.revision ?? null;
}

/**
 * Whether the pointer's workspace is known to be past bringing back: it was
 * being brought back alone, and each of the workers that stopped the session
 * ended saying the checkpoint is damaged. A count of failures says no such
 * thing. A worker that went away, a setting that refuses it and a store that
 * is down fail the same way over a sound checkpoint, so anything but this
 * leaves the checkpoint to be tried again.
 */
export async function workspaceDamaged(
  tx: Database,
  session: Pick<
    SessionRow,
    "id" | "restoreFailureCount" | "workspaceRestoreRevision"
  >,
): Promise<boolean> {
  if (
    session.workspaceRestoreRevision === null ||
    session.restoreFailureCount < RESTORE_FAILURE_LIMIT
  ) {
    return false;
  }
  const last = await tx
    .select({ endReason: attempts.endReason })
    .from(attempts)
    .where(eq(attempts.sessionId, session.id))
    .orderBy(desc(attempts.leaseEpoch))
    .limit(RESTORE_FAILURE_LIMIT);
  return (
    last.length === RESTORE_FAILURE_LIMIT &&
    last.every(({ endReason }) =>
      isRestoreRefusedReason("CHECKPOINT_DAMAGED", endReason ?? ""),
    )
  );
}

const namesWorkspace = (session: SessionRow) =>
  hasRestorePoint(session) || session.workspaceRestoreRevision !== null;

/**
 * What a claim says of the volume its launch runs on. With nothing named to
 * write over a stale one, a checkpoint that is still there was left out as
 * damaged.
 */
export async function volumeOf(
  tx: Database,
  session: SessionRow,
  executionId: string,
): Promise<{ workspaceStale?: true; workspaceDamaged?: true }> {
  if (!(await volumeIsStale(tx, session, executionId))) return {};
  return {
    workspaceStale: true,
    ...(!namesWorkspace(session) &&
    (await pointerWorkspace(tx, session)) !== null
      ? { workspaceDamaged: true }
      : {}),
  };
}

/**
 * The attempt's worker has started up, under the session lock its fence
 * holds: the startups that failed before it no longer count, and the
 * workspace is on the volume it runs on. One that took the place of a stale
 * volume with no checkpoint to bring back started over, which is said once.
 */
export async function startSucceeded(
  tx: Database,
  { session, attempt }: { session: SessionRow; attempt: AttemptRow },
  now: Date,
): Promise<void> {
  const [launch] = await tx
    .select({ docker: launchPlans.docker, warm: workerLaunches.warm })
    .from(workerLaunches)
    .leftJoin(launchPlans, eq(launchPlans.id, workerLaunches.planId))
    .where(eq(workerLaunches.executionId, attempt.executionId));
  const startedOver =
    !namesWorkspace(session) &&
    (await volumeIsStale(tx, session, attempt.executionId));
  await tx
    .update(sessions)
    .set({
      ...RESTORE_SUCCEEDED,
      workspaceAwayAttemptId:
        launch?.docker === true
          ? withDocker(attempt.id)
          : launch?.warm === true
            ? attempt.id
            : null,
    })
    .where(eq(sessions.id, session.id));
  if (!startedOver) return;
  const kept = await pointerWorkspace(tx, session);
  await recordEvent(tx, {
    sessionId: session.id,
    type: "system",
    payload: {
      type: "system",
      subtype: WORKSPACE_STARTED_OVER_SUBTYPE,
      attempt_id: attempt.id,
      ...(kept === null ? {} : { checkpoint_damaged: true }),
    },
    turnRowId: null,
    now,
  });
}
