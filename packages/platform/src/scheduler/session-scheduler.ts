import {
  InstallationConfigUnavailableError,
  readSetting,
  type Setting,
} from "../limits/index.ts";
import {
  environmentRefOf,
  startEnvironment,
  tendEnvironment,
} from "./environment-pass.ts";
import { fillSlots } from "./launch.ts";
import { launchForPerson } from "./launch-order.ts";
import { type Planning, planLine } from "./launch-plans.ts";
import {
  DEFAULT_DRAIN_DEADLINE_MS,
  DEFAULT_LAUNCH_FAILURE_LIMIT,
  DEFAULT_REPLACEMENT_LIMIT,
  DEFAULT_STOP_DEADLINE_MS,
  type ReclaimOptions,
  type SchedulerOptions,
  type SchedulerRunSummary,
  TERMINATE_DEADLINE_MS,
} from "./options.ts";
import { reconcileNetworks, terminateOrphans } from "./orphans.ts";
import {
  type PassContext,
  PassStarts,
  refOf,
  storedSpecOf,
} from "./pass-context.ts";
import type {
  ExecutionResources,
  LaunchIntent,
  WarmLaunchIntent,
} from "./ports/execution-backend.ts";
import {
  launchRuntimeOf,
  parseExecutionResources,
} from "./ports/execution-backend.ts";
import type {
  SchedulerPassRecord,
  StoredLaunchIntent,
} from "./ports/scheduler-store.ts";
import {
  bootGeneration,
  type StoredWarmLaunch,
  WARM_BOOT_GENERATION,
  warmSeats,
} from "./ports/warm-launch-store.ts";
import { reconcileRows } from "./reconcile.ts";
import { collectWorkspaces } from "./workspaces.ts";

export * from "./options.ts";

/** The pass time held to; one past it says so in a line of its own. */
export const PASS_RAN_LONG_MS = 10_000;

/**
 * Whether the pass left work undone for a reason someone has to look at.
 * The exit code, the pass totals and the summary line all read this, so the
 * loop, the metrics and the log agree on which passes failed.
 */
export function passFailed(summary: SchedulerRunSummary): boolean {
  return (
    summary.failedLaunches.length > 0 ||
    summary.imageUnresolved ||
    summary.imagesRefused.length > 0 ||
    summary.killFailed.length > 0 ||
    // A network that could be neither removed nor repaired is a leaked
    // address pool or a worker without egress; both need someone to look.
    summary.networkScanFailed ||
    summary.networksFailed.length > 0 ||
    summary.orphansUnresolved.length > 0 ||
    summary.planFailed ||
    summary.reclaimFailed.length > 0 ||
    summary.reconcileFailed.length > 0 ||
    summary.settingsUnread ||
    // A GC fault, not a GC judgement: `workspacesUnresolved` is deliberate
    // and stays out of this, but a scan or a removal that threw means disk
    // is being left behind for a reason nobody has looked at.
    summary.workspaceScanFailed ||
    summary.workspacesFailed.length > 0
  );
}

/**
 * One scheduling pass. Each step is its own set of transactions so a crash
 * between them leaves only intents the next pass can pick up again.
 */
export async function runScheduler(
  options: SchedulerOptions,
): Promise<SchedulerRunSummary> {
  if (!Number.isInteger(options.slotLimit) || options.slotLimit < 0) {
    throw new Error("slotLimit must be a non-negative integer");
  }
  const replacementLimit =
    options.replacementLimit ?? DEFAULT_REPLACEMENT_LIMIT;
  if (!Number.isInteger(replacementLimit) || replacementLimit < 1) {
    throw new Error("replacementLimit must be a positive integer");
  }
  // Checked once here rather than at each create: these limits are stored
  // with every launch reserved from now on.
  parseExecutionResources(options.resources);
  const launchFailureLimit =
    options.launchFailureLimit ?? DEFAULT_LAUNCH_FAILURE_LIMIT;
  if (!Number.isInteger(launchFailureLimit) || launchFailureLimit < 1) {
    throw new Error("launchFailureLimit must be a positive integer");
  }
  for (const [name, value] of [
    ["launchRetryBaseMs", options.launchRetryBaseMs],
    ["launchRetryCapMs", options.launchRetryCapMs],
    ["passIntervalMs", options.passIntervalMs],
    ["stopDeadlineMs", options.stopDeadlineMs],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      throw new Error(`${name} must be a non-negative number`);
    }
  }
  // Before the lock: a plan is written under its session's row lock, not the
  // pass's, and a pass that finds the lock held still plans for the next.
  const planning = await planLine(options);
  const summary = await underPassLock(
    options,
    () => options.slotLimit,
    (lock) =>
      pass(
        options,
        options.stop === undefined
          ? lock
          : AbortSignal.any([lock, options.stop]),
        planning,
      ),
  );
  return summary.skipped ? { ...summary, ...planning } : summary;
}

/**
 * Step 4 on its own, under the same lock: reclaim the workspaces of sessions
 * nothing will come back to, and touch nothing else. It is for the caller
 * that has just been refused admission — a daemon whose quota preflight
 * failed, which on a full disk is the same daemon that needs the space back.
 * A whole pass with no free slots would not do: it still re-ensures missing
 * resources and replaces stale ones, which is the launching that the refusal
 * forbids.
 */
export async function reclaimWorkspaces(
  options: ReclaimOptions,
): Promise<SchedulerRunSummary> {
  return underPassLock(
    options,
    () => 0,
    async (lock) => {
      const summary = emptySummary(0);
      await collectWorkspaces(options, summary, lock);
      options.logger.info("Workspace reclaim completed", {
        workspace_failed_count: summary.workspacesFailed.length,
        workspace_reclaimed_count: summary.workspacesReclaimed.length,
        workspace_scan_failed: summary.workspaceScanFailed,
        workspace_unresolved_count: summary.workspacesUnresolved.length,
      });
      return summary;
    },
  );
}

/**
 * The network half of step 2 on its own, under the same lock: for the caller
 * whose egress proxy preflight refused the pass. Two running proxies are
 * exactly when the live worker networks have to lose them, and a pass that
 * never starts would leave them attached.
 */
export async function reclaimNetworks(
  options: ReclaimOptions,
): Promise<SchedulerRunSummary> {
  return underPassLock(
    options,
    () => 0,
    async (lock) => {
      const summary = emptySummary(0);
      lock.throwIfAborted();
      await reconcileNetworks(options, summary);
      options.logger.info("Worker network reconcile completed", {
        network_failed_count: summary.networksFailed.length,
        network_reclaimed_count: summary.networksReclaimed.length,
        network_repaired_count: summary.networksRepaired.length,
        network_scan_failed: summary.networkScanFailed,
      });
      return summary;
    },
  );
}

/** Runs `work` holding the pass lock, or skips when another pass holds it. */
async function underPassLock(
  options: Pick<ReclaimOptions, "logger" | "store">,
  // Read once the lock is refused, as each entry point did inline.
  skippedSlotLimit: () => number,
  work: (lock: AbortSignal) => Promise<SchedulerRunSummary>,
): Promise<SchedulerRunSummary> {
  const lock = await options.store.acquirePassLock();
  if (lock === null) {
    options.logger.warn("Another scheduling pass holds the lock; skipping");
    return { ...emptySummary(skippedSlotLimit()), skipped: true };
  }
  let summary: SchedulerRunSummary;
  try {
    summary = await work(lock.signal);
  } finally {
    await lock.release();
  }
  // Lost after the last change it guarded, or while one was in flight:
  // either way this work ran for a while without the lock, and saying so is
  // the process's failure, whatever its summary says.
  lock.signal.throwIfAborted();
  return summary;
}

function emptySummary(slotLimit: number): SchedulerRunSummary {
  return {
    activeAfter: 0,
    activeBefore: 0,
    draining: [],
    drainsOverdue: [],
    replacementsWaiting: [],
    failedLaunches: [],
    imageUnresolved: false,
    imagesRefused: [],
    heldIncompatible: [],
    heldRetired: [],
    waitingForEngine: [],
    launched: [],
    warmGiven: [],
    warmStarted: [],
    warmFailed: [],
    warmRetired: [],
    moreToLaunch: false,
    launchesBackingOff: [],
    launchesQuarantined: [],
    waitingForCapacity: [],
    slotsReturnedForRoom: [],
    idleWorkersStopped: [],
    parksHastened: [],
    seatHandoversAsked: [],
    seatHandoversWithdrawn: [],
    yieldsRequested: [],
    yieldsWithdrawn: [],
    waitingForRoom: [],
    launchesRetracted: [],
    launchesEngineDropped: [],
    launchesLimitsChanged: [],
    launchesAwaitingTakeover: [],
    launchPlansHeld: [],
    launchPlansWritten: [],
    orphansTerminated: [],
    orphansUnresolved: [],
    orphansStopping: [],
    reclaimFailed: [],
    reconcileFailed: [],
    killFailed: [],
    killed: [],
    killsStopping: [],
    networkScanFailed: false,
    networksFailed: [],
    networksReclaimed: [],
    networksRepaired: [],
    planFailed: false,
    reensured: [],
    replaced: [],
    replacementsExhausted: [],
    settingsUnread: false,
    skipped: false,
    slotLimit,
    terminatedObserved: [],
    terminationsOverdue: 0,
    workspaceScanFailed: false,
    workspacesScanned: 0,
    workspacesFailed: [],
    workspacesReclaimed: [],
    workspacesUnresolved: [],
  };
}

/**
 * A value this pass starts workers with (the worker limits, the idle time).
 * A read the settings refuse (a value that could not be carried in, or
 * settings unread for too long) is no value at all, not a default.
 */
async function workerSettingOf<T>(
  setting: Setting<T> | undefined,
  absent: T | null,
): Promise<{ value: T | null; unread: boolean; key: string | null }> {
  if (setting === undefined) return { value: absent, unread: false, key: null };
  try {
    return { value: await readSetting(setting), unread: false, key: null };
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    return { value: null, unread: true, key: error.key };
  }
}

async function pass(
  options: SchedulerOptions,
  lock: AbortSignal,
  planning: Planning,
): Promise<SchedulerRunSummary> {
  const now = options.now ?? (() => new Date());
  const startedAt = now().getTime();
  let lapFrom = startedAt;
  const lap = (): number => {
    const at = now().getTime();
    const ms = Math.max(0, at - lapFrom);
    lapFrom = at;
    return ms;
  };
  const phaseMs: SchedulerPassRecord["phaseMs"] = {
    reconcile: 0,
    make_room: 0,
    fill: 0,
    workspaces: 0,
  };
  const { backend, environments, logger, store } = options;
  const limits = await workerSettingOf(
    options.workerLimits,
    options.resources.workerLimits ?? null,
  );
  const idle = await workerSettingOf(options.workerIdleSec, null);
  const warm = await workerSettingOf(
    backend.ensureWarm === undefined ? undefined : options.warmSeats,
    0,
  );
  // A launch with limits of its own starts with them; one reserved before
  // they were pinned starts with this pass's.
  const resourcesOf = (
    stored: Pick<StoredLaunchIntent, "resources">,
  ): ExecutionResources => {
    const resources = stored.resources ?? options.resources;
    if (resources.workerLimits !== undefined || limits.value === null) {
      return resources;
    }
    return { ...resources, workerLimits: limits.value };
  };
  // `attempt` is the one `openAttempt` opened for this ensure: the credential
  // is issued only while no later attempt has been opened, so a pass that
  // lost its lock cannot rotate out the one a newer attempt just launched.
  const workerOf = (
    stored: Omit<StoredLaunchIntent, "sessionId">,
    attempt: number,
  ): Omit<LaunchIntent, "sessionId"> => ({
    bootstrapCredentialState: () =>
      store.bootstrapCredentialState(refOf(stored)),
    executionId: stored.executionId,
    forPerson: launchForPerson(stored.queueOwner),
    generation: bootGeneration(stored),
    // A launch reserved before the spec was stored runs on the host's
    // current settings, as every launch used to.
    image: stored.image ?? options.image,
    ...(idle.value === null ? {} : { idleTimeoutSeconds: idle.value }),
    // Only the create path calls this, so the credential a running worker
    // holds is never rotated out from under it.
    issueBootstrapNonce: () =>
      store.issueBootstrapNonce(refOf(stored), attempt),
    launchSpec: storedSpecOf(stored),
    operationId: stored.operationId,
    resources: resourcesOf(stored),
    runtime: launchRuntimeOf(stored),
  });
  const intentOf = (
    stored: StoredLaunchIntent,
    attempt: number,
  ): LaunchIntent => ({
    ...workerOf(stored, attempt),
    sessionId: stored.sessionId,
    ...(stored.warm ? { warm: true } : {}),
  });
  // Its reservation is its one attempt: one that fails is not built again.
  const warmIntentOf = (stored: StoredWarmLaunch): WarmLaunchIntent => ({
    ...workerOf({ ...stored, generation: WARM_BOOT_GENERATION }, 0),
    sessionId: null,
    warm: true,
  });
  const summary = { ...emptySummary(options.slotLimit), ...planning };
  const ctx: PassContext = {
    backend,
    drainDeadlineMs: options.drainDeadlineMs ?? DEFAULT_DRAIN_DEADLINE_MS,
    intentOf,
    launchFailureLimit:
      options.launchFailureLimit ?? DEFAULT_LAUNCH_FAILURE_LIMIT,
    lock,
    logger,
    now,
    options,
    replacementLimit: options.replacementLimit ?? DEFAULT_REPLACEMENT_LIMIT,
    starts: new PassStarts(),
    stopDeadlineMs: options.stopDeadlineMs ?? DEFAULT_STOP_DEADLINE_MS,
    store,
    summary,
    warmIntentOf,
    warmSeats: warm.value === null ? null : warmSeats(warm.value),
    workerLimits: limits.value,
    workerLimitsUnread: limits.unread,
    workerIdleSec: idle.value,
    workerIdleUnread: idle.unread,
  };

  try {
    // 1. Reconcile rows against the provider: a missing resource is
    // re-ensured from the stored intent, an exited one is recorded and
    // reclaimed, and one with a kill intent is torn down. A rebuild's start
    // may still be out through steps 2 and 3.
    await reconcileRows(ctx);
    // Every kill intent had its chance this pass; what is still unconfirmed
    // past the deadline is reported to its caller as unknown, not as pending.
    summary.terminationsOverdue = await store.markOverdueTerminations({
      now: now(),
      deadlineMs: TERMINATE_DEADLINE_MS,
    });

    // 2. Resources nobody owns: provider resources without a matching row
    // are logged and terminated, then isolation resources whose execution is
    // gone are removed and the ones that lost their attachments repaired.
    // Before admission, so a launch never waits on an address pool held by a
    // leak.
    const build = (await environments?.store.standing()) ?? null;
    await terminateOrphans(
      ctx,
      build === null ? [] : [environmentRefOf(build)],
    );
    await reconcileNetworks(options, summary);
    // A preparation in a session's way goes before the line is filled. One
    // that cannot be seen to holds up no session.
    let preparing = build !== null;
    if (environments !== undefined && build !== null) {
      try {
        preparing = await tendEnvironment(ctx, environments, build);
      } catch (error) {
        lock.throwIfAborted();
        logger.error("Repository preparation not seen to", { error });
      }
    }
    phaseMs.reconcile = lap();

    if (warm.unread) {
      summary.settingsUnread = true;
      logger.warn("No worker started ahead: the warm seats cannot be read", {
        setting: warm.key,
      });
    }
    // 3. Fill free slots: reserve (commit) then ensure, never inside the
    // transaction. Limits that cannot be read stop only the launches; what
    // is running is still stopped and reclaimed.
    if (limits.unread || idle.unread) {
      summary.settingsUnread = true;
      logger.warn("Launches skipped: the worker limits cannot be read", {
        setting: limits.unread ? limits.key : idle.key,
      });
    } else {
      phaseMs.make_room = await fillSlots(ctx).catch((error: unknown) => {
        if (!(error instanceof InstallationConfigUnavailableError)) throw error;
        summary.settingsUnread = true;
        logger.warn("Launches skipped: the session limits cannot be read", {
          setting: error.key,
        });
        return 0;
      });
      if (environments !== undefined && !preparing && !summary.settingsUnread) {
        try {
          await startEnvironment(ctx, environments);
        } catch (error) {
          lock.throwIfAborted();
          logger.error("No repository prepared", { error });
        }
      }
    }
  } finally {
    // However the steps ended, every start out answers before the pass goes
    // on or lets its lock go: none writes after the pass is over.
    await ctx.starts.settled();
  }
  // A rebuild that threw for the lock did so where no step saw it.
  if (ctx.starts.stopped) lock.throwIfAborted();
  // Waiting on step 1's starts counts as filling, as the launches' own do.
  phaseMs.fill = Math.max(0, lap() - phaseMs.make_room);

  // 4. Workspaces of sessions nothing will come back to are reclaimed. Last,
  // so a slow daemon listing never delays a launch.
  await collectWorkspaces(options, summary, lock);
  phaseMs.workspaces = lap();

  summary.activeAfter = (
    await store.inspectDemand({ limit: 0 })
  ).activeExecutionCount;
  // Its own transaction, after the pass's work: the sample only observes, so
  // whatever stops it leaves that minute blank on the graph and the pass as
  // it was.
  try {
    await store.recordQueueSample(options.slotLimit);
  } catch (error) {
    logger.warn("Queue sample not recorded", { error });
  }
  const durationMs = Math.max(0, now().getTime() - startedAt);
  // A failure outranks `more`: the line it left matters less than the fault.
  const outcome: SchedulerPassRecord["outcome"] = passFailed(summary)
    ? "failed"
    : summary.moreToLaunch
      ? "more"
      : "completed";
  // Its own transaction too: a pass the totals miss is one the metrics do
  // not count, not one that failed.
  try {
    await store.recordPass({
      durationMs,
      outcome,
      launches: summary.launched.length + summary.warmGiven.length,
      reconciled: summary.activeBefore,
      idleStops: summary.idleWorkersStopped.length,
      workspacesScanned: summary.workspacesScanned,
      phaseMs,
    });
  } catch (error) {
    logger.warn("Pass totals not recorded", { error });
  }
  if (durationMs > PASS_RAN_LONG_MS) {
    logger.warn("Scheduling pass ran long", {
      duration_ms: durationMs,
      phase_ms: phaseMs,
    });
  }
  const log = outcome === "failed" ? logger.error : logger.info;
  log.call(logger, "Scheduling pass completed", {
    outcome,
    active_after: summary.activeAfter,
    active_before: summary.activeBefore,
    duration_ms: durationMs,
    phase_ms: phaseMs,
    draining_count: summary.draining.length,
    drain_overdue_count: summary.drainsOverdue.length,
    replacement_waiting_count: summary.replacementsWaiting.length,
    failed_count: summary.failedLaunches.length,
    image_unresolved: summary.imageUnresolved,
    images_refused: summary.imagesRefused,
    held_incompatible_count: summary.heldIncompatible.length,
    held_retired_count: summary.heldRetired.length,
    waiting_for_engine_count: summary.waitingForEngine.length,
    kill_failed_count: summary.killFailed.length,
    killed_count: summary.killed.length,
    kills_stopping_count: summary.killsStopping.length,
    launch_backoff_count: summary.launchesBackingOff.length,
    launch_quarantined_count: summary.launchesQuarantined.length,
    waiting_for_capacity_count: summary.waitingForCapacity.length,
    slots_returned_for_room_count: summary.slotsReturnedForRoom.length,
    idle_workers_stopped_count: summary.idleWorkersStopped.length,
    parks_hastened_count: summary.parksHastened.length,
    seat_handovers_asked_count: summary.seatHandoversAsked.length,
    seat_handovers_withdrawn_count: summary.seatHandoversWithdrawn.length,
    yields_requested_count: summary.yieldsRequested.length,
    yields_withdrawn_count: summary.yieldsWithdrawn.length,
    waiting_for_room_count: summary.waitingForRoom.length,
    launch_retracted_count: summary.launchesRetracted.length,
    launch_engine_dropped_count: summary.launchesEngineDropped.length,
    launch_limits_changed_count: summary.launchesLimitsChanged.length,
    launch_awaiting_takeover_count: summary.launchesAwaitingTakeover.length,
    launch_plans_held_count: summary.launchPlansHeld.length,
    launch_plans_written_count: summary.launchPlansWritten.length,
    launched_count: summary.launched.length,
    warm_given_count: summary.warmGiven.length,
    warm_started_count: summary.warmStarted.length,
    warm_failed_count: summary.warmFailed.length,
    warm_retired_count: summary.warmRetired.length,
    more_to_launch: summary.moreToLaunch,
    network_failed_count: summary.networksFailed.length,
    network_reclaimed_count: summary.networksReclaimed.length,
    network_repaired_count: summary.networksRepaired.length,
    network_scan_failed: summary.networkScanFailed,
    orphan_count: summary.orphansTerminated.length,
    orphan_unresolved_count: summary.orphansUnresolved.length,
    orphan_stopping_count: summary.orphansStopping.length,
    plan_failed: summary.planFailed,
    reclaim_failed_count: summary.reclaimFailed.length,
    reconcile_failed_count: summary.reconcileFailed.length,
    reensured_count: summary.reensured.length,
    replaced_count: summary.replaced.length,
    replacement_exhausted_count: summary.replacementsExhausted.length,
    slot_limit: summary.slotLimit,
    terminated_count: summary.terminatedObserved.length,
    terminations_overdue_count: summary.terminationsOverdue,
    workspace_failed_count: summary.workspacesFailed.length,
    workspace_reclaimed_count: summary.workspacesReclaimed.length,
    workspace_scan_failed: summary.workspaceScanFailed,
    workspace_scanned_count: summary.workspacesScanned,
    workspace_unresolved_count: summary.workspacesUnresolved.length,
  });
  return summary;
}
