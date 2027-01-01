import { WARM_RETRY_MS } from "./options.ts";
import {
  countsAsLaunchFailure,
  isLaunched,
  messageOf,
  type PassContext,
  type PassWith,
  resourceRefOf,
  storedSpecOf,
} from "./pass-context.ts";
import type {
  EnsureExecutionResult,
  ExecutionRef,
  ResourceRef,
  TerminateExecutionResult,
} from "./ports/execution-backend.ts";
import {
  type ReserveWarmInput,
  type StandingWarmLaunch,
  type StoredWarmLaunch,
  WARM_BOOT_GENERATION,
} from "./ports/warm-launch-store.ts";

/** What a worker started ahead now runs: a session's with nothing of its own. */
export type WarmShape = Pick<
  ReserveWarmInput,
  "image" | "imageRuntime" | "resources" | "runtime"
>;

type TakeDownPass = PassWith<
  "confirmExecutionGone" | "retireWarm" | "standingWarm"
>;

const warmRefOf = (launch: { executionId: string }): ExecutionRef => ({
  executionId: launch.executionId,
  generation: WARM_BOOT_GENERATION,
});
/** None is started ahead with Docker. */
const warmResourceRefOf = (launch: { executionId: string }): ResourceRef => ({
  ...warmRefOf(launch),
  docker: false,
});

/**
 * Takes a warm worker down that no session was given. It is asked first, so
 * none can be given it from then on, and its rows go once its resource has.
 * True once they are gone; else a later pass asks the provider again.
 */
async function takeDown(
  ctx: TakeDownPass,
  launch: StandingWarmLaunch,
  why: string,
): Promise<boolean> {
  const { backend, lock, logger, now, store, summary } = ctx;
  const ref = warmRefOf(launch);
  lock.throwIfAborted();
  if (!launch.asked) {
    // A session was given it since it was listed.
    if (!(await store.retireWarm(launch.executionId))) return false;
    summary.warmRetired.push(ref);
    logger.info("Worker started ahead asked to go", {
      execution_id: launch.executionId,
      reason: why,
    });
  }
  let outcome: TerminateExecutionResult["outcome"];
  try {
    ({ outcome } = await backend.terminate(warmResourceRefOf(launch), {
      waitForExit: false,
    }));
  } catch (error) {
    summary.killFailed.push(ref);
    logger.error("Taking a worker started ahead down failed; tried again", {
      execution_id: launch.executionId,
      error,
    });
    return false;
  }
  if (outcome === "stopping") return false;
  lock.throwIfAborted();
  await store.confirmExecutionGone(launch.executionId, now(), null);
  return true;
}

/**
 * A launch waits for a node with room: a worker started ahead goes before any
 * session's idle worker is asked to. False when none holds room, so the
 * caller asks an idle one; one already on its way out is room coming.
 */
export async function giveWarmRoom(ctx: TakeDownPass): Promise<boolean> {
  if (ctx.warmSeats === 0) return false;
  ctx.lock.throwIfAborted();
  const holding = (await ctx.store.standingWarm(ctx.backend.kind)).filter(
    (launch) => !launch.waitsForRoom && launch.failed === null,
  );
  const [first] = holding;
  if (first === undefined) return false;
  if (!holding.some((launch) => launch.asked)) {
    await takeDown(ctx, first, "a launch waits for its room");
  }
  return true;
}

/**
 * Marks the resource of a warm worker as its session's: what keeps its node
 * and names the session on it. One that fails is done by the next pass's
 * listing (`reconcileRows`), which shows it unmarked.
 */
export async function markGiven(
  ctx: Pick<PassContext, "backend" | "logger">,
  execution: ExecutionRef & { sessionId: string; warm?: boolean },
): Promise<void> {
  try {
    await ctx.backend.markWarmGiven?.(
      resourceRefOf(execution),
      execution.sessionId,
    );
  } catch (error) {
    ctx.logger.warn("Worker given a session is not marked as its yet", {
      execution_id: execution.executionId,
      error,
      session_id: execution.sessionId,
    });
  }
}

/**
 * The end of step 3: the workers started ahead that no session was given are
 * looked over, the ones no session could use are taken down, and new ones are
 * started up to the warm seats.
 */
export async function keepWarmSeats(
  ctx: PassContext,
  line: {
    /** `SchedulerDemand.warmStanding`. */
    standing: number;
    /** Null when this pass could not tell: nothing is judged by it or started. */
    shape: WarmShape | null;
    /** The line was read to its end, so what could launch has. */
    lineDone: boolean;
  },
): Promise<void> {
  const { backend, lock, logger, now, options, starts, store, summary } = ctx;
  const seats = ctx.warmSeats ?? 0;
  const roomShort = summary.waitingForCapacity.length > 0;
  const spec = line.shape === null ? null : storedSpecOf(line.shape);
  /** Launches still in the ledger, and those of them that keep a warm seat. */
  let standing = 0;
  let kept = 0;
  lock.throwIfAborted();
  for (const launch of line.standing === 0
    ? []
    : await store.standingWarm(backend.kind)) {
    let why: string | null;
    try {
      if (launch.asked) why = "it was asked before";
      else if (ctx.warmSeats !== null && kept >= seats) {
        why = "more stand than the warm seats";
      } else if (spec !== null && storedSpecOf(launch) !== spec) {
        why = "the settings it was started with changed";
      } else why = await whyGone(ctx, launch, roomShort);
    } catch (error) {
      lock.throwIfAborted();
      why = null;
      logger.error("Looking at a worker started ahead failed; left as is", {
        execution_id: launch.executionId,
        error,
      });
    }
    if (why === null) kept += 1;
    else if (await takeDown(ctx, launch, why)) continue;
    standing += 1;
  }
  if (line.shape === null || !line.lineDone || roomShort) return;
  for (; standing < seats; standing += 1) {
    await starts.room();
    if (starts.stopped) return;
    lock.throwIfAborted();
    const launch = await store.reserveWarm({
      ...line.shape,
      backend: backend.kind,
      now: now(),
      slotLimit: options.slotLimit,
      warmSeats: seats,
    });
    if (launch === null) return;
    starts.send(startWarm(ctx, launch));
  }
}

/**
 * Why no session can use the warm worker, or null while one can or will. One
 * the provider has no room for waits as a session's does, but asks nobody to
 * make room and goes once a session's launch waits too.
 */
async function whyGone(
  ctx: PassContext,
  launch: StandingWarmLaunch,
  roomShort: boolean,
): Promise<string | null> {
  const { backend, lock, logger, store } = ctx;
  const ref = warmRefOf(launch);
  if (launch.failed === "waiting") return null;
  if (launch.failed === "over") return "it failed, and its wait is over";
  if (!launch.claimable) return "its bootstrap credential ran out";
  const observed = await backend.inspect(warmResourceRefOf(launch));
  if (!observed.found) return "its resource is gone";
  if (observed.stale) return "it was started under older settings";
  if (observed.state === "terminated") {
    logger.warn("Worker started ahead exited with no session", {
      execution_id: launch.executionId,
      exit_code: observed.exitCode ?? null,
      log_tail: observed.logTail ?? null,
      termination_reason: observed.terminationReason ?? null,
    });
    await warmFailed(ctx, launch, "it exited with no session given");
    return null;
  }
  lock.throwIfAborted();
  if (observed.state === "pending" && observed.unschedulable !== undefined) {
    if (roomShort) return "a launch waits for room";
    await store.recordCapacityWait(ref, observed.unschedulable.message);
  } else if (launch.waitsForRoom) {
    await store.clearCapacityWait(ref);
  }
  return null;
}

/**
 * The failure takes its credential, so no session is given it, and the launch
 * keeps its warm seat for `WARM_RETRY_MS`; what it left is removed now.
 */
async function warmFailed(
  ctx: PassContext,
  launch: StoredWarmLaunch,
  error: string,
): Promise<void> {
  const { backend, lock, logger, store, summary } = ctx;
  const ref = warmRefOf(launch);
  lock.throwIfAborted();
  await store.recordLaunchFailure(ref, {
    error,
    expectedAttempts: 0,
    expectedCount: 0,
    quarantine: false,
    retryDelayMs: WARM_RETRY_MS,
  });
  summary.warmFailed.push(ref);
  logger.error("Worker started ahead failed; another is started later", {
    execution_id: launch.executionId,
    error,
    retry_in_ms: WARM_RETRY_MS,
  });
  await backend
    .terminate(warmResourceRefOf(launch), { waitForExit: false })
    .catch(() => {
      // Asked again when its wait is over.
    });
}

async function startWarm(
  ctx: PassContext,
  launch: StoredWarmLaunch,
): Promise<void> {
  const { backend, lock, logger, now, store, summary } = ctx;
  const ref = warmRefOf(launch);
  let ensured: EnsureExecutionResult | undefined;
  try {
    ensured = await backend.ensureWarm?.(ctx.warmIntentOf(launch));
  } catch (error) {
    lock.throwIfAborted();
    if (countsAsLaunchFailure(error)) {
      await warmFailed(ctx, launch, messageOf(error));
      return;
    }
    // Whether it was built is unknown: the next pass looks.
    logger.warn("Starting a worker ahead got no answer", {
      execution_id: launch.executionId,
      error,
    });
    return;
  }
  if (ensured === undefined) return;
  await store.recordObservation(ref, {
    found: true,
    observedAt: now(),
    providerRef: ensured.providerRef,
    state: ensured.state,
  });
  if (!isLaunched(ensured.state)) {
    await warmFailed(
      ctx,
      launch,
      `resource was ${ensured.state} right after launch`,
    );
    return;
  }
  summary.warmStarted.push(ref);
  logger.info("Worker started ahead of any session", {
    execution_id: launch.executionId,
    provider_ref: ensured.providerRef,
  });
}
