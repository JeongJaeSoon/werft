import type { ExecutionIncarnation } from "../workers/ports/worker-unit-of-work.ts";
import {
  LAUNCH_STARTS_AT_ONCE,
  type SchedulerLogger,
  type SchedulerOptions,
  type SchedulerRunSummary,
} from "./options.ts";
import type {
  ExecutionBackend,
  ExecutionObservation,
  ExecutionRef,
  LaunchIntent,
  ResourceRef,
  TerminateOptions,
  WarmLaunchIntent,
  WorkerLimits,
} from "./ports/execution-backend.ts";
import {
  ExecutionRoomError,
  LaunchOutcomeUnknownError,
  LaunchSpecMismatchError,
  launchSpecFingerprint,
} from "./ports/execution-backend.ts";
import type {
  ActiveExecution,
  SchedulerStore,
  StoredLaunchIntent,
} from "./ports/scheduler-store.ts";
import {
  bootGeneration,
  type StoredWarmLaunch,
} from "./ports/warm-launch-store.ts";

export { messageOf } from "@werft-ai/runtime-core";

/** What every step of one pass reads: its settings resolved, its lock. */
export type PassContext = {
  backend: ExecutionBackend;
  drainDeadlineMs: number;
  intentOf: (stored: StoredLaunchIntent, attempt: number) => LaunchIntent;
  warmIntentOf: (stored: StoredWarmLaunch) => WarmLaunchIntent;
  launchFailureLimit: number;
  /** Aborted once the pass lock is lost; see `PassLock`. */
  lock: AbortSignal;
  logger: SchedulerLogger;
  now: () => Date;
  options: SchedulerOptions;
  replacementLimit: number;
  /** The starts out at the provider, step 1's rebuilds and step 3's alike. */
  starts: PassStarts;
  stopDeadlineMs: number;
  store: SchedulerStore;
  summary: SchedulerRunSummary;
  /**
   * The workers this pass keeps started ahead of any session, as whole seats;
   * null when the read failed.
   */
  warmSeats: number | null;
  /**
   * The worker limits a launch reserved this pass is pinned to, read once
   * at its start; null when none are set or the read failed.
   */
  workerLimits: WorkerLimits | null;
  /** The read failed: nothing without limits of its own is built. */
  workerLimitsUnread: boolean;
  /**
   * The idle time a worker built this pass is started with, read once at
   * its start; null when none is set or the read failed.
   */
  workerIdleSec: number | null;
  /**
   * The worker idle time could not be read: no launch holds one of its own,
   * so nothing is built.
   */
  workerIdleUnread: boolean;
};

/**
 * A pass's starts at the provider, as many out at once as
 * LAUNCH_STARTS_AT_ONCE, so one that hangs holds up neither the rows nor the
 * line behind it. Each may hold a database client, so the scheduler's pool
 * is sized by the same number, whichever step sent them. Once one threw (the
 * lock lost, a write failed) none more goes out this pass.
 */
export class PassStarts {
  private readonly out = new Set<Promise<void>>();
  stopped = false;

  /** Returns once fewer than LAUNCH_STARTS_AT_ONCE are out. */
  async room(): Promise<void> {
    while (this.out.size >= LAUNCH_STARTS_AT_ONCE) await Promise.race(this.out);
  }

  /** The first answer of those out now, null when none is. */
  nextAnswer(): Promise<void> | null {
    return this.out.size === 0 ? null : Promise.race(this.out);
  }

  /** The sender reports what its start did; this only keeps count. */
  send(start: Promise<unknown>): void {
    const tracked: Promise<void> = start
      .then(
        () => undefined,
        () => {
          this.stopped = true;
        },
      )
      .finally(() => this.out.delete(tracked));
    this.out.add(tracked);
  }

  /** Returns once every start out has answered. */
  async settled(): Promise<void> {
    while (this.out.size > 0) await Promise.all(this.out);
  }
}

/** A step's view of the pass: of the store, only the calls it makes. */
export type PassWith<K extends keyof SchedulerStore> = Omit<
  PassContext,
  "store"
> & { store: Pick<SchedulerStore, K> };

/**
 * Building this launch waits for a pass that can read what it would start
 * with: the worker limits, when it has none of its own, and always the idle
 * time. A default nobody chose is never started.
 */
export function heldForLimits(
  ctx: Pick<PassContext, "workerLimitsUnread" | "workerIdleUnread">,
  stored: Pick<StoredLaunchIntent, "resources">,
): boolean {
  return (
    ctx.workerIdleUnread ||
    (ctx.workerLimitsUnread && stored.resources?.workerLimits === undefined)
  );
}

/** Only these states mean the launch took; anything else is a failure. */
export function isLaunched(state: ExecutionObservation["state"]): boolean {
  return state === "running" || state === "pending";
}

export function storedIntentOf(
  execution: ActiveExecution,
): StoredLaunchIntent | null {
  if (execution.operationId === null) return null;
  return {
    executionId: execution.executionId,
    generation: execution.generation,
    image: execution.image,
    operationId: execution.operationId,
    resources: execution.resources,
    ...(execution.runtime === undefined ? {} : { runtime: execution.runtime }),
    sessionId: execution.sessionId,
    ...(execution.warm ? { warm: true } : {}),
  };
}

/**
 * The spec a launch was reserved with, or null when none was stored. A launch
 * that stored its runtime carries it in the spec; one without keeps the spec
 * it was labelled with.
 */
export function storedSpecOf(
  stored: Pick<StoredLaunchIntent, "image" | "resources" | "runtime">,
): string | null {
  return stored.image === null || stored.resources === null
    ? null
    : launchSpecFingerprint(
        stored.image,
        stored.resources,
        stored.runtime ?? undefined,
      );
}

/**
 * The incarnation a pass saw go: the credential the resource was labelled
 * with. For a resource it did not see — or one from before the label — only
 * the row it read speaks, and the row names what a create meant to build
 * before anything is built: a worker that bound since may be bound to that,
 * so the claim the row showed is part of what was seen.
 */
export function seenIncarnation(
  execution: ActiveExecution,
  observed?: ExecutionObservation,
): ExecutionIncarnation {
  const label = observed?.credentialFingerprint;
  if (label != null) return { nonceFingerprint: label };
  return {
    claimed: execution.claimed,
    nonceFingerprint: execution.nonceFingerprint,
  };
}

/** The terminate option that pins a teardown to the resource inspected. */
export function pinnedTo(observed: ExecutionObservation): TerminateOptions {
  return observed.providerRef === null
    ? {}
    : { providerRef: observed.providerRef };
}

export function refOf(ref: ExecutionRef): ExecutionRef {
  return { executionId: ref.executionId, generation: ref.generation };
}

/** What the backend knows the launch's resource by; `refOf` is the rows'. */
export function resourceRefOf(
  execution: ResourceRef & { warm?: boolean },
): ResourceRef {
  return {
    executionId: execution.executionId,
    generation: bootGeneration(execution),
    ...(execution.docker === undefined ? {} : { docker: execution.docker }),
  };
}

export function keyOf(ref: ExecutionRef): string {
  return `${ref.executionId}#${ref.generation}`;
}

export function fieldsOf(ref: ExecutionRef) {
  return { execution_id: ref.executionId, generation: ref.generation };
}

export function unknownObservation(observedAt: Date): ExecutionObservation {
  return { found: false, observedAt, providerRef: null, state: "unknown" };
}

/**
 * A resource refused for another launch spec was found, or the provider had
 * no room to build one, so no create went out. Recorded as `unknown`, it
 * would read as a create the provider never answered, and the next pass
 * would count a failure once it found nothing.
 */
export function failedEnsureObservation(
  error: unknown,
  observedAt: Date,
): ExecutionObservation {
  return error instanceof LaunchSpecMismatchError ||
    error instanceof ExecutionRoomError
    ? { found: true, observedAt, providerRef: null, state: "pending" }
    : unknownObservation(observedAt);
}

/**
 * Whether an ensure that threw is this launch failing. A resource built from
 * another spec was found, not a launch that failed: the next pass replaces
 * it as a spec mismatch. A provider that did not answer may have created or
 * started the resource: the credential is kept and the next pass's inspect
 * adopts what landed or creates what did not.
 */
export function countsAsLaunchFailure(error: unknown): boolean {
  return !(
    error instanceof LaunchSpecMismatchError ||
    error instanceof LaunchOutcomeUnknownError
  );
}
