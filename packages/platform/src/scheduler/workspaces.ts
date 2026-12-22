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
import { messageOf } from "./pass-context.ts";
import type {
  ManagedWorkspace,
  WorkspaceRemovalResult,
} from "./ports/execution-backend.ts";
import type {
  PendingWorkspaceReclaim,
  SchedulerStore,
  WorkspaceReclaimClaim,
  WorkspaceTtls,
} from "./ports/scheduler-store.ts";

type WorkspaceReclaimOptions = Omit<ReclaimOptions, "store"> & {
  store: Pick<
    SchedulerStore,
    | "claimWorkspaceReclaim"
    | "filterRetainedSessions"
    | "finishWorkspaceReclaim"
    | "listPendingWorkspaceReclaims"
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
 * This reclaim's minimum workspace age in ms; null while the settings refuse
 * it, and then no listed workspace is reclaimed and the pass fails.
 */
async function workspaceMinAgeMsOf(
  options: Pick<ReclaimOptions, "logger" | "workspaceGcMinAgeSec">,
): Promise<number | null> {
  if (options.workspaceGcMinAgeSec === undefined) {
    return DEFAULT_WORKSPACE_GC_MIN_AGE_SEC * 1_000;
  }
  try {
    return (await readSetting(options.workspaceGcMinAgeSec)) * 1_000;
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    options.logger.warn(
      "Workspace GC age cannot be read; reclaiming no listed workspace",
      { setting: error.key },
    );
    return null;
  }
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
    remove: (id, sessionId) => removeWorkspace.call(backend, id, { sessionId }),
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
      error: messageOf(error),
    });
    return;
  }
  for (const claim of pending) {
    lock.throwIfAborted();
    await removeClaimed(removal, claim);
  }
  // After the pending claims: those were decided under the TTLs of their
  // own pass, and one left unsettled keeps its session from resuming.
  const minAgeMs = await workspaceMinAgeMsOf(options);
  if (minAgeMs === null) {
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
    const oldest = Date.now() - minAgeMs;
    const listed = await listWorkspaces.call(backend);
    summary.workspacesScanned = listed.length;
    workspaces = listed.filter(
      (workspace) => workspace.createdAt.getTime() <= oldest,
    );
  } catch (error) {
    summary.workspaceScanFailed = true;
    logger.error("Listing workspaces for reclaim failed; none reclaimed", {
      error: messageOf(error),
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
      ...storeFailureOf(error),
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
        error: messageOf(error),
        session_id: sessionId,
        workspace_id: id,
      });
      continue;
    }
    if (claim.kind === "retained") continue;
    if (claim.kind === "claimed") {
      await removeClaimed(removal, {
        sessionId,
        claimId: claim.claimId,
        workspaceId: id,
      });
      continue;
    }
    await removeUnclaimed(removal, sessionId, id);
  }
}

/**
 * A store failure as a log can carry it. A query wrapper's own message is
 * the statement with every value bound to it, here each listed session id;
 * the driver error it wraps says what went wrong, and its code which kind.
 */
function storeFailureOf(error: unknown): {
  error: string;
  error_code?: string;
} {
  const cause =
    error instanceof Error && error.cause instanceof Error
      ? error.cause
      : error;
  const code =
    cause instanceof Error && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : undefined;
  return {
    error: messageOf(cause),
    ...(code === undefined ? {} : { error_code: code }),
  };
}

/** A removal nothing can race: the session is closed or has no row. */
async function removeUnclaimed(
  removal: WorkspaceRemoval,
  sessionId: string,
  id: string,
): Promise<void> {
  let outcome: WorkspaceRemovalResult["outcome"];
  try {
    outcome = (await removal.remove(id, sessionId)).outcome;
  } catch (error) {
    removal.summary.workspacesFailed.push(id);
    removal.logger.error("Reclaiming workspace failed", {
      error: messageOf(error),
      session_id: sessionId,
      workspace_id: id,
    });
    return;
  }
  recordRemoval(removal, sessionId, id, outcome);
}

type WorkspaceRemoval = {
  logger: SchedulerLogger;
  remove: (id: string, sessionId: string) => Promise<WorkspaceRemovalResult>;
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
): Promise<void> {
  const { logger, store, summary } = removal;
  const { claimId, sessionId, workspaceId } = claim;
  let outcome: WorkspaceRemovalResult["outcome"];
  try {
    outcome = (await removal.remove(workspaceId, sessionId)).outcome;
  } catch (error) {
    summary.workspacesFailed.push(workspaceId);
    logger.error("Reclaiming claimed workspace failed; claim kept for retry", {
      error: messageOf(error),
      session_id: sessionId,
      workspace_id: workspaceId,
    });
    return;
  }
  try {
    await store.finishWorkspaceReclaim({
      outcome:
        outcome === "removed" || outcome === "absent" ? "removed" : "released",
      claimId,
      sessionId,
    });
  } catch (error) {
    summary.workspacesFailed.push(workspaceId);
    logger.error("Settling workspace reclaim failed; claim kept for retry", {
      error: messageOf(error),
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
