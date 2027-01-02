import type { ImageRuntime } from "@werft-ai/runtime-core";
import { readSetting } from "../limits/index.ts";
import type { LongWorkSettings } from "../workers/ports/worker-unit-of-work.ts";
import { hastenParks, makeSlotRoom, waitForRoom } from "./capacity.ts";
import { requestSeatHandovers } from "./handover-pass.ts";
import { confirmGone, kill, killRequested } from "./kill.ts";
import {
  type PlannedLaunch,
  planLaunches,
  SEAT_RULES,
} from "./launch-order.ts";
import { planLine } from "./launch-plans.ts";
import {
  LAUNCH_PASS_INTERVALS,
  launchRetryDelayMs,
  type SchedulerOptions,
} from "./options.ts";
import {
  countsAsLaunchFailure,
  failedEnsureObservation,
  fieldsOf,
  heldForLimits,
  isLaunched,
  messageOf,
  type PassContext,
  refOf,
  seenIncarnation,
  storedIntentOf,
} from "./pass-context.ts";
import {
  type EnsureExecutionResult,
  type ExecutionObservation,
  type ExecutionRef,
  ExecutionRoomError,
} from "./ports/execution-backend.ts";
import type {
  ActiveExecution,
  IdleWorkers,
  LaunchFailureOutcome,
  PersonWaits,
  ReplaceReason,
  StoredLaunchIntent,
} from "./ports/scheduler-store.ts";
import { type GiveWarmInput, warmSeats } from "./ports/warm-launch-store.ts";
import { keepWarmSeats, markGiven } from "./warm-pass.ts";
import {
  imageIdentity,
  imagesOfEngine,
  type PointerRuntime,
  sameCombination,
  selectWorkerImage,
  type WorkerImageCandidate,
  type WorkerImageSelection,
} from "./worker-images.ts";
import { requestYields } from "./yield-pass.ts";

type PinnedImage = { image: string; runtime: ImageRuntime | undefined };
type PinnedImages = {
  /**
   * Current first. Every runtime is set, or there is one image without.
   * Empty only when every configured image is retracted.
   */
  pinned: PinnedImage[];
  refused: readonly PinnedImage[];
  /** Configured but retracted: judged with, never launched on. */
  retracted: readonly { image: string; runtime: ImageRuntime }[];
};

export async function reensure(
  ctx: PassContext,
  execution: ActiveExecution,
  reason: "missing" | ReplaceReason,
  // The count the replacement being finished was recorded at; settling is
  // fenced on it.
  replacementCount = execution.replacementCount,
): Promise<void> {
  const { lock, logger, store, summary } = ctx;
  const ref = refOf(execution);
  if (await killRequested(ctx, execution)) {
    // Asked to go while this pass was out at the provider: building it
    // again would hand the kill a fresh target. It is killed instead.
    await kill(ctx, execution);
    return;
  }
  const stored = storedIntentOf(execution);
  if (stored === null) {
    // Pre-intent row: nothing to relaunch from, so close it out instead of
    // letting it hold a slot forever.
    if (!(await confirmGone(ctx, execution, seenIncarnation(execution)))) {
      return;
    }
    summary.terminatedObserved.push(ref);
    logger.warn("Execution row has no launch intent; closed without relaunch", {
      ...fieldsOf(ref),
      previous_state: execution.observedState,
      session_id: execution.sessionId,
    });
    return;
  }
  const cause = await giveBackCause(ctx, execution, stored);
  if (cause !== null) {
    // Given back instead, the session chooses afresh: a fixed build, or a
    // hold. A replacement it had pending is settled first, or the exit
    // would wait on the rebuild.
    if (reason !== "missing" || execution.pendingReplacement !== null) {
      lock.throwIfAborted();
      await store.settleReplacement(ref, replacementCount);
    }
    if (!(await confirmGone(ctx, execution, seenIncarnation(execution)))) {
      return;
    }
    reportGivenBack(ctx, ref, cause, "given back", {
      image: stored.image,
      reason,
      session_id: execution.sessionId,
    });
    return;
  }
  if (heldForLimits(ctx, stored)) {
    reportHeldForLimits(ctx, execution, reason);
    return;
  }
  if (!execution.launchRetryDue) {
    backingOff(ctx, execution);
    return;
  }
  await ctx.starts.room();
  if (ctx.starts.stopped) {
    throw new Error("Another start threw this pass; none more goes out");
  }
  lock.throwIfAborted();
  const attempt = await openAttempt(ctx, execution);
  if (attempt === null) return;
  lock.throwIfAborted();
  // Every caller is done with the row once this returns: the rebuild goes
  // on beside the next rows, and is reported for its row as reconcile would.
  ctx.starts.send(
    rebuild(ctx, execution, reason, replacementCount, stored, attempt).catch(
      (error: unknown) => {
        if (!lock.aborted) {
          summary.reconcileFailed.push(ref);
          logger.error("Reconciling execution failed; row left as is", {
            ...fieldsOf(ref),
            error,
            session_id: execution.sessionId,
          });
        }
        throw error;
      },
    ),
  );
}

/** `reensure` past its attempt: the start at the provider and its record. */
async function rebuild(
  ctx: PassContext,
  execution: ActiveExecution,
  reason: "missing" | ReplaceReason,
  replacementCount: number,
  stored: StoredLaunchIntent,
  attempt: ActiveExecution,
): Promise<void> {
  const { backend, intentOf, lock, logger, now, store, summary } = ctx;
  const ref = refOf(execution);
  let ensured: EnsureExecutionResult;
  try {
    ensured = await backend.ensureExecution(
      intentOf(stored, attempt.launchAttempts),
    );
  } catch (error) {
    lock.throwIfAborted();
    await store.recordObservation(ref, failedEnsureObservation(error, now()));
    if (await killRequested(ctx, execution)) {
      // Asked to go while it was being built, which is also why the build
      // was refused its credential: carried out, not counted.
      await kill(ctx, execution);
      return;
    }
    if (error instanceof ExecutionRoomError) {
      await waitForRoom(ctx, execution, error);
      return;
    }
    summary.failedLaunches.push(ref);
    logger.error("Re-creating execution resource failed", {
      ...fieldsOf(ref),
      error,
      session_id: execution.sessionId,
    });
    if (countsAsLaunchFailure(error)) {
      await launchFailed(ctx, attempt, messageOf(error));
    }
    return;
  }
  await store.recordObservation(ref, {
    found: true,
    observedAt: now(),
    providerRef: ensured.providerRef,
    state: ensured.state,
  });
  if (!isLaunched(ensured.state)) {
    summary.failedLaunches.push(ref);
    logger.error("Re-created execution resource did not stay up", {
      ...fieldsOf(ref),
      provider_ref: ensured.providerRef,
      session_id: execution.sessionId,
      state: ensured.state,
    });
    await launchFailed(
      ctx,
      attempt,
      `resource was ${ensured.state} right after launch`,
    );
    return;
  }
  // `pending` is launched but not yet proven: a start the daemon took
  // and could not show. The intent stays until a pass sees it running,
  // or a container that dies right here would read as an ordinary exit.
  if (reason !== "missing" && ensured.state !== "pending") {
    lock.throwIfAborted();
    await store.settleReplacement(ref, replacementCount);
  }
  summary.reensured.push(ref);
  logger.warn("Execution resource re-created from intent", {
    ...fieldsOf(ref),
    previous_state: execution.observedState,
    provider_ref: ensured.providerRef,
    reason,
    session_id: execution.sessionId,
  });
  if (await killRequested(ctx, execution)) {
    // Asked to go while it was being built: it is taken down in the
    // same pass rather than left running until the next one.
    await kill(ctx, execution);
  }
}

/**
 * Why an unclaimed launch is given back instead of built again, or null to
 * build it. No worker bound it, so nothing runs on it yet: `retracted`, its
 * rebuild would restore its session on a retracted image; `unlisted`, the
 * installation refuses its image since an upgrade dropped it, which would
 * count as a failed launch each time; `engine_dropped`,
 * no configured image runs its session's engine; `limits_changed`, it was
 * reserved with worker limits the scheduler no longer runs, and a rebuild
 * would start its worker with them again; `awaiting_takeover`, its session
 * was marked for a takeover since, and no worker claims it until the mark is
 * cleared. A takeover waits on a person, so counting each exit as a failed
 * launch would quarantine the session and fail its input; given back, it
 * waits in no slot and is reserved again once the mark is cleared.
 */
export async function giveBackCause(
  ctx: PassContext,
  execution: ActiveExecution,
  stored: StoredLaunchIntent,
): Promise<GiveBackCause | null> {
  if (execution.claimed) return null;
  // An intent from before images were stored takes the current setting.
  const image = stored.image ?? ctx.options.image;
  if ((await retractedImagesOf(ctx)).rebuildsRetracted(image)) {
    return "retracted";
  }
  if (
    ctx.backend.capabilities().listedImagesOnly &&
    image !== ctx.options.image &&
    !ctx.options.olderImages?.some((older) => older.image === image)
  ) {
    return "unlisted";
  }
  if (await engineDropped(ctx, execution.sessionId)) return "engine_dropped";
  if (limitsChanged(ctx, execution)) return "limits_changed";
  return (await ctx.store.awaitsTakeover(execution.sessionId))
    ? "awaiting_takeover"
    : null;
}

export type GiveBackCause =
  | "retracted"
  | "unlisted"
  | "engine_dropped"
  | "limits_changed"
  | "awaiting_takeover";

/**
 * The launch runs worker limits other than the ones a launch reserved now
 * takes: its pinned ones, else those its resource was started with. One with
 * neither is built with the current ones, so it never differs; nor does
 * anything while this pass could not read them.
 */
export function limitsChanged(
  ctx: PassContext,
  execution: ActiveExecution,
  observed?: ExecutionObservation,
): boolean {
  const own = execution.resources?.workerLimits ?? observed?.workerLimits;
  const current = ctx.workerLimits;
  return (
    own != null &&
    current !== null &&
    (own.maxTurnSeconds !== current.maxTurnSeconds ||
      own.providerMaxRetries !== current.providerMaxRetries)
  );
}

/** A build that waits for a pass that can read the worker limits. */
export function reportHeldForLimits(
  ctx: PassContext,
  execution: ActiveExecution,
  reason: "missing" | ReplaceReason,
): void {
  ctx.logger.warn(
    "Launch held: the worker limits it would start with cannot be read",
    {
      ...fieldsOf(refOf(execution)),
      reason,
      session_id: execution.sessionId,
    },
  );
}

/** Counts and logs a launch given back unbuilt, under its cause. */
export function reportGivenBack(
  ctx: PassContext,
  ref: ExecutionRef,
  cause: GiveBackCause,
  done: "given back" | "torn down",
  fields: Record<string, unknown>,
): void {
  if (cause === "retracted" || cause === "unlisted") {
    ctx.summary.launchesRetracted.push(ref);
    ctx.logger.warn(
      `Launch's worker image is ${cause === "retracted" ? "retracted" : "no longer listed"}; ${done} unbuilt so its session chooses an image again`,
      { ...fieldsOf(ref), ...fields },
    );
  } else if (cause === "engine_dropped") {
    ctx.summary.launchesEngineDropped.push(ref);
    ctx.logger.warn(
      `No configured worker image runs the launch's session engine; ${done} unbuilt so its session waits for one`,
      { ...fieldsOf(ref), ...fields },
    );
  } else if (cause === "awaiting_takeover") {
    ctx.summary.launchesAwaitingTakeover.push(ref);
    ctx.logger.warn(
      `Launch's session awaits a takeover; ${done} unbuilt so its session waits for it without a slot`,
      { ...fieldsOf(ref), ...fields },
    );
  } else {
    ctx.summary.launchesLimitsChanged.push(ref);
    ctx.logger.warn(
      `Launch was reserved with other worker limits; ${done} unbuilt so its session launches with the current ones`,
      { ...fieldsOf(ref), ...fields },
    );
  }
}

/**
 * No unretracted configured image runs the session's engine: an upgrade
 * dropped it after this launch was reserved. Its worker would find the
 * session in no claim catalog and exit, counted as a failed launch each
 * time until the launch is quarantined; given back, the session waits for
 * an image of its engine without a slot.
 */
function engineDropped(ctx: PassContext, sessionId: string): Promise<boolean> {
  let judged = droppedJudges.get(ctx);
  if (judged === undefined) {
    judged = new Map();
    droppedJudges.set(ctx, judged);
  }
  let dropped = judged.get(sessionId);
  if (dropped === undefined) {
    dropped = judgeEngineDropped(ctx, sessionId);
    judged.set(sessionId, dropped);
  }
  return dropped;
}

// Asked by reconcile, replace and reensure for one launch in one pass.
const droppedJudges = new WeakMap<PassContext, Map<string, Promise<boolean>>>();

async function judgeEngineDropped(
  ctx: PassContext,
  sessionId: string,
): Promise<boolean> {
  const { options, store } = ctx;
  if (
    options.engineOfKind === undefined ||
    options.imageRuntime === undefined
  ) {
    return false;
  }
  const { runtimeKind } = await store.pointerRuntimeOf(sessionId);
  const engine =
    runtimeKind === null ? null : (options.engineOfKind(runtimeKind) ?? null);
  const retracted = options.retractedImages ?? [];
  return !imagesOfEngine(
    [
      { image: options.image, runtime: options.imageRuntime },
      ...(options.olderImages ?? []),
    ],
    engine,
  ).some(
    ({ image, runtime }) =>
      !retracted.some(
        (entry) =>
          entry.image === image && sameCombination(entry.runtime, runtime),
      ),
  );
}

/**
 * A launch whose resource runs a retracted image. Unclaimed, it is judged as
 * a rebuild would be: given back on doubt, which costs its session no more
 * than choosing an image again. Claimed, a worker is serving its session, so
 * only an image known retracted counts: draining it ends that worker.
 */
export async function runsRetracted(
  ctx: PassContext,
  execution: ActiveExecution,
): Promise<boolean> {
  if (!ctx.options.retractedImages?.length) return false;
  if (execution.claimed) {
    // A row from before images were stored says nothing of what its worker
    // runs, and the current setting is no evidence of it either.
    const image = execution.image;
    if (image === null) return false;
    return (await retractedImagesOf(ctx)).pinned.some(
      (retracted) => imageIdentity(retracted) === imageIdentity(image),
    );
  }
  return (await retractedImagesOf(ctx)).rebuildsRetracted(
    execution.image ?? ctx.options.image,
  );
}

type RetractedImages = {
  /** The retracted images as configured and as this backend pins them. */
  pinned: readonly string[];
  /** Whether rebuilding a stored image could run a retracted one. */
  rebuildsRetracted: (image: string) => boolean;
};

const retractedJudges = new WeakMap<PassContext, Promise<RetractedImages>>();

/**
 * The retracted images as this backend pins them (for Docker, the image id
 * a stored intent holds), resolved once per pass and only when asked. A
 * retracted image it cannot resolve may still be the one an intent holds by
 * id, under a tag it keeps; then only an image resolved from an unretracted
 * entry is built again. Giving an unclaimed launch back costs its session no
 * more than choosing an image again. `pinned` keeps to what is known
 * retracted: it is what a record and a DM say.
 */
function retractedImagesOf(ctx: PassContext): Promise<RetractedImages> {
  let judge = retractedJudges.get(ctx);
  if (judge === undefined) {
    judge = (async () => {
      const configured = (ctx.options.retractedImages ?? []).map(
        ({ image }) => image,
      );
      const resolveAll = async (images: readonly string[]) => {
        const resolved = new Set(images);
        let complete = true;
        for (const image of images) {
          try {
            resolved.add(await ctx.backend.resolveImage(image));
          } catch {
            complete = false;
          }
        }
        return { complete, resolved };
      };
      const retracted = await resolveAll(configured);
      const pinned = [...retracted.resolved];
      if (everyImageRetracted(ctx.options)) {
        return { pinned, rebuildsRetracted: () => true };
      }
      if (retracted.complete) {
        return {
          pinned,
          rebuildsRetracted: (image) => retracted.resolved.has(image),
        };
      }
      const { resolved: launchable } = await resolveAll([
        ctx.options.image,
        ...(ctx.options.olderImages ?? []).map(({ image }) => image),
      ]);
      return {
        pinned,
        rebuildsRetracted: (image) =>
          retracted.resolved.has(image) || !launchable.has(image),
      };
    })();
    retractedJudges.set(ctx, judge);
  }
  return judge;
}

/**
 * Listed digests are unique, so `image` is retracted only when every listed
 * image is; then nothing is launched or built again.
 */
function everyImageRetracted(
  options: Pick<SchedulerOptions, "image" | "retractedImages">,
): boolean {
  return (options.retractedImages ?? []).some(
    ({ image }) => image === options.image,
  );
}

type ResolvedImages = PinnedImages | { unresolved: string; error: unknown };

const launchImageJudges = new WeakMap<PassContext, Promise<ResolvedImages>>();

/**
 * The configured images as this backend pins them, resolved once per pass
 * and only when asked: by the launch line, and by the drain of a worker its
 * session's next launch may move off. A retracted image is judged with,
 * never pinned: one gone from the registry must not stop admission on the
 * others.
 */
function launchImagesOf(ctx: PassContext): Promise<ResolvedImages> {
  let judge = launchImageJudges.get(ctx);
  if (judge === undefined) {
    judge = resolveLaunchImages(ctx);
    launchImageJudges.set(ctx, judge);
  }
  return judge;
}

async function resolveLaunchImages(ctx: PassContext): Promise<ResolvedImages> {
  const { backend, options, store } = ctx;
  const retracted = options.retractedImages ?? [];
  const configured: PinnedImage[] = [
    { image: options.image, runtime: options.imageRuntime },
    ...(options.imageRuntime === undefined ? [] : (options.olderImages ?? [])),
  ].filter(
    ({ image, runtime }) =>
      runtime === undefined ||
      !retracted.some(
        (entry) =>
          entry.image === image && sameCombination(entry.runtime, runtime),
      ),
  );
  const pinned: PinnedImage[] = [];
  for (const { image, runtime } of configured) {
    try {
      pinned.push({ image: await backend.resolveImage(image), runtime });
    } catch (error) {
      return { unresolved: image, error };
    }
  }
  const refusals =
    options.imageRuntime === undefined ? [] : await store.workerImageRefusals();
  const refused = pinned.filter(
    ({ image, runtime }) =>
      runtime !== undefined &&
      refusals.some(
        (refusal) =>
          refusal.image === image && sameCombination(refusal.assumed, runtime),
      ),
  );
  return { pinned, refused, retracted };
}

type NoImage = {
  selection: Extract<WorkerImageSelection<string>, { kind: "none" }>;
  pointer: PointerRuntime;
  checkpointRevision: number;
};

/**
 * The image a session's next launch takes of `available`: null while the
 * one it would take is refused, or the selection that found none, with the
 * pointer it was judged on.
 */
async function nextImageOf(
  ctx: PassContext,
  sessionId: string,
  available: PinnedImages,
): Promise<PinnedImage | null | NoImage> {
  const { options, store } = ctx;
  const [current] = available.pinned;
  if (current?.runtime === undefined && available.retracted.length === 0) {
    return current ?? null;
  }
  const { pointer, checkpointRevision, runtimeKind } =
    await store.pointerRuntimeOf(sessionId);
  const engine =
    options.engineOfKind === undefined
      ? undefined
      : runtimeKind === null
        ? null
        : (options.engineOfKind(runtimeKind) ?? null);
  // Never empty: options.image is either pinned or retracted.
  const selection = selectWorkerImage(
    pointer,
    [
      ...available.pinned.map(({ image, runtime }) => ({
        image,
        runtime: runtime as ImageRuntime,
      })),
      ...available.retracted.map(({ image, runtime }) => ({
        image,
        runtime,
        retracted: true,
      })),
    ] as [WorkerImageCandidate<string>, ...WorkerImageCandidate<string>[]],
    engine,
  );
  if (selection.kind === "none") {
    return { selection, pointer, checkpointRevision };
  }
  // By the pair: one digest configured twice under two runtimes is
  // refused only under the one a worker contradicted.
  return available.refused.some(
    ({ image, runtime }) =>
      image === selection.image &&
      runtime !== undefined &&
      sameCombination(runtime, selection.runtime),
  )
    ? null
    : { image: selection.image, runtime: selection.runtime };
}

/**
 * The image a claimed launch's session would take on its next launch, when
 * it is not the one the worker runs: a newer build, or a listed image in
 * place of one taken off the list. Null when the session would stay; when
 * no listed image takes it (its checkpoint is bound to a combination no
 * longer listed), or the one it would take is refused; when the worker's
 * image went unrecorded; and when this pass cannot pin the images.
 */
export async function supersedingImage(
  ctx: PassContext,
  execution: ActiveExecution,
): Promise<string | null> {
  if (!execution.claimed || execution.image === null) return null;
  const available = await launchImagesOf(ctx);
  if ("unresolved" in available) return null;
  const own = imageIdentity(execution.image);
  // Nothing is newer than the newest image of an engine, which is what
  // nearly every worker runs: judged without reading the session's pointer.
  const newest = new Map<string | undefined, string>();
  for (const { image, runtime } of available.pinned) {
    if (!newest.has(runtime?.engine)) {
      newest.set(runtime?.engine, imageIdentity(image));
    }
  }
  if ([...newest.values()].includes(own)) return null;
  const next = await nextImageOf(ctx, execution.sessionId, available);
  return next === null ||
    "selection" in next ||
    imageIdentity(next.image) === own
    ? null
    : next.image;
}

/**
 * Opens the attempt an ensure is about to make and returns the launch as
 * that attempt's outcome must be recorded against it, or null when the
 * launch moved on since it was read.
 */
export async function openAttempt<
  T extends ExecutionRef & { launchAttempts: number; sessionId: string },
>(ctx: PassContext, execution: T): Promise<T | null> {
  const attempts = await ctx.store.beginLaunchAttempt(
    refOf(execution),
    execution.launchAttempts,
  );
  if (attempts === null) {
    ctx.logger.info(
      "Launch attempt not opened; launch moved on since it was read",
      {
        ...fieldsOf(execution),
        session_id: execution.sessionId,
      },
    );
    return null;
  }
  return { ...execution, launchAttempts: attempts };
}

export function backingOff(ctx: PassContext, execution: ActiveExecution): void {
  ctx.summary.launchesBackingOff.push(refOf(execution));
  ctx.logger.warn("Launch is waiting out the backoff after a failed attempt", {
    ...fieldsOf(execution),
    launch_failure_count: execution.launchFailureCount,
    retry_at: execution.launchRetryAt?.toISOString() ?? null,
    session_id: execution.sessionId,
  });
}

/**
 * Counts one failed attempt at the launch. The launch then waits out a
 * backoff with its slot held, or — at the limit — is given up on: the
 * store fails its queued input and writes its kill, and the kill is
 * carried out right here so the slot comes back in this same pass. A step 1
 * rebuild's give-up may end after step 3 counted its slots: then the next
 * pass fills it.
 */
export async function launchFailed(
  ctx: PassContext,
  execution: ExecutionRef & {
    launchAttempts: number;
    launchFailureCount: number;
    sessionId: string;
  },
  error: string,
  expectedNonceFingerprint?: string | null,
): Promise<LaunchFailureOutcome> {
  const { launchFailureLimit, lock, logger, options, store, summary } = ctx;
  const ref = refOf(execution);
  const count = execution.launchFailureCount + 1;
  const quarantine = count >= launchFailureLimit;
  const retryDelayMs = quarantine
    ? 0
    : launchRetryDelayMs(
        count,
        options.launchRetryBaseMs,
        options.launchRetryCapMs,
      );
  lock.throwIfAborted();
  const outcome = await store.recordLaunchFailure(ref, {
    error,
    expectedAttempts: execution.launchAttempts,
    expectedCount: execution.launchFailureCount,
    ...(expectedNonceFingerprint === undefined
      ? {}
      : { expectedNonceFingerprint }),
    quarantine,
    retryDelayMs,
  });
  const fields = {
    ...fieldsOf(ref),
    error,
    launch_attempts: execution.launchAttempts + 1,
    launch_failure_count: count,
    limit: launchFailureLimit,
    session_id: execution.sessionId,
  };
  if (outcome === "stale") {
    logger.info(
      "Launch failure not recorded; launch moved on since it was read",
      fields,
    );
    return outcome;
  }
  if (outcome === "backing_off") {
    logger.warn("Launch attempt failed; retrying after a backoff", {
      ...fields,
      retry_in_ms: retryDelayMs,
    });
    return outcome;
  }
  summary.launchesQuarantined.push(ref);
  logger.error(
    "Launch failed as many times as the limit allows; given up, its " +
      "queued input failed with LAUNCH_FAILED. New input launches it again",
    fields,
  );
  await kill(ctx, execution);
  return outcome;
}

/** How a start ended, for the summary; null for neither a launch nor a failure. */
type Started = "launched" | "failed" | null;

/**
 * Step 3 past a reservation: the start at the provider and what is recorded
 * of it. Runs beside the reservations after it, so the summary's launched
 * and failed lists are filled from its answer, in line order, by the caller.
 */
async function startOf(
  ctx: PassContext,
  stored: StoredLaunchIntent,
  launch: StoredLaunchIntent & {
    launchAttempts: number;
    launchFailureCount: number;
  },
): Promise<Started> {
  const { backend, intentOf, lock, logger, now, store } = ctx;
  const { sessionId } = stored;
  const ref = refOf(stored);
  let ensured: EnsureExecutionResult;
  try {
    ensured = await backend.ensureExecution(
      intentOf(stored, launch.launchAttempts),
    );
  } catch (error) {
    lock.throwIfAborted();
    await store.recordObservation(ref, failedEnsureObservation(error, now()));
    if ((await store.desiredStateOf(ref)) === "terminated") {
      await kill(ctx, { ...ref, sessionId });
      return null;
    }
    if (error instanceof ExecutionRoomError) {
      await waitForRoom(ctx, { ...ref, sessionId }, error);
      // Reserved as it would be with room: the slot is held while it
      // waits, as for a resource waiting on a node.
      return null;
    }
    // The intent stays committed; step 1 of a later pass retries it once
    // the backoff this failure starts allows.
    logger.error("Launching execution failed; intent kept for retry", {
      ...fieldsOf(ref),
      error,
      launch_attempts: launch.launchAttempts + 1,
      session_id: sessionId,
    });
    if (countsAsLaunchFailure(error)) {
      await launchFailed(ctx, launch, messageOf(error));
    }
    return "failed";
  }
  await store.recordObservation(ref, {
    found: true,
    observedAt: now(),
    providerRef: ensured.providerRef,
    state: ensured.state,
  });
  if (!isLaunched(ensured.state)) {
    // Created, but already dead (bad image, crashing entrypoint). Not a
    // success, so the process exits non-zero, and a failed attempt: the
    // next pass clears the dead resource and retries after the backoff.
    logger.error("Execution resource exited right after launch", {
      ...fieldsOf(ref),
      provider_ref: ensured.providerRef,
      session_id: sessionId,
      state: ensured.state,
    });
    await launchFailed(
      ctx,
      launch,
      `resource was ${ensured.state} right after launch`,
    );
    return "failed";
  }
  logger.info("Execution launched", {
    ...fieldsOf(ref),
    created: ensured.created,
    provider_ref: ensured.providerRef,
    session_id: sessionId,
  });
  if ((await store.desiredStateOf(ref)) === "terminated") {
    // A terminate that committed between the reservation and the
    // resource coming up: this row was not in the pass's snapshot, so
    // nothing else would kill it before the receipt's deadline.
    await kill(ctx, { ...ref, sessionId });
  }
  return "launched";
}

/** Step 3: fill free slots. Returns the ms spent making room at its end. */
export async function fillSlots(ctx: PassContext): Promise<number> {
  const { backend, lock, logger, now, options, store, summary } = ctx;
  // Read once, before anything is reserved: a pass that cannot read it
  // launches nothing rather than order the line by a threshold nobody chose.
  const ownerSharePercent = await readSetting(
    options.ownerSharePercent ?? SEAT_RULES.ownerSharePercent,
  );
  const long = await readSetting<LongWorkSettings>(
    options.longWork ?? SEAT_RULES,
  );
  const longWork = { turnSec: long.longTurnSec };
  const demand = await store.inspectDemand({
    limit: options.slotLimit,
    longWork,
  });
  // Pinned once per pass (`launchImagesOf`), and only when asked. What a
  // tag names can move between passes; that is the point — each new launch
  // gets whatever it names when the launch is reserved, and keeps it.
  let images: PinnedImages | null | undefined;
  const pinnedImages = async (): Promise<PinnedImages | null> => {
    const available = await launchImagesOf(ctx);
    if ("unresolved" in available) {
      summary.imageUnresolved = true;
      logger.error("Worker image could not be pinned; nothing admitted", {
        error: available.error,
        image: available.unresolved,
      });
      return null;
    }
    for (const { image, runtime } of available.refused) {
      summary.imagesRefused.push(image);
      logger.error(
        "Worker image refused: a worker on it claimed under another runtime than configured; no session is launched on it until the configured runtime is corrected",
        { image, assumed: runtime },
      );
    }
    return available;
  };
  // What a launch on the image is reserved with, pinned to this pass's limits.
  const shapeOf = ({ image, runtime }: PinnedImage) => ({
    image,
    ...(runtime === undefined ? {} : { imageRuntime: runtime }),
    resources:
      ctx.workerLimits === null
        ? options.resources
        : { ...options.resources, workerLimits: ctx.workerLimits },
  });
  // The image this session launches on; null when it waits this pass.
  // Without `hold` it is only judged, for a session no slot is free for:
  // nothing is written or reported of it.
  const imageFor = async (
    sessionId: string,
    available: PinnedImages,
    hold: boolean,
  ): Promise<PinnedImage | null> => {
    const next = await nextImageOf(ctx, sessionId, available);
    if (next === null || !("selection" in next)) return next;
    const { selection, pointer, checkpointRevision } = next;
    // Not held: it waits for an image of its engine, uses no slot, and the
    // API says why (its runtime is not shipped) on each read.
    if (selection.reason === "engine_unavailable") {
      if (hold) summary.waitingForEngine.push(sessionId);
      return null;
    }
    // A session with no checkpoint is not held: it waits, and the API says
    // why (every image retracted) on each read.
    if (pointer.kind === "none" || !hold) return null;
    lock.throwIfAborted();
    const held = await store.holdIncompatibleBeforeLaunch({
      sessionId,
      checkpointRevision,
      reason: selection.reason,
      detail: selection.detail,
      now: now(),
    });
    if (held === "held") {
      (selection.reason === "runtime_retired"
        ? summary.heldRetired
        : summary.heldIncompatible
      ).push(sessionId);
      logger.warn(
        selection.reason === "runtime_retired"
          ? "Only a retracted worker image runs the session's checkpoint; stopped before launch as runtime_retired"
          : "No configured worker image matches the session's checkpoint; stopped before launch as incompatible_checkpoint",
        { detail: selection.detail, session_id: sessionId },
      );
    }
    return null;
  };
  // Rows are the ledger, but a still-running orphan occupies the host too.
  let free = Math.max(
    0,
    options.slotLimit -
      demand.activeExecutionCount -
      summary.orphansUnresolved.length -
      summary.orphansStopping.length,
  );
  // Slots handed over for a waiting person that left none free, more running
  // than the slot limit: theirs all the same, or one more worker would be
  // asked to stop for them each time, down to the limit.
  let handed =
    options.slotLimit === 0
      ? 0
      : Math.max(0, (demand.handedOverLeft ?? 0) - free);
  /** The sessions of the line read so far that may take one of `handed`. */
  const askers = new Set<string>();
  const slotFor = (sessionId: string) =>
    free > 0 || (handed > 0 && askers.has(sessionId));
  const slotTaken = () => {
    if (free > 0) free -= 1;
    else handed = Math.max(0, handed - 1);
  };
  // Workers up with no session, given in line order beside the slots: with
  // none free too.
  let warm = warmSeats(demand.warm);
  const warmUnfit = new Set<string>();
  const giveWarmTo = async (reservation: GiveWarmInput): Promise<boolean> => {
    const given = await store.giveWarm(reservation);
    if (given === null) return false;
    warm -= 1;
    slotTaken();
    summary.warmGiven.push(refOf(given));
    logger.info("Session given a worker started ahead", {
      ...fieldsOf(refOf(given)),
      session_id: reservation.sessionId,
    });
    ctx.starts.send(markGiven(ctx, given));
    return true;
  };
  // Once every slot is taken the line is read on only to count the sessions
  // that would launch in a slot an idle worker or a turn waiting on a person
  // gave back, as many as all of them together could give.
  let workers: IdleWorkers | undefined;
  let waits: PersonWaits | undefined;
  let blocked = 0;
  // Its last launch waited out its time for room just now: it takes a free
  // slot, but no idle worker is stopped and no park brought forward for one
  // it would likely wait in again. Once that time passes again it is counted
  // as anyone is.
  const returnedForRoom = new Set<string>();
  const stillToCount = async (): Promise<number> => {
    if (options.slotLimit === 0) return 0;
    lock.throwIfAborted();
    workers ??= await store.idleWorkers(backend.kind);
    lock.throwIfAborted();
    waits ??= await store.personWaits(backend.kind);
    if (workers.idle.length === 0 && waits.later.length === 0) return 0;
    return (
      workers.idle.length +
      workers.stopping.length +
      waits.later.length +
      waits.parking -
      blocked
    );
  };
  /**
   * Who joined the line since it was read, while a start of this step is out:
   * left to the next pass they would wait for all of this one's starts. They
   * do once a plan could not be written, which would fail again each time.
   */
  const joinedSince = async (seen: string[]) => {
    while (free > 0 && starts.length > 0 && !summary.planFailed) {
      await ctx.starts.room();
      if (ctx.starts.stopped) return null;
      lock.throwIfAborted();
      // Taken before the look: whoever joins during it is seen by the next.
      const answer = ctx.starts.nextAnswer();
      const planned = await planLine(options);
      summary.launchPlansHeld.push(...planned.launchPlansHeld);
      summary.launchPlansWritten.push(...planned.launchPlansWritten);
      summary.planFailed ||= planned.planFailed;
      // Whoever joined had no plan yet. With none to launch, the line is not
      // read again, which takes five statements.
      if (planned.launchPlansWritten.length > planned.launchPlansHeld.length) {
        const page = await store.inspectDemand({
          limit: free,
          excluding: seen,
          longWork,
        });
        if (page.waiting.length > 0) return page;
      }
      if (answer === null) return null;
      await answer;
    }
    return null;
  };
  // A session passed over (its image refused, held before launch, raced)
  // leaves its slot to the next in line, so the line is read on past what
  // was planned, with what this pass reserved counted again.
  const eligible = async function* (): AsyncGenerator<PlannedLaunch> {
    const seen: string[] = [];
    let page = demand;
    let limit = options.slotLimit;
    let at = now();
    // The seats yields keep for short sessions are the first page's, as many
    // as the store counted in the whole line: a session that just yielded
    // may stand past what was read, and a person's seats come after them.
    // So are the ones a handover gave back for a waiting person, and the
    // warm seats the store says it could give.
    let entrusted = demand.entrusted;
    let personFirst = (demand.handedOver ?? 0) + warm;
    for (;;) {
      let asks = false;
      for (const waiting of page.waiting) {
        if (waiting.returnedForRoom) returnedForRoom.add(waiting.sessionId);
        else if (waiting.awaitedByPerson || waiting.awaitedByRoutine) {
          askers.add(waiting.sessionId);
          asks = true;
        }
      }
      // While any seat is a person's the store reads theirs first: with none
      // here, none is left.
      if (!asks) handed = 0;
      const { launches } = planLaunches({
        seats: limit,
        slotLimit: options.slotLimit,
        ownerSharePercent,
        owners: page.owners,
        waiting: page.waiting,
        now: at,
        ...(entrusted === undefined ? {} : { entrusted }),
        personFirst,
      });
      entrusted = 0;
      for (const launch of launches) {
        seen.push(launch.sessionId);
        yield launch;
      }
      if (launches.length === page.waiting.length && !page.truncated) {
        const joined = await joinedSince(seen);
        if (joined === null) return;
        page = joined;
        limit = free;
        personFirst = handed;
        at = now();
        continue;
      }
      personFirst = handed;
      if (free > 0) limit = free;
      // Read to its end for a warm seat: whom it goes to may stand behind
      // sessions that take none.
      else if (warm > 0) limit = options.slotLimit;
      else limit = Math.max(await stillToCount(), handed);
      if (limit <= 0) return;
      lock.throwIfAborted();
      page = await store.inspectDemand({ limit, excluding: seen, longWork });
    }
  };
  // Since this pass's first launch, not since it began reading the line: a
  // pass that only passes sessions over launches nothing, and cut there it
  // would never reach the ones behind them.
  let launchingSince: number | undefined;
  // Reserved one at a time in line order; each start then goes out while the
  // next is reserved, beside any of step 1's still out (`PassStarts`).
  const starts: { ref: ExecutionRef; started: Promise<Started> }[] = [];
  /** Those no slot was free for, and no warm seat as they would go on. */
  const passedOver: GiveWarmInput[] = [];
  let cut = false;
  let settled: PromiseSettledResult<Started>[] = [];
  try {
    for await (const { sessionId, owner, source } of eligible()) {
      if (
        free <= 0 &&
        handed <= 0 &&
        (await stillToCount()) <= 0 &&
        warm <= 0
      ) {
        break;
      }
      if (slotFor(sessionId)) await ctx.starts.room();
      // A start that threw (the lock lost, a write failed), this step's or
      // step 1's: nothing more is reserved under it.
      if (ctx.starts.stopped) break;
      // Checked after the wait for a start: that wait is launching time too.
      if (
        slotFor(sessionId) &&
        launchingSince !== undefined &&
        options.passIntervalMs !== undefined &&
        now().getTime() - launchingSince >=
          LAUNCH_PASS_INTERVALS * options.passIntervalMs
      ) {
        // What exited while this pass launched still holds its slot, and a
        // kill asked meanwhile waits: the next pass sees to both first.
        summary.moreToLaunch = true;
        cut = true;
        break;
      }
      if (images === undefined) images = await pinnedImages();
      if (images === null) break;
      lock.throwIfAborted();
      const chosen = await imageFor(sessionId, images, slotFor(sessionId));
      if (chosen === null) continue;
      if (!slotFor(sessionId) && warm <= 0) {
        if (!returnedForRoom.has(sessionId)) blocked += 1;
        continue;
      }
      const retractedImages =
        images.retracted.length === 0
          ? undefined
          : (await retractedImagesOf(ctx)).pinned;
      const reservation = {
        backend: backend.kind,
        ...shapeOf(chosen),
        ...(retractedImages === undefined ? {} : { retractedImages }),
        now: now(),
        // The runtime is the session's plan's, read in the reservation.
        launchPlan: { installed: options.installedIsolation },
        sessionId,
        queue: { owner, source },
      };
      lock.throwIfAborted();
      if (warm > 0) {
        if (await giveWarmTo(reservation)) continue;
        warmUnfit.add(sessionId);
        lock.throwIfAborted();
      }
      if (!slotFor(sessionId)) {
        if (!returnedForRoom.has(sessionId)) blocked += 1;
        passedOver.push(reservation);
        continue;
      }
      const stored = await store.reserveLaunch({
        ...reservation,
        slotLimit: options.slotLimit,
        ...(free > 0 ? {} : { takesHandedOver: true }),
      });
      if (stored === null) continue;
      slotTaken();
      launchingSince ??= now().getTime();
      lock.throwIfAborted();
      const launch = await openAttempt(ctx, {
        ...stored,
        launchAttempts: 0,
        launchFailureCount: 0,
      });
      if (launch === null) continue;
      lock.throwIfAborted();
      const started = startOf(ctx, stored, launch);
      ctx.starts.send(started);
      starts.push({ ref: refOf(stored), started });
    }
    // Nobody else in line takes what is left: rather than wait for a slot, a
    // session that would go on from its own volume leaves it.
    for (const reservation of passedOver) {
      if (warm <= 0 || ctx.starts.stopped) break;
      lock.throwIfAborted();
      if (!(await giveWarmTo({ ...reservation, leaveVolume: true }))) continue;
      if (!returnedForRoom.has(reservation.sessionId)) blocked -= 1;
    }
  } finally {
    // However the loop ended, every start out answers before the pass goes
    // on or lets its lock go: none writes after the pass is over.
    settled = await Promise.allSettled(starts.map(({ started }) => started));
    settled.forEach((result, i) => {
      const ref = starts[i]?.ref;
      if (ref === undefined || result.status === "rejected") return;
      if (result.value === "launched") summary.launched.push(ref);
      if (result.value === "failed") summary.failedLaunches.push(ref);
    });
  }
  for (const result of settled) {
    if (result.status === "rejected") throw result.reason;
  }
  if (cut) {
    // Once every start answered, so the count is the pass's own.
    logger.info("Launching stopped at the pass's time; the next pass goes on", {
      free,
      launched_count: summary.launched.length,
    });
  }
  const pressure = {
    slotLimit: options.slotLimit,
    free,
    launchableBlocked: blocked,
  };
  const roomFrom = now().getTime();
  // The cheapest room first: an idle worker, then a turn that only waits on
  // a person. Each counts what the one before is already getting back.
  const stopping =
    workers === undefined
      ? 0
      : workers.stopping.length + (await makeSlotRoom(ctx, workers, pressure));
  const parking =
    waits === undefined
      ? 0
      : await hastenParks(ctx, waits, { ...pressure, stopping });
  const line = {
    free,
    parking,
    ownerSharePercent,
    long,
    warmUnfit,
    launchable: async (sessionId: string) => {
      if (images === undefined) images = await pinnedImages();
      if (images === null) return false;
      return (await imageFor(sessionId, images, false)) !== null;
    },
  };
  // Then background work a session left running, for a waiting person only:
  // it costs that work, where the two before cost next to nothing.
  await requestSeatHandovers(ctx, line);
  // Last, after the cheaper ways to a slot: what an idle worker, a parking
  // turn or a handover gives back counts as room on its way.
  await requestYields(ctx, line);
  const roomMs = Math.max(0, now().getTime() - roomFrom);
  const standing = demand.warmStanding ?? 0;
  // With no warm seats and none standing the pass asks nothing for them.
  if ((ctx.warmSeats ?? 0) === 0 && standing === 0) return roomMs;
  if (images === undefined) images = await pinnedImages();
  const [current] = images?.pinned ?? [];
  await keepWarmSeats(ctx, {
    standing,
    shape:
      current === undefined || images?.refused.includes(current)
        ? null
        : {
            ...shapeOf(current),
            runtime: options.installedIsolation.standard
              ? "standard"
              : "default",
          },
    lineDone: free > 0 && !cut,
  });
  return roomMs;
}
