import { DEFAULT_WORKSPACE_GC_MIN_AGE_SEC } from "@werft-ai/contracts/execution";
import {
  InstallationConfigUnavailableError,
  readSetting,
} from "../limits/index.ts";
import {
  DEFAULT_DETACHED_WORKSPACE_TTL_MS,
  DEFAULT_PAUSED_WORKSPACE_TTL_MS,
  DEFAULT_STOPPED_WORKSPACE_TTL_MS,
  DETACHED_RECLAIM_BATCH,
  type ReclaimOptions,
  type SchedulerLogger,
  type SchedulerRunSummary,
} from "./options.ts";
import type {
  ManagedWorkspace,
  RemovalDeadline,
  WorkspaceRemovalResult,
} from "./ports/execution-backend.ts";
import {
  type PendingWorkspaceReclaim,
  type SchedulerStore,
  WORKSPACE_RECLAIM_ATTEMPT_MS,
  type WorkspaceReclaimClaim,
  type WorkspaceTtls,
} from "./ports/scheduler-store.ts";

type WorkspaceReclaimOptions = Omit<ReclaimOptions, "store"> & {
  store: Pick<
    SchedulerStore,
    | "claimWorkspaceReclaim"
    | "filterRetainedSessions"
    | "finishWorkspaceReclaim"
    | "listPendingWorkspaceReclaims"
    | "retryWorkspaceReclaim"
  >;
};

/** How many detached sessions a pass takes: a constant, unless the caller names it. */
const DETACHED: WorkspaceTtls = { detachedBatch: DETACHED_RECLAIM_BATCH };

/**
 * This reclaim's TTLs. While the settings refuse them there are none: no
 * new claim is made on a stopped, paused or detached session's workspace,
 * only the workspaces nothing will come back to go, and the pass fails.
 */
async function workspaceTtlsOf(
  options: Pick<ReclaimOptions, "logger" | "workspaceTtls">,
  summary: SchedulerRunSummary,
): Promise<WorkspaceTtls> {
  if (options.workspaceTtls === undefined) {
    return {
      stoppedTtlMs: DEFAULT_STOPPED_WORKSPACE_TTL_MS,
      pausedTtlMs: DEFAULT_PAUSED_WORKSPACE_TTL_MS,
      detachedTtlMs: DEFAULT_DETACHED_WORKSPACE_TTL_MS,
      ...DETACHED,
    };
  }
  try {
    return { ...DETACHED, ...(await readSetting(options.workspaceTtls)) };
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    summary.settingsUnread = true;
    options.logger.warn(
      "Workspace TTLs cannot be read; keeping every stopped, paused and detached session's workspace",
      { setting: error.key },
    );
    return {};
  }
}

/**
 * Whether a listed workspace is old enough for this reclaim to judge; null
 * while the age once set cannot be read, and then no listed workspace is
 * reclaimed and the pass fails.
 */
async function oldEnoughOf(
  options: Pick<
    ReclaimOptions,
    "logger" | "workspaceGcMinAgeSec" | "workspaceGcSetAgeSec"
  >,
): Promise<((workspace: ManagedWorkspace) => boolean) | null> {
  const minAgeSec =
    options.workspaceGcMinAgeSec ?? DEFAULT_WORKSPACE_GC_MIN_AGE_SEC;
  let setAgeSec: number;
  try {
    setAgeSec = (await readSetting(options.workspaceGcSetAgeSec ?? null)) ?? 0;
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    options.logger.warn(
      "Workspace GC age cannot be read; reclaiming no listed workspace",
      { setting: error.key },
    );
    return null;
  }
  const now = Date.now();
  return ({ ageFixed, createdAt }) => {
    const ageSec = ageFixed ? minAgeSec : Math.max(minAgeSec, setAgeSec);
    return createdAt.getTime() <= now - ageSec * 1_000;
  };
}

/**
 * Reclaim the workspace volumes of sessions nothing will come back to, and
 * of sessions stopped, paused or left without a worker for longer than their
 * TTL. Runs as the last step of a pass, and on its own from
 * `reclaimWorkspaces`.
 */
export async function collectWorkspaces(
  options: WorkspaceReclaimOptions,
  summary: SchedulerRunSummary,
  lock: AbortSignal,
): Promise<void> {
  const { backend, logger, store } = options;
  const { listWorkspaces, removeWorkspace } = backend;
  // A backend whose workspaces it does not own leaves both out; there is
  // then nothing here to reclaim.
  if (!listWorkspaces || !removeWorkspace) return;
  const removal: WorkspaceRemoval = {
    logger,
    remove: (id, sessionId, deadline) =>
      removeWorkspace.call(backend, id, { sessionId }, deadline),
    store,
    summary,
  };
  let pending: PendingWorkspaceReclaim[];
  try {
    // A claim an earlier pass could not settle keeps its session from
    // resuming, and its volume may already be gone from any listing.
    pending = await store.listPendingWorkspaceReclaims();
  } catch (error) {
    summary.workspaceScanFailed = true;
    logger.error("Listing pending workspace reclaims failed; none reclaimed", {
      error,
    });
    return;
  }
  for (const { claimId, sessionId, workspaceId } of pending) {
    lock.throwIfAborted();
    const deadline = attemptDeadline();
    let claim: WorkspaceReclaimClaim;
    try {
      claim = await store.retryWorkspaceReclaim({ claimId, sessionId });
    } catch (error) {
      summary.workspacesFailed.push(workspaceId);
      logger.error("Claiming workspace for another attempt failed", {
        error,
        session_id: sessionId,
        workspace_id: workspaceId,
      });
      continue;
    }
    if (claim.kind !== "claimed") continue;
    await removeClaimed(
      removal,
      { claimId: claim.claimId, sessionId, workspaceId },
      deadline,
      // The request before may still be with the provider, or have taken part
      // of the tree: a workspace once being removed is never given back.
      "unsettled",
    );
  }
  // After the pending claims: those were decided under the TTLs of their
  // own pass, and one left unsettled keeps its session from resuming.
  const oldEnough = await oldEnoughOf(options);
  if (oldEnough === null) {
    summary.settingsUnread = true;
    return;
  }
  const ttls = await workspaceTtlsOf(options, summary);
  // Workspaces first, then the rows. A session created between the two
  // calls is in the retained set, so its brand-new workspace is kept;
  // asking the database first would make that same workspace look
  // unowned by the time it was listed. A workspace younger than the age
  // gate may be a launch's whose worker is not made yet: not judged.
  // Either call failing removes nothing, so nothing is inconsistent; the
  // next pass reclaims whatever this one could not even look at. It is
  // still a failure, and a pass that keeps failing here keeps leaking disk.
  let workspaces: ManagedWorkspace[];
  try {
    const listed = await listWorkspaces.call(backend);
    summary.workspacesScanned = listed.length;
    workspaces = listed.filter(oldEnough);
  } catch (error) {
    summary.workspaceScanFailed = true;
    logger.error("Listing workspaces for reclaim failed; none reclaimed", {
      error,
    });
    return;
  }
  if (workspaces.length === 0) return;
  const labelled = workspaces.flatMap(({ sessionId }) =>
    sessionId === null ? [] : [sessionId],
  );
  let retained: Set<string>;
  try {
    retained =
      labelled.length === 0
        ? new Set<string>()
        : new Set(await store.filterRetainedSessions(labelled, ttls));
  } catch (error) {
    summary.workspaceScanFailed = true;
    logger.error("Listing workspaces for reclaim failed; none reclaimed", {
      error,
      session_count: labelled.length,
    });
    return;
  }
  for (const workspace of workspaces) {
    const { id, sessionId } = workspace;
    if (sessionId === null) {
      // Fail-safe, as with an unparseable container: a workspace whose
      // owner cannot be read is left in place and reported, never guessed
      // at from its name.
      logger.warn("Workspace carries no session; left in place", {
        created_at: workspace.createdAt.toISOString(),
        workspace_id: id,
      });
      continue;
    }
    if (retained.has(sessionId)) continue;
    lock.throwIfAborted();
    // The listing's verdict was read without a lock; this one is taken
    // under the session's, which is what a resume waits on.
    const deadline = attemptDeadline();
    let claim: WorkspaceReclaimClaim;
    try {
      claim = await store.claimWorkspaceReclaim({
        sessionId,
        workspaceId: id,
        ...ttls,
      });
    } catch (error) {
      summary.workspacesFailed.push(id);
      logger.error("Claiming workspace for reclaim failed", {
        error,
        session_id: sessionId,
        workspace_id: id,
      });
      continue;
    }
    if (claim.kind === "retained") continue;
    if (claim.kind === "claimed") {
      await removeClaimed(
        removal,
        { sessionId, claimId: claim.claimId, workspaceId: id },
        deadline,
        "released",
      );
      continue;
    }
    await removeUnclaimed(removal, sessionId, id, deadline);
  }
}

/**
 * One attempt's time, counted from before its leave is asked for. By the wall
 * clock, which goes on while the machine is suspended, and read when asked: a
 * process that wakes late finds it passed before any timer could say so.
 */
function attemptDeadline(): RemovalDeadline {
  const end = Date.now() + WORKSPACE_RECLAIM_ATTEMPT_MS;
  return {
    throwIfAborted() {
      if (Date.now() >= end) {
        throw new Error("The workspace removal ran past its time");
      }
    },
  };
}

/** A removal nothing can race: the session is closed or has no row. */
async function removeUnclaimed(
  removal: WorkspaceRemoval,
  sessionId: string,
  id: string,
  deadline: RemovalDeadline,
): Promise<void> {
  let outcome: WorkspaceRemovalResult["outcome"];
  try {
    outcome = (await removal.remove(id, sessionId, deadline)).outcome;
  } catch (error) {
    removal.summary.workspacesFailed.push(id);
    removal.logger.error("Reclaiming workspace failed", {
      error,
      session_id: sessionId,
      workspace_id: id,
    });
    return;
  }
  recordRemoval(removal, sessionId, id, outcome);
}

type WorkspaceRemoval = {
  logger: SchedulerLogger;
  remove: (
    id: string,
    sessionId: string,
    deadline: RemovalDeadline,
  ) => Promise<WorkspaceRemovalResult>;
  store: Pick<SchedulerStore, "finishWorkspaceReclaim">;
  summary: SchedulerRunSummary;
};

/**
 * Removes a claimed workspace and settles the claim. A removal that threw
 * keeps the claim, and with it the session's resume on hold: whether the
 * volume is still there is unknown, and the next pass finds out.
 */
async function removeClaimed(
  removal: WorkspaceRemoval,
  claim: PendingWorkspaceReclaim,
  deadline: RemovalDeadline,
  inUse: "released" | "unsettled",
): Promise<void> {
  const { logger, store, summary } = removal;
  const { claimId, sessionId, workspaceId } = claim;
  let outcome: WorkspaceRemovalResult["outcome"];
  try {
    outcome = (await removal.remove(workspaceId, sessionId, deadline)).outcome;
  } catch (error) {
    summary.workspacesFailed.push(workspaceId);
    logger.error("Reclaiming claimed workspace failed; claim kept for retry", {
      error,
      session_id: sessionId,
      workspace_id: workspaceId,
    });
    // Unsaid, the attempt only holds the next one off for its time.
    await store
      .finishWorkspaceReclaim({ outcome: "unsettled", claimId, sessionId })
      .catch((unsaid: unknown) =>
        logger.warn("Ending the workspace reclaim attempt failed", {
          error: unsaid,
          session_id: sessionId,
          workspace_id: workspaceId,
        }),
      );
    return;
  }
  try {
    await store.finishWorkspaceReclaim({
      outcome:
        outcome === "in_use"
          ? inUse
          : outcome === "not_ours"
            ? "released"
            : "removed",
      claimId,
      sessionId,
    });
  } catch (error) {
    summary.workspacesFailed.push(workspaceId);
    logger.error("Settling workspace reclaim failed; claim kept for retry", {
      error,
      outcome,
      session_id: sessionId,
      workspace_id: workspaceId,
    });
    return;
  }
  recordRemoval(removal, sessionId, workspaceId, outcome);
}

function recordRemoval(
  { logger, summary }: WorkspaceRemoval,
  sessionId: string,
  id: string,
  outcome: WorkspaceRemovalResult["outcome"],
): void {
  if (outcome === "removed" || outcome === "absent") {
    summary.workspacesReclaimed.push(id);
    logger.info("Workspace reclaimed", {
      outcome,
      session_id: sessionId,
      workspace_id: id,
    });
    return;
  }
  summary.workspacesUnresolved.push(id);
  logger.warn("Workspace was not reclaimed", {
    outcome,
    session_id: sessionId,
    workspace_id: id,
  });
}
