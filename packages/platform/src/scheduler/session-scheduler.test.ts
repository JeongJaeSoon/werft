import { describe, expect, test } from "bun:test";
import {
  parseSessionId,
  type SecurityLevel,
  WORKER_EXIT_LEASE_LOST,
} from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import type { ImageRuntime } from "@werft-ai/runtime-core";
import { logError } from "@werft-ai/system/log-record";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { InstallationConfigUnavailableError } from "../limits/installation-limits.ts";
import type {
  ExecutionIncarnation,
  LongWorkSettings,
} from "../workers/ports/worker-unit-of-work.ts";
import {
  hashWorkerToken,
  launchNonceFingerprint,
} from "../workers/worker-gateway.ts";
import {
  type OwnerFacts,
  ownerThreshold,
  planLaunches,
  SEAT_RULES,
} from "./launch-order.ts";
import { planRowOf, writeLaunchPlans } from "./launch-plans.ts";
import type { ProxyRefusal, TurnYieldSettings } from "./options.ts";
import type {
  EnsureExecutionResult,
  ExecutionBackend,
  ExecutionObservation,
  ExecutionRef,
  ExecutionResources,
  InstalledIsolation,
  LaunchCredentialState,
  LaunchIntent,
  ManagedExecution,
  ManagedWorkspace,
  NetworkReconcileResult,
  ResourceRef,
  TerminateExecutionResult,
  TerminateOptions,
  WorkerLimits,
  WorkspaceRemovalResult,
} from "./ports/execution-backend.ts";
import {
  assertRuntimeInstalled,
  ExecutionRoomError,
  LaunchOutcomeUnknownError,
  LaunchSpecMismatchError,
  launchSpecFingerprint,
} from "./ports/execution-backend.ts";
import type {
  ActiveExecution,
  BackgroundWaits,
  CapacityWait,
  HoldIncompatibleInput,
  IdleStopOutcome,
  LaunchFailureInput,
  LaunchFailureOutcome,
  LaunchPlanRecord,
  PendingWorkspaceReclaim,
  PersonWait,
  PersonWaits,
  ReplaceReason,
  ReserveLaunchInput,
  SchedulerDemand,
  SchedulerPassRecord,
  SchedulerStore,
  SeatHandoverOutcome,
  SlotTurn,
  StoredLaunchIntent,
  TurnYieldOutcome,
  WorkerImageRefusal,
  WorkspaceReclaimClaim,
  WorkspaceTtls,
} from "./ports/scheduler-store.ts";
import type { GiveWarmInput } from "./ports/warm-launch-store.ts";
import {
  DEFAULT_DETACHED_WORKSPACE_TTL_MS,
  DEFAULT_LAUNCH_FAILURE_LIMIT,
  DEFAULT_PAUSED_WORKSPACE_TTL_MS,
  DEFAULT_STOPPED_WORKSPACE_TTL_MS,
  DETACHED_RECLAIM_BATCH,
  DRAIN_FINALIZE_GRACE_MS,
  IDLE_BACKGROUND_WAIT_MS,
  LAUNCH_STARTS_AT_ONCE,
  launchRetryDelayMs,
  passFailed,
  type ReplacementDrainFacts,
  reclaimNetworks,
  reclaimWorkspaces,
  replacementWaits,
  runScheduler,
  type SchedulerLogger,
  type SchedulerRunSummary,
  uncoveredWaitMs,
} from "./session-scheduler.ts";
import type { PointerRuntime } from "./worker-images.ts";
import { chooseWorkerIsolation } from "./worker-isolation.ts";

const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 };
/** An installation with the standard runtime and no highest one. */
const INSTALLED: InstalledIsolation = { standard: true, highest: false };
const NONCE_TTL_MS = 10 * 60 * 1000;

/** What the registry computes from its column, and the label carries. */
function fingerprintOf(nonce: string | null | undefined): string | null {
  return nonce == null ? null : launchNonceFingerprint(hashWorkerToken(nonce));
}

/** A launch row: the slot it holds and the credential it has handed out. */
type Launch = ActiveExecution & {
  slotReleased: boolean;
  nonce: string | null;
  /** On the storage clock, once a drain was asked of its worker. */
  drainRequestedAt?: number;
  capacityWaitMessage?: string | null;
};

class MemoryStore implements SchedulerStore {
  readonly executions = new Map<string, Launch>();
  readonly unassigned = new Set<string>();
  readonly confirmedGone: string[] = [];
  locked = false;
  /** Aborting it models the lock connection dropping mid-pass. */
  lockLost = new AbortController();
  /** Models the store itself failing, distinct from one row's provider. */
  failList = false;
  private sequence = 0;
  /** Where the storage clock stands before a test moves it; fixed, so it only moves by `elapse`. */
  private readonly storageEpochMs = Date.now();
  clockOffsetMs = 0;
  /** Sessions a quarantine gave up on, with the error their input failed on. */
  readonly quarantined = new Map<string, string>();
  readonly launchFailures: Array<{ executionId: string } & LaunchFailureInput> =
    [];
  /** Sessions with a turn that has not ended, as a drain sees them. */
  readonly busySessions = new Set<string>();
  readonly pointers = new Map<
    string,
    { pointer: PointerRuntime; checkpointRevision: number }
  >();
  /** The runtime kind each session's spec pins; unset reads as none. */
  readonly runtimeKinds = new Map<string, string>();
  readonly refusals: WorkerImageRefusal[] = [];
  /** Sessions stopped before launch, with the detail they were held on. */
  readonly held = new Map<string, string>();
  readonly heldReasons = new Map<string, HoldIncompatibleInput["reason"]>();
  /** The runtime each reservation assumed, by session. */
  readonly reservedRuntimes = new Map<string, ImageRuntime | undefined>();
  /** The worker runtime every new reservation is made at, as an agent's level will choose it. */
  reserveAt: "highest" | undefined;

  async pointerRuntimeOf(sessionId: string) {
    return {
      ...(this.pointers.get(sessionId) ?? {
        pointer: { kind: "none" } as const,
        checkpointRevision: 0,
      }),
      runtimeKind: this.runtimeKinds.get(sessionId) ?? null,
    };
  }

  async awaitsTakeover() {
    return false;
  }

  async workerImageRefusals() {
    return [...this.refusals];
  }

  /** The open launch plan of each session, as the table keeps it. */
  readonly plans = new Map<string, LaunchPlanRecord>();
  /** Every plan written, in order, the replaced ones too. */
  readonly planLog: LaunchPlanRecord[] = [];
  /** The level of each session's agent; a session with none has no agent. */
  readonly agentLevels = new Map<string, SecurityLevel>();
  /** Lists no session to plan: a pass launches only what already has a plan. */
  planningOff = false;
  /** Models the store failing to list, or to write one session's plan. */
  planListFails = false;
  readonly planWriteFails = new Set<string>();

  private madeFor(
    plan: LaunchPlanRecord,
    installed: InstalledIsolation,
    sessionId: string,
  ): boolean {
    return (
      plan.agentLevel === (this.agentLevels.get(sessionId) ?? null) &&
      plan.installed.standard === installed.standard &&
      plan.installed.highest === installed.highest
    );
  }

  async sessionsToPlan({
    installed,
    limit,
  }: {
    installed: InstalledIsolation;
    limit: number;
  }) {
    if (this.planListFails) throw new Error("plans cannot be listed");
    if (this.planningOff) return [];
    const live = new Set(this.live().map((e) => e.sessionId));
    return [...this.unassigned]
      .filter((id) => {
        const open = this.plans.get(id);
        return (
          !live.has(id) &&
          (!open ||
            !this.madeFor(open, installed, id) ||
            (open.outcome === "hold" && installed.standard))
        );
      })
      .slice(0, limit)
      .map((sessionId) => ({
        sessionId,
        workspaceId: null,
        agentId: null,
        agentLevel: this.agentLevels.get(sessionId) ?? null,
      }));
  }

  async recordLaunchPlan(plan: LaunchPlanRecord) {
    if (this.planWriteFails.has(plan.sessionId)) {
      throw new Error("plan cannot be written");
    }
    const live = this.live().some((e) => e.sessionId === plan.sessionId);
    if (!this.unassigned.has(plan.sessionId) || live) return "skipped" as const;
    const open = this.plans.get(plan.sessionId);
    if (open && JSON.stringify(open) === JSON.stringify(plan)) {
      return "unchanged" as const;
    }
    // Kept by value: the installation a test edits later is not the one the
    // plan was made for.
    const kept = { ...plan, installed: { ...plan.installed } };
    this.plans.set(plan.sessionId, kept);
    this.planLog.push(kept);
    return "written" as const;
  }

  async holdIncompatibleBeforeLaunch(input: HoldIncompatibleInput) {
    if (!this.unassigned.has(input.sessionId)) return "stale" as const;
    this.unassigned.delete(input.sessionId);
    this.held.set(input.sessionId, input.detail);
    this.heldReasons.set(input.sessionId, input.reason);
    return "held" as const;
  }

  private storageNow(): number {
    return this.storageEpochMs + this.clockOffsetMs;
  }

  /** Moves the storage clock past every backoff recorded so far. */
  elapse(ms: number): void {
    this.clockOffsetMs += ms;
  }

  async acquirePassLock() {
    if (this.locked) return null;
    this.locked = true;
    this.lockLost = new AbortController();
    return {
      signal: this.lockLost.signal,
      release: async () => {
        this.locked = false;
      },
    };
  }

  loseLock(): void {
    this.lockLost.abort(new Error("Scheduler pass lock connection ended"));
  }

  /** Sessions whose turns ran past the long-session time. */
  readonly longSessions = new Set<string>();

  addUnassigned(count: number): string[] {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = crypto.randomUUID();
      this.unassigned.add(id);
      ids.push(id);
    }
    return ids;
  }

  seedActive(overrides: Partial<Launch> = {}): Launch {
    const sessionId = overrides.sessionId ?? crypto.randomUUID();
    const execution: Launch = {
      backend: "local_docker",
      claimed: false,
      desiredState: "running",
      docker: false,
      executionId: `exec-${++this.sequence}`,
      generation: 1,
      // A launch reserved before the spec was stored, unless a test says so.
      image: null,
      nonce: null,
      nonceExpiresAt: null,
      nonceExpired: false,
      nonceFingerprint: null,
      observedAt: null,
      observedState: "pending",
      operationId: crypto.randomUUID(),
      pendingReplacement: null,
      providerRef: null,
      replacementCount: 0,
      resources: null,
      launchAttempts: 0,
      launchFailureCount: 0,
      launchRetryAt: null,
      launchRetryDue: true,
      capacityWaitSince: null,
      afterRoomReturn: false,
      sessionId,
      slotReleased: false,
      ...overrides,
    };
    this.executions.set(execution.executionId, execution);
    return execution;
  }

  /** The ledger: a launch holds its slot until it is confirmed gone. */
  private live(): Launch[] {
    return [...this.executions.values()].filter((e) => !e.slotReleased);
  }

  /** The slot limit of each queue sample written, in order. */
  readonly queueSamples: number[] = [];

  async recordQueueSample(slotLimit: number): Promise<void> {
    this.queueSamples.push(slotLimit);
  }

  /** Each pass added to the metrics totals, in order. */
  readonly passes: SchedulerPassRecord[] = [];

  async recordPass(pass: SchedulerPassRecord): Promise<void> {
    this.passes.push(pass);
  }

  async inspectDemand({
    limit,
    excluding = [],
    personFirst,
  }: {
    limit: number;
    excluding?: readonly string[];
    personFirst?: number;
  }): Promise<SchedulerDemand> {
    this.personFirstReads.push(personFirst ?? 0);
    const liveSessions = new Set(this.live().map((e) => e.sessionId));
    // Each session its own owner, in line in the order it was added.
    const waiting = [...this.unassigned]
      .map((id, place) => ({
        sessionId: parseSessionId(id),
        owner: queueOwnerKeySchema.parse(`session:${id}`),
        source: queueSourceKeySchema.parse("chat"),
        since: new Date(place),
        releasedAt: null,
        waitedMs: this.waitedFor.get(id) ?? this.storageNow() - place,
        long: this.longSessions.has(id),
        ...(this.personSessions.has(id) ? { awaitedByPerson: true } : {}),
      }))
      .filter(
        ({ sessionId }) =>
          !liveSessions.has(sessionId) &&
          !excluding.includes(sessionId) &&
          this.plans.get(sessionId)?.outcome === "launch",
      );
    return {
      activeExecutionCount: this.live().length,
      waiting: limit > 0 ? waiting : [],
      owners: [],
      truncated: false,
      handedOver: this.handedOver,
      ...(this.warm === undefined ? {} : { warm: this.warm }),
      ...(this.entrusted === undefined ? {} : { entrusted: this.entrusted }),
    };
  }

  /** Warm seats the store could give; left out as a store that counts none. */
  warm: number | undefined;

  /** Sessions that just yielded, as the store counts them in the whole line. */
  entrusted: number | undefined;

  /** Waiting sessions a person waits on. */
  readonly personSessions = new Set<string>();
  /** Slots a seat handover gave back just now. */
  handedOver = 0;
  /** How long a session waited, where the place it was added in says too long. */
  readonly waitedFor = new Map<string, number>();
  /** The `personFirst` of each line read, in order: 0 when none asked. */
  readonly personFirstReads: number[] = [];

  async seatAskerInLine(): Promise<boolean> {
    return [...this.unassigned].some((id) => this.personSessions.has(id));
  }

  async reserveLaunch(
    input: ReserveLaunchInput,
  ): Promise<StoredLaunchIntent | null> {
    if (!this.unassigned.has(input.sessionId)) return null;
    if (this.live().some((e) => e.sessionId === input.sessionId)) return null;
    if (this.live().length >= input.slotLimit) return null;
    // A plan made for other inputs than the ones now, or one that holds,
    // reserves nothing; one that launches is used up by its launch.
    const plan = input.launchPlan ? this.plans.get(input.sessionId) : undefined;
    if (
      input.launchPlan &&
      (plan?.outcome !== "launch" ||
        !this.madeFor(plan, input.launchPlan.installed, input.sessionId))
    ) {
      return null;
    }
    this.plans.delete(input.sessionId);
    this.reservedRuntimes.set(input.sessionId, input.imageRuntime);
    const runtime = this.reserveAt ?? plan?.runtime ?? input.runtime;
    const generation =
      Math.max(
        0,
        ...[...this.executions.values()]
          .filter((e) => e.sessionId === input.sessionId)
          .map((e) => e.generation),
      ) + 1;
    const seeded = this.seedActive({
      backend: input.backend,
      generation,
      image: input.image,
      resources: input.resources,
      ...(runtime === undefined ? {} : { runtime }),
      sessionId: input.sessionId,
    });
    if (seeded.operationId === null) {
      throw new Error("seeded intent is complete");
    }
    return { ...seeded, operationId: seeded.operationId };
  }

  /** One of `warm`, to any session that could launch; no slot is asked for. */
  async giveWarm(input: GiveWarmInput): Promise<StoredLaunchIntent | null> {
    if (!this.warm) return null;
    const given = await this.reserveLaunch({
      ...input,
      slotLimit: Number.POSITIVE_INFINITY,
    });
    if (given !== null) this.warm -= 1;
    return given;
  }

  // Starting and retiring them is tested on the real store (`warm-pass.test.ts`
  // of the db package); here none stand.
  async reserveWarm() {
    return null;
  }

  async standingWarm() {
    return [];
  }

  async retireWarm() {
    return false;
  }

  async requestReplacement(
    ref: ExecutionRef,
    reason: ReplaceReason,
    expectedCount: number,
    expectedNonceFingerprint?: string | null,
  ): Promise<number | null> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.claimed ||
      row.slotReleased ||
      row.desiredState !== "running" ||
      row.replacementCount !== expectedCount ||
      (expectedNonceFingerprint !== undefined &&
        fingerprintOf(row.nonce) !== expectedNonceFingerprint)
    ) {
      return null;
    }
    row.pendingReplacement = reason;
    row.replacementCount += 1;
    // The door shuts with the record, as in the real store.
    row.nonce = null;
    return row.replacementCount;
  }

  async recordLaunchFailure(
    ref: ExecutionRef,
    input: LaunchFailureInput,
  ): Promise<LaunchFailureOutcome> {
    this.launchFailures.push({ executionId: ref.executionId, ...input });
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.claimed ||
      row.slotReleased ||
      row.desiredState !== "running" ||
      row.launchFailureCount !== input.expectedCount ||
      row.launchAttempts !== input.expectedAttempts ||
      (input.expectedNonceFingerprint !== undefined &&
        fingerprintOf(row.nonce) !== input.expectedNonceFingerprint)
    ) {
      return "stale";
    }
    row.launchFailureCount += 1;
    row.launchAttempts += 1;
    row.nonce = null;
    if (!input.quarantine) {
      row.launchRetryAt = new Date(this.storageNow() + input.retryDelayMs);
      return "backing_off";
    }
    row.launchRetryAt = null;
    row.pendingReplacement = null;
    row.desiredState = "terminated";
    this.unassigned.delete(row.sessionId);
    this.quarantined.set(row.sessionId, input.error);
    return "quarantined";
  }

  async beginLaunchAttempt(
    ref: ExecutionRef,
    expectedAttempts: number,
  ): Promise<number | null> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.slotReleased ||
      row.launchAttempts !== expectedAttempts
    ) {
      return null;
    }
    row.launchAttempts += 1;
    return row.launchAttempts;
  }

  async settleReplacement(
    ref: ExecutionRef,
    expectedCount: number,
  ): Promise<void> {
    const row = this.executions.get(ref.executionId);
    if (!row || row.generation !== ref.generation) return;
    if (row.replacementCount !== expectedCount) return;
    row.pendingReplacement = null;
  }

  async issueBootstrapNonce(
    ref: ExecutionRef,
    attempt?: number,
  ): Promise<string> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      (attempt !== undefined && row.launchAttempts !== attempt) ||
      row.claimed ||
      row.slotReleased ||
      row.desiredState !== "running" ||
      (row.launchRetryAt !== null &&
        row.launchRetryAt.getTime() > this.storageNow())
    ) {
      throw new Error(`no credential for ${ref.executionId}`);
    }
    row.nonce = `nonce-${crypto.randomUUID()}`;
    row.nonceExpiresAt = new Date(Date.now() + NONCE_TTL_MS);
    return row.nonce;
  }

  async revokeBootstrapNonce(ref: ExecutionRef): Promise<boolean> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.claimed ||
      row.slotReleased ||
      row.nonceExpiresAt === null ||
      row.nonceExpiresAt.getTime() > Date.now()
    ) {
      return false;
    }
    row.nonce = null;
    return true;
  }

  async recordCapacityWait(
    ref: ExecutionRef,
    message: string,
  ): Promise<CapacityWait | null> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.claimed ||
      row.slotReleased ||
      row.desiredState !== "running" ||
      row.nonce === null
    ) {
      return null;
    }
    const began = row.capacityWaitSince === null;
    const previousMessage = began ? null : (row.capacityWaitMessage ?? null);
    const now = this.storageNow();
    row.capacityWaitSince ??= new Date(now);
    row.capacityWaitMessage = message;
    row.nonceExpiresAt = new Date(
      Math.max(row.nonceExpiresAt?.getTime() ?? 0, now + NONCE_TTL_MS),
    );
    row.nonceExpired = false;
    return {
      since: row.capacityWaitSince,
      waitedMs: now - row.capacityWaitSince.getTime(),
      began,
      previousMessage,
    };
  }

  async recordRoomWait(
    ref: ExecutionRef,
    message: string,
  ): Promise<CapacityWait | null> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.claimed ||
      row.slotReleased ||
      row.desiredState !== "running"
    ) {
      return null;
    }
    const began = row.capacityWaitSince === null;
    const previousMessage = began ? null : (row.capacityWaitMessage ?? null);
    const now = this.storageNow();
    row.capacityWaitSince ??= new Date(now);
    row.capacityWaitMessage = message;
    return {
      since: row.capacityWaitSince,
      waitedMs: now - row.capacityWaitSince.getTime(),
      began,
      previousMessage,
    };
  }

  async returnSlotAfterRoomWait(
    ref: ExecutionRef,
    waitedAtLeastMs: number,
  ): Promise<boolean> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.claimed ||
      row.slotReleased ||
      row.desiredState !== "running" ||
      row.capacityWaitSince === null ||
      this.storageNow() - row.capacityWaitSince.getTime() < waitedAtLeastMs
    ) {
      return false;
    }
    row.desiredState = "terminated";
    row.nonce = null;
    row.capacityWaitSince = null;
    return true;
  }

  async clearCapacityWait(ref: ExecutionRef): Promise<number | null> {
    const row = this.executions.get(ref.executionId);
    if (!row || row.generation !== ref.generation) return null;
    if (row.capacityWaitSince === null) return null;
    const waited = this.storageNow() - row.capacityWaitSince.getTime();
    row.capacityWaitSince = null;
    row.capacityWaitMessage = null;
    return waited;
  }

  async bootstrapCredentialState(
    ref: ExecutionRef,
  ): Promise<LaunchCredentialState> {
    const row = this.executions.get(ref.executionId);
    if (!row || row.generation !== ref.generation || row.slotReleased) {
      throw new Error(`no launch for ${ref.executionId}`);
    }
    if (row.claimed) return { claimed: true };
    return { claimed: false, fingerprint: fingerprintOf(row.nonce) };
  }

  /** Confirmations refused because the launch had moved on. */
  readonly supersededConfirms: string[] = [];
  /** The end reason each confirmation was given, by execution. */
  readonly confirmEndReasons = new Map<string, string | undefined>();
  /** Every look at a gone execution, in order, with what the exit said. */
  readonly confirmLooks: [string, string | undefined][] = [];
  /** Executions whose worker gave its lease up and whose lease still runs. */
  readonly leasePending = new Set<string>();
  /** Executions whose worker's word was kept, in the order it was. */
  readonly leaseGivenUp: string[] = [];

  async recordLeaseGivenUp(ref: ExecutionRef): Promise<void> {
    this.leaseGivenUp.push(ref.executionId);
  }
  /** Runs as a confirmation reaches the store, before it is judged. */
  duringConfirm: ((executionId: string) => void) | null = null;

  async confirmExecutionGone(
    executionId: string,
    _now: Date,
    incarnation: ExecutionIncarnation | null,
    endReason?: string,
  ): Promise<"confirmed" | "deferred" | "superseded" | "lease_pending"> {
    this.duringConfirm?.(executionId);
    this.confirmEndReasons.set(executionId, endReason);
    this.confirmLooks.push([executionId, endReason]);
    const row = this.executions.get(executionId);
    if (
      incarnation !== null &&
      (!row ||
        fingerprintOf(row.nonce) !== incarnation.nonceFingerprint ||
        (incarnation.claimed !== undefined &&
          row.claimed !== incarnation.claimed))
    ) {
      this.supersededConfirms.push(executionId);
      return "superseded";
    }
    if (
      row &&
      row.pendingReplacement !== null &&
      !row.claimed &&
      row.desiredState !== "terminated"
    ) {
      return "deferred";
    }
    if (this.leasePending.has(executionId)) return "lease_pending";
    this.confirmedGone.push(executionId);
    if (!row) return "confirmed";
    row.slotReleased = true;
    row.observedState = "terminated";
    return "confirmed";
  }

  /** The wait each drain was asked with, by execution, the last one kept. */
  readonly drainWaits = new Map<string, number | null>();

  async requestDrain(
    ref: ExecutionRef,
    deadlineMs: number | null,
    uncoveredWaitMs: number | null = null,
  ) {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      row.slotReleased ||
      !row.claimed ||
      row.desiredState !== "running"
    ) {
      return null;
    }
    this.drainWaits.set(ref.executionId, uncoveredWaitMs);
    const busy = this.busySessions.has(row.sessionId);
    if (
      replacementWaits({
        asked: row.drainRequestedAt !== undefined,
        busy,
        uncovered: this.uncoveredSessions.has(row.sessionId),
        idleForMs: this.storageNow() - (this.idleSince.get(row.sessionId) ?? 0),
        waitMs: uncoveredWaitMs,
      })
    ) {
      return {
        awaitsCheckpoint: true,
        busy: false,
        overdue: false,
        requestedForMs: 0,
      };
    }
    row.drainRequestedAt ??= this.storageNow();
    return {
      awaitsCheckpoint: false,
      busy,
      overdue:
        deadlineMs !== null &&
        row.drainRequestedAt + deadlineMs <= this.storageNow(),
      requestedForMs: this.storageNow() - row.drainRequestedAt,
    };
  }

  /** When each session's worker went idle, on the storage clock; unset: 0. */
  readonly idleSince = new Map<string, number>();

  /** The session's last turn ended `idleForMs` ago, on the storage clock. */
  wentIdle(sessionId: string, idleForMs: number): void {
    this.idleSince.set(sessionId, this.storageNow() - idleForMs);
  }

  private claimedWorkers(backend: string): Launch[] {
    return [...this.executions.values()].filter(
      (row) =>
        row.backend === backend &&
        row.claimed &&
        !row.slotReleased &&
        row.desiredState === "running",
    );
  }

  async idleWorkers(backend: ExecutionBackend["kind"]) {
    const worker = (row: Launch) => ({
      executionId: row.executionId,
      generation: row.generation,
      image: row.image,
      sessionId: row.sessionId,
    });
    const rows = this.claimedWorkers(backend);
    return {
      idle: rows
        .filter(
          (row) =>
            row.drainRequestedAt === undefined &&
            !this.busySessions.has(row.sessionId) &&
            // It owes a checkpoint: no idle stop is asked of it.
            !this.backgroundSince.has(row.sessionId),
        )
        .map((row) => ({
          ...worker(row),
          idleSince: new Date(this.idleSince.get(row.sessionId) ?? 0),
        }))
        .sort((a, b) => a.idleSince.getTime() - b.idleSince.getTime()),
      stopping: rows
        .filter(
          (row) =>
            (row.drainRequestedAt !== undefined || this.handoverComing(row)) &&
            !this.busySessions.has(row.sessionId),
        )
        .map(worker),
    };
  }

  /** When each session's worker was left with background work, on the storage clock. */
  readonly backgroundSince = new Map<string, number>();
  /** Background workers told of a handover since their last turn that stayed. */
  readonly stayedSessions = new Set<string>();
  /**
   * Handovers asked and not taken back, by execution, with when each was
   * last heard of on the storage clock: told, or until then asked.
   */
  readonly handovers = new Map<string, { heardAt: number; told: boolean }>();
  /** What asking a worker to hand over answers; unset, `requested`. */
  readonly handoverOutcomes = new Map<string, SeatHandoverOutcome>();
  /** The executions a handover was asked of, in order, refused ones included. */
  readonly handoverAsks: string[] = [];

  /** The session's worker left background work running `idleForMs` ago. */
  leftBackground(sessionId: string, idleForMs: number): void {
    this.backgroundSince.set(sessionId, this.storageNow() - idleForMs);
  }

  /** A poll tells the execution's worker of a handover, just now. */
  handoverTold(executionId: string): void {
    this.handovers.set(executionId, {
      heardAt: this.storageNow(),
      told: true,
    });
  }

  private handoverComing(row: Launch): boolean {
    const asked = this.handovers.get(row.executionId);
    return (
      asked !== undefined &&
      this.storageNow() - asked.heardAt <= SEAT_RULES.handoverUntoldMs
    );
  }

  async backgroundWaits(
    backend: ExecutionBackend["kind"],
  ): Promise<BackgroundWaits> {
    const rows = this.claimedWorkers(backend);
    const worker = (row: Launch) => ({
      executionId: row.executionId,
      generation: row.generation,
      sessionId: parseSessionId(row.sessionId),
    });
    const leaving = (row: Launch) => row.drainRequestedAt !== undefined;
    return {
      workers: rows
        .filter(
          (row) =>
            this.backgroundSince.has(row.sessionId) &&
            !leaving(row) &&
            !this.handovers.has(row.executionId),
        )
        .map((row) => ({
          ...worker(row),
          idleForMs:
            this.storageNow() - (this.backgroundSince.get(row.sessionId) ?? 0),
          busy: this.busySessions.has(row.sessionId),
          stayed: this.stayedSessions.has(row.sessionId),
          unsaved: false,
        })),
      asked: rows.flatMap((row) => {
        const asked = this.handovers.get(row.executionId);
        if (asked === undefined || leaving(row)) return [];
        return [
          {
            ...worker(row),
            told: asked.told,
            heardForMs: this.storageNow() - asked.heardAt,
          },
        ];
      }),
      stopping: rows.filter(
        (row) => leaving(row) && !this.busySessions.has(row.sessionId),
      ).length,
    };
  }

  async requestSeatHandover(ref: ExecutionRef): Promise<SeatHandoverOutcome> {
    this.handoverAsks.push(ref.executionId);
    const outcome = this.handoverOutcomes.get(ref.executionId) ?? "requested";
    if (outcome === "requested") {
      this.handovers.set(ref.executionId, {
        heardAt: this.storageNow(),
        told: false,
      });
    }
    return outcome;
  }

  async withdrawSeatHandover(ref: ExecutionRef): Promise<boolean> {
    if (this.handovers.get(ref.executionId)?.told !== false) return false;
    return this.handovers.delete(ref.executionId);
  }

  /** Turns that run in held slots, as a test sets them. */
  slotTurns: SlotTurn[] = [];
  /** What asking a session's turn answers; unset, `requested`. */
  readonly yieldOutcomes = new Map<string, TurnYieldOutcome>();
  /** The `afterSec` each `runningTurns` was asked with. */
  readonly yieldAfterSecs: number[] = [];

  async runningTurns({ afterSec }: { afterSec: number }) {
    this.yieldAfterSecs.push(afterSec);
    return this.slotTurns.filter(
      (turn) => turn.asked || turn.ranMs >= afterSec * 1_000,
    );
  }

  async requestTurnYield(turn: SlotTurn): Promise<TurnYieldOutcome> {
    const outcome = this.yieldOutcomes.get(turn.sessionId) ?? "requested";
    if (outcome === "requested") turn.asked = true;
    return outcome;
  }

  async withdrawTurnYield(turn: SlotTurn) {
    if (!turn.asked) return false;
    turn.asked = false;
    return true;
  }

  /** Turns that hold a slot while they wait on a person, as a test sets them. */
  personWaiting: PersonWaits = { parking: 0, later: [] };
  /** Sessions whose park time moves no more (their worker put it off). */
  readonly parkUnmoved = new Set<string>();
  /** The sessions whose park was brought forward, in order. */
  readonly parksHastened: string[] = [];

  async personWaits() {
    return this.personWaiting;
  }

  async hastenPark(wait: PersonWait) {
    if (this.parkUnmoved.has(wait.sessionId)) return false;
    this.parksHastened.push(wait.sessionId);
    // Its park time is now: on its way back, as the next read finds it.
    this.personWaiting = {
      parking: this.personWaiting.parking + 1,
      later: this.personWaiting.later.filter(
        (later) => later.sessionId !== wait.sessionId,
      ),
    };
    return true;
  }

  /** Idle sessions whose checkpoint does not cover every turn they ran. */
  readonly uncoveredSessions = new Set<string>();

  async requestIdleStop(ref: ExecutionRef): Promise<IdleStopOutcome> {
    const row = this.executions.get(ref.executionId);
    if (
      !row ||
      row.generation !== ref.generation ||
      !this.claimedWorkers(row.backend).includes(row) ||
      row.drainRequestedAt !== undefined
    ) {
      return "moved_on";
    }
    if (this.busySessions.has(row.sessionId)) return "not_idle";
    if (this.uncoveredSessions.has(row.sessionId)) return "uncovered";
    row.drainRequestedAt = this.storageNow();
    return "requested";
  }

  /** Each read of one row's kill intent, by execution id, in order. */
  readonly desiredStateReads: string[] = [];

  async desiredStateOf(ref: ExecutionRef) {
    this.desiredStateReads.push(ref.executionId);
    const row = this.executions.get(ref.executionId);
    return row && row.generation === ref.generation ? row.desiredState : null;
  }

  /** Runs as the kill requests are read, after the pass's listing. */
  duringKillRequests: (() => void) | null = null;

  async listKillRequests(backend: ActiveExecution["backend"]) {
    this.duringKillRequests?.();
    return this.live()
      .filter((e) => e.backend === backend && e.desiredState === "terminated")
      .map(({ executionId, generation }) => ({ executionId, generation }));
  }

  /** Terminate receipts as the store would hold them: created_at only. */
  readonly terminateReceipts: { createdAt: Date; status: string }[] = [];

  async markOverdueTerminations({
    now,
    deadlineMs,
  }: {
    now: Date;
    deadlineMs: number;
  }) {
    let flipped = 0;
    for (const receipt of this.terminateReceipts) {
      if (
        receipt.status === "accepted" &&
        receipt.createdAt.getTime() <= now.getTime() - deadlineMs
      ) {
        receipt.status = "unknown";
        flipped += 1;
      }
    }
    return flipped;
  }

  async listActiveExecutions(backend: ActiveExecution["backend"]) {
    if (this.failList) throw new Error("database down");
    // Copies, like a query result: what the caller carries is a snapshot and
    // stays behind whatever the rows do while the pass runs.
    // The store, not the scheduler, judges expiry — on its own clock.
    return this.live()
      .filter((e) => e.backend === backend)
      .map((e) => ({
        ...e,
        launchRetryDue:
          e.launchRetryAt === null ||
          e.launchRetryAt.getTime() <= this.storageNow(),
        nonceExpired:
          e.nonceExpiresAt !== null && e.nonceExpiresAt.getTime() <= Date.now(),
        nonceFingerprint: fingerprintOf(e.nonce),
      }));
  }

  async filterKnown(refs: ExecutionRef[], backend: ActiveExecution["backend"]) {
    return refs.filter((ref) => {
      const row = this.executions.get(ref.executionId);
      return (
        row !== undefined &&
        row.backend === backend &&
        row.generation === ref.generation &&
        !row.slotReleased
      );
    });
  }

  /** Each write of one row's observation, by execution id, in order. */
  readonly observationWrites: string[] = [];

  async recordObservation(
    ref: ExecutionRef,
    observation: ExecutionObservation,
  ) {
    this.observationWrites.push(ref.executionId);
    const row = this.executions.get(ref.executionId);
    if (!row) throw new Error(`unknown execution ${ref.executionId}`);
    row.observedState = observation.state;
    row.observedAt = observation.observedAt;
    row.providerRef = observation.providerRef;
  }

  /** The execution ids of each write of launches still running, in order. */
  readonly stillRunningWrites: string[][] = [];

  async recordStillRunning(refs: ExecutionRef[], observedAt: Date) {
    this.stillRunningWrites.push(refs.map((ref) => ref.executionId));
    for (const ref of refs) {
      const row = this.executions.get(ref.executionId);
      if (
        row?.generation === ref.generation &&
        row.observedState === "running"
      ) {
        row.observedAt = observedAt;
      }
    }
  }

  /** Sessions whose workspace must survive; everything else is reclaimable. */
  readonly retainedSessions = new Set<string>();
  /** What GC asked about, in order, so the ordering can be asserted. */
  readonly retainedQueries: string[][] = [];
  failRetained = false;
  /** What each filter was asked with, for the TTLs it carried. */
  readonly retainedTtls: WorkspaceTtls[] = [];

  async filterRetainedSessions(
    sessionIds: string[],
    options: WorkspaceTtls,
  ): Promise<string[]> {
    this.retainedQueries.push([...sessionIds]);
    this.retainedTtls.push(options);
    if (this.failRetained) throw new Error("database down");
    return sessionIds.filter((id) => this.retainedSessions.has(id));
  }

  /**
   * The verdict a claim gets under the session lock, per session; absent is
   * a finished session, which needs no claim.
   */
  readonly claimVerdicts = new Map<string, "claimed" | "retained">();
  readonly pendingClaims = new Map<string, PendingWorkspaceReclaim>();
  readonly settledClaims: Array<{
    claimId: string;
    outcome: "removed" | "released";
  }> = [];
  failClaim = false;
  failFinish = false;
  /** What each claim was asked with, for the TTLs it carried. */
  readonly claimTtls: WorkspaceTtls[] = [];

  async claimWorkspaceReclaim(
    input: { sessionId: string; workspaceId: string } & WorkspaceTtls,
  ): Promise<WorkspaceReclaimClaim> {
    const { sessionId: _session, workspaceId: _workspace, ...ttls } = input;
    this.claimTtls.push(ttls);
    if (this.failClaim) throw new Error("database down");
    const verdict = this.claimVerdicts.get(input.sessionId);
    if (verdict === undefined) return { kind: "unclaimed" };
    if (verdict === "retained" || this.pendingClaims.has(input.sessionId)) {
      return { kind: "retained" };
    }
    const claimId = `claim-${crypto.randomUUID()}`;
    this.pendingClaims.set(input.sessionId, {
      claimId,
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
    });
    return { kind: "claimed", claimId };
  }

  async finishWorkspaceReclaim(input: {
    claimId: string;
    sessionId: string;
    outcome: "removed" | "released";
  }): Promise<void> {
    if (this.failFinish) throw new Error("database down");
    if (this.pendingClaims.get(input.sessionId)?.claimId !== input.claimId) {
      return;
    }
    this.pendingClaims.delete(input.sessionId);
    this.settledClaims.push({
      claimId: input.claimId,
      outcome: input.outcome,
    });
  }

  async listPendingWorkspaceReclaims(): Promise<PendingWorkspaceReclaim[]> {
    return [...this.pendingClaims.values()];
  }
}

type Container = {
  exited: boolean;
  generation: number;
  /** The provider's own id; each create gets a new one, like Docker. */
  id?: string;
  /** The `launchSpec` label; absent on one built without a stored spec. */
  launchSpec?: string;
  /**
   * What the resource was built with, exactly as an env var would be. Only
   * containers this backend created have one; a hand-seeded fixture stands
   * for a container that was already there.
   */
  nonce?: string;
  operationId: string;
  /** true models Docker `removing`: a teardown the daemon has not finished. */
  removing?: boolean;
  /** How an exited one ended; absent is a clean exit 0. */
  failure?: { exitCode: number; terminationReason: string; logTail: string };
  sessionId: string;
  /** false models Docker `created`: create succeeded, start never ran. */
  started?: boolean;
  /** What its env says the worker was started with. */
  workerLimits?: WorkerLimits | null;
};

/**
 * A worker traded the launch's nonce for a binding: from here on its exit is
 * an ordinary one. An exit before this is a failed launch attempt.
 */
function claimLaunchOf(store: MemoryStore, name: string): Launch {
  const row = store.executions.get(name.split("#")[0] ?? "");
  if (!row) throw new Error(`no launch for ${name}`);
  row.claimed = true;
  return row;
}

function nameOf(ref: ExecutionRef): string {
  return `${ref.executionId}#${ref.generation}`;
}

class FakeBackend implements ExecutionBackend {
  readonly kind = "local_docker" as const;
  /** Keyed like Docker names the containers: execution id plus generation. */
  readonly containers = new Map<string, Container>();
  readonly ensureCalls: LaunchIntent[] = [];
  readonly terminateCalls: ExecutionRef[] = [];
  readonly terminateOptions: TerminateOptions[] = [];
  readonly assertReplaceableCalls: LaunchIntent[] = [];
  /** What each configured reference pins to; a moved tag is a new entry. */
  readonly imageIds = new Map<string, string>();
  readonly resolveCalls: string[] = [];
  failResolveImage = false;
  failEnsureFor = new Set<string>();
  /** Whether the installation names a highest runtime, as the real backends read it. */
  highestInstalled = true;
  /** Session ids whose container dies right after start (bad image). */
  exitOnStartFor = new Set<string>();
  /** Session ids whose create is taken but whose start the daemon cannot show. */
  createPendingFor = new Set<string>();
  /** Session ids whose pending resource has no room, with the provider's words. */
  unschedulableFor = new Map<string, string>();
  /**
   * How many containers the host has room for, each with its own network:
   * one gone only once it is removed, as a network goes with its terminate.
   */
  roomLimit: number | undefined;
  /**
   * Session ids whose create gets no answer from the daemon: one that never
   * took, or one that did and was never started.
   */
  unansweredFor = new Map<string, "not_created" | "created">();
  /** Execution ids whose inspect throws (ownership conflict, stuck daemon call). */
  failInspectFor = new Set<string>();
  failTerminateFor = new Set<string>();
  /**
   * Containers whose worker is still draining its turn: a terminate that
   * does not wait for the exit finds them still there.
   */
  drainingFor = new Set<string>();
  /** Containers whose `stop` succeeds and whose `remove` then fails. */
  failRemoveFor = new Set<string>();
  /** Containers the provider reports as built on an older isolation contract. */
  staleFor = new Set<string>();
  /** Of those, the ones on this host's contract whose settings moved. */
  settingsOnlyFor = new Set<string>();
  networkMovedFor = new Set<string>();
  /** Session ids whose replacement the provider says it could not create. */
  refuseReplacementFor = new Set<string>();
  mismatchTerminateFor = new Set<string>();
  duringInspect: ((ref: ExecutionRef) => void) | null = null;
  /** Runs after the pass decided to terminate and before the fake does. */
  duringTerminate: ((ref: ExecutionRef) => void) | null = null;
  /**
   * Runs after the pinned id matched and before the stop and remove by that
   * id — the window the real backend has between its name lookup and the
   * calls. Docker answers a stop or remove of an id that is gone with 404,
   * which counts as done.
   */
  afterPinCheck: ((ref: ExecutionRef) => void) | null = null;
  private created = 0;
  /** Volume name -> the session label on it, null when it carries none. */
  readonly workspaces = new Map<string, string | null>();
  readonly workspacesInUse = new Set<string>();
  /** Listed creation times; a workspace not in here dates from the epoch. */
  readonly workspaceDates = new Map<string, Date>();
  /** Those a release with one fixed GC age made. */
  readonly ageFixed = new Set<string>();
  failListWorkspaces = false;
  failRemoveWorkspaceFor = new Set<string>();
  listWorkspaces?: () => Promise<ManagedWorkspace[]>;
  removeWorkspace?: (
    id: string,
    owner?: { sessionId: string },
  ) => Promise<WorkspaceRemovalResult>;
  reconcileNetworks?: () => Promise<NetworkReconcileResult>;

  /** `workspaceGc: false` is a backend that does not own its workspaces. */
  constructor(options: { workspaceGc?: boolean } = {}) {
    if (options.workspaceGc === false) return;
    this.listWorkspaces = async () => {
      if (this.failListWorkspaces) throw new Error("daemon unreachable");
      return [...this.workspaces.entries()].map(([id, sessionId]) => ({
        ageFixed: this.ageFixed.has(id),
        createdAt: this.workspaceDates.get(id) ?? new Date(0),
        id,
        sessionId,
      }));
    };
    this.removeWorkspace = async (id, owner) => {
      if (this.failRemoveWorkspaceFor.has(id)) {
        throw new Error("volume remove failed");
      }
      if (this.workspacesInUse.has(id)) return { outcome: "in_use" };
      if (!this.workspaces.has(id)) return { outcome: "absent" };
      if (owner && this.workspaces.get(id) !== owner.sessionId) {
        return { outcome: "not_ours" };
      }
      this.workspaces.delete(id);
      return { outcome: "removed" };
    };
  }

  capabilities() {
    return { suspend: false };
  }

  async resolveImage(reference: string): Promise<string> {
    this.resolveCalls.push(reference);
    if (this.failResolveImage) {
      throw new Error(`Image ${reference} is not on this daemon`);
    }
    return this.imageIds.get(reference) ?? `sha256:${reference}`;
  }

  duringEnsure?: (intent: LaunchIntent) => void;
  /** Awaited on the create path just before the credential is asked for. */
  beforeCreate?: (intent: LaunchIntent) => Promise<void>;

  async ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    this.ensureCalls.push(intent);
    this.duringEnsure?.(intent);
    if (this.failEnsureFor.has(intent.sessionId)) {
      throw new Error("docker unavailable");
    }
    assertRuntimeInstalled(intent, { highest: this.highestInstalled });
    const existing = this.containers.get(nameOf(intent));
    if (existing) {
      if (existing.operationId !== intent.operationId) {
        throw new Error("operation id mismatch");
      }
      // Refused, never removed, like the real backend.
      if (
        intent.launchSpec !== null &&
        existing.launchSpec !== undefined &&
        existing.launchSpec !== intent.launchSpec
      ) {
        throw new LaunchSpecMismatchError(intent, existing.launchSpec);
      }
      existing.started = true;
      return {
        created: false,
        providerRef: this.providerRefOf(nameOf(intent), existing),
        state: "running",
      };
    }
    // As the real backend: with room counted, one launch at a time goes
    // from the count to its network (here, its container) being there.
    if (this.roomLimit === undefined) return this.create(intent);
    const created = this.roomTurn.then(() => this.create(intent));
    this.roomTurn = created.catch(() => undefined);
    return created;
  }

  private roomTurn: Promise<unknown> = Promise.resolve();

  private async create(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    if (
      this.roomLimit !== undefined &&
      this.containers.size >= this.roomLimit
    ) {
      throw new ExecutionRoomError(
        intent,
        `${this.containers.size} worker networks, at the limit of ${this.roomLimit}`,
      );
    }
    const exited = this.exitOnStartFor.has(intent.sessionId);
    const pending = this.createPendingFor.has(intent.sessionId);
    await this.beforeCreate?.(intent);
    // A fresh container is built on the contract this backend speaks now.
    this.staleFor.delete(nameOf(intent));
    const container: Container = {
      exited,
      generation: intent.generation,
      id: `ctr-${intent.executionId}-${++this.created}`,
      ...(intent.launchSpec === null ? {} : { launchSpec: intent.launchSpec }),
      // Only the create path asks for one, like the real backend.
      nonce: await intent.issueBootstrapNonce(),
      operationId: intent.operationId,
      sessionId: intent.sessionId,
      ...(pending ? { started: false } : {}),
    };
    const unanswered = this.unansweredFor.get(intent.sessionId);
    const timedOut = new LaunchOutcomeUnknownError(intent, {
      cause: new Error("Docker API POST /containers/create timed out"),
    });
    if (unanswered === "not_created") throw timedOut;
    this.containers.set(nameOf(intent), container);
    if (unanswered === "created") {
      container.started = false;
      throw timedOut;
    }
    return {
      created: true,
      providerRef: this.providerRefOf(nameOf(intent), container),
      state: exited ? "terminated" : pending ? "pending" : "running",
    };
  }

  async assertReplaceable(intent: LaunchIntent): Promise<void> {
    this.assertReplaceableCalls.push(intent);
    if (this.refuseReplacementFor.has(intent.sessionId)) {
      throw new Error("Image worker:test is not on this daemon");
    }
  }

  /** Every inspect asked for, by name, in order. */
  readonly inspectCalls: string[] = [];
  /** What each inspect and terminate said of Docker, by name. */
  readonly dockerSaid: [string, boolean | undefined][] = [];

  async inspect({
    docker,
    ...ref
  }: ResourceRef): Promise<ExecutionObservation> {
    this.inspectCalls.push(nameOf(ref));
    this.dockerSaid.push([nameOf(ref), docker]);
    // The one place a pass is demonstrably out on the network, and so the
    // place a test can make the rows move underneath it.
    this.duringInspect?.(ref);
    if (this.failInspectFor.has(ref.executionId)) {
      throw new Error("ownership conflict");
    }
    const container = this.containers.get(nameOf(ref));
    if (!container) {
      return {
        found: false,
        observedAt: new Date(),
        providerRef: null,
        state: "unknown",
      };
    }
    return {
      ...(container.exited ? (container.failure ?? { exitCode: 0 }) : {}),
      ...(this.staleFor.has(nameOf(ref)) ? { stale: true } : {}),
      ...(this.settingsOnlyFor.has(nameOf(ref)) ? { settingsOnly: true } : {}),
      ...(this.networkMovedFor.has(nameOf(ref)) ? { networkMoved: true } : {}),
      // Labelled the way the real backend labels: from the nonce it was
      // created with, and nothing on a hand-seeded container.
      credentialFingerprint: fingerprintOf(container.nonce),
      found: true,
      launchSpec: container.launchSpec ?? null,
      observedAt: new Date(),
      providerRef: this.providerRefOf(nameOf(ref), container),
      state: this.stateOf(container),
      ...(container.workerLimits === undefined
        ? {}
        : { workerLimits: container.workerLimits }),
      ...(container.started === false &&
      this.unschedulableFor.has(container.sessionId)
        ? {
            unschedulable: {
              message: this.unschedulableFor.get(container.sessionId) ?? "",
            },
          }
        : {}),
    };
  }

  /** How many listings were asked for; a pass asks one for each of its two steps. */
  listCalls = 0;
  /** The next listing throws, and the one after answers again. */
  failNextList = false;
  /** Listed a second time under the same name, as no real provider should. */
  listedTwice = new Set<string>();

  async listManaged(): Promise<ManagedExecution[]> {
    this.listCalls += 1;
    if (this.failNextList) {
      this.failNextList = false;
      throw new Error("daemon unreachable");
    }
    return [...this.containers.entries()].flatMap(([name, c]) => {
      const listed: ManagedExecution = {
        current: !this.staleFor.has(name),
        executionId: name.split("#")[0] ?? name,
        generation: c.generation,
        providerRef: this.providerRefOf(name, c),
        sessionId: c.sessionId,
        state: this.stateOf(c),
      };
      return this.listedTwice.has(name) ? [listed, listed] : [listed];
    });
  }

  /** One state for a listing and an inspect, as one provider reports it. */
  private stateOf(container: Container): ManagedExecution["state"] {
    return container.exited
      ? "terminated"
      : container.removing
        ? "terminating"
        : container.started === false
          ? "pending"
          : "running";
  }

  /** Hand-seeded containers have no id; they are named like before. */
  private providerRefOf(name: string, container: Container): string {
    return container.id ?? `ctr-${name.split("#")[0] ?? name}`;
  }

  async terminate(
    { docker, ...ref }: ResourceRef,
    options: TerminateOptions = {},
  ): Promise<TerminateExecutionResult> {
    this.terminateCalls.push(ref);
    this.dockerSaid.push([nameOf(ref), docker]);
    this.terminateOptions.push(options);
    if (this.failTerminateFor.has(nameOf(ref))) {
      throw new Error("docker stop failed");
    }
    this.duringTerminate?.(ref);
    const pinned = this.containers.get(nameOf(ref));
    if (
      pinned &&
      options.providerRef !== undefined &&
      this.providerRefOf(nameOf(ref), pinned) !== options.providerRef
    ) {
      return {
        foundProviderRef: this.providerRefOf(nameOf(ref), pinned),
        outcome: "provider_mismatch",
      };
    }
    if (pinned && options.providerRef !== undefined && this.afterPinCheck) {
      this.afterPinCheck(ref);
      const now = this.containers.get(nameOf(ref));
      if (
        !now ||
        this.providerRefOf(nameOf(ref), now) !== options.providerRef
      ) {
        return { outcome: "terminated", providerRef: options.providerRef };
      }
    }
    const stopped = this.containers.get(nameOf(ref));
    if (stopped && this.failRemoveFor.has(nameOf(ref))) {
      // Half a teardown: the container is exited and still there.
      stopped.exited = true;
      throw new Error("docker rm failed");
    }
    if (this.mismatchTerminateFor.has(nameOf(ref))) {
      return { foundGeneration: 99, outcome: "generation_mismatch" };
    }
    const container = this.containers.get(nameOf(ref));
    if (!container) {
      const other = [...this.containers.entries()].find(([name]) =>
        name.startsWith(`${ref.executionId}#`),
      );
      return other
        ? {
            foundGeneration: other[1].generation,
            outcome: "generation_mismatch",
          }
        : { outcome: "absent" };
    }
    if (options.waitForExit === false && this.drainingFor.has(nameOf(ref))) {
      return {
        outcome: "stopping",
        providerRef: this.providerRefOf(nameOf(ref), container),
      };
    }
    this.containers.delete(nameOf(ref));
    return { outcome: "terminated", providerRef: `ctr-${nameOf(ref)}` };
  }
}

function recordingLogger() {
  const records: Array<{ level: string; message: string; fields?: unknown }> =
    [];
  const logger: SchedulerLogger = {
    error: (message, fields) =>
      records.push({ level: "error", message, fields }),
    info: (message, fields) => records.push({ level: "info", message, fields }),
    warn: (message, fields) => records.push({ level: "warn", message, fields }),
  };
  return { logger, records };
}

function harness(
  slotLimit = 10,
  options: {
    drainDeadlineMs?: number;
    engineOfKind?: (kind: string) => string | undefined;
    imageRuntime?: ImageRuntime;
    installedIsolation?: InstalledIsolation;
    longWork?: () => Promise<LongWorkSettings>;
    now?: () => Date;
    olderImages?: { image: string; runtime: ImageRuntime }[];
    passIntervalMs?: number;
    ownerSharePercent?: number;
    proxyRefusalNotice?: (refusal: ProxyRefusal) => string;
    resources?: ExecutionResources;
    retractedImages?: { image: string; runtime: ImageRuntime }[];
    stop?: AbortSignal;
    stopDeadlineMs?: number;
    turnYield?: () => Promise<TurnYieldSettings>;
    workerLimits?: () => Promise<WorkerLimits>;
    workerIdleSec?: () => Promise<number>;
    workspaceGc?: boolean;
    workspaceGcMinAgeSec?: number;
    workspaceGcSetAgeSec?: () => Promise<number | null>;
    workspaceTtls?: () => Promise<WorkspaceTtls>;
  } = {},
) {
  const store = new MemoryStore();
  const backend = new FakeBackend(options);
  // Read by each pass as it runs, so a test can install a runtime between two.
  const installed = { ...(options.installedIsolation ?? INSTALLED) };
  const { logger, records } = recordingLogger();
  const minAge = {
    ...(options.workspaceGcMinAgeSec === undefined
      ? {}
      : { workspaceGcMinAgeSec: options.workspaceGcMinAgeSec }),
    ...(options.workspaceGcSetAgeSec === undefined
      ? {}
      : { workspaceGcSetAgeSec: options.workspaceGcSetAgeSec }),
  };
  const run = () =>
    runScheduler({
      backend,
      image: "worker:test",
      installedIsolation: installed,
      logger,
      resources: options.resources ?? RESOURCES,
      ...(options.workerLimits === undefined
        ? {}
        : { workerLimits: options.workerLimits }),
      ...(options.workerIdleSec === undefined
        ? {}
        : { workerIdleSec: options.workerIdleSec }),
      slotLimit,
      ...minAge,
      ...(options.workspaceTtls === undefined
        ? {}
        : { workspaceTtls: options.workspaceTtls }),
      ...(options.stop === undefined ? {} : { stop: options.stop }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.passIntervalMs === undefined
        ? {}
        : { passIntervalMs: options.passIntervalMs }),
      ...(options.imageRuntime === undefined
        ? {}
        : { imageRuntime: options.imageRuntime }),
      ...(options.olderImages === undefined
        ? {}
        : { olderImages: options.olderImages }),
      ...(options.retractedImages === undefined
        ? {}
        : { retractedImages: options.retractedImages }),
      ...(options.engineOfKind === undefined
        ? {}
        : { engineOfKind: options.engineOfKind }),
      ...(options.drainDeadlineMs === undefined
        ? {}
        : { drainDeadlineMs: options.drainDeadlineMs }),
      ...(options.stopDeadlineMs === undefined
        ? {}
        : { stopDeadlineMs: options.stopDeadlineMs }),
      ...(options.proxyRefusalNotice === undefined
        ? {}
        : { proxyRefusalNotice: options.proxyRefusalNotice }),
      ...(options.ownerSharePercent === undefined
        ? {}
        : { ownerSharePercent: options.ownerSharePercent }),
      ...(options.longWork === undefined ? {} : { longWork: options.longWork }),
      ...(options.turnYield === undefined
        ? {}
        : { turnYield: options.turnYield }),
      store,
    });
  const reclaim = () =>
    reclaimWorkspaces({
      backend,
      logger,
      store,
      ...minAge,
      ...(options.workspaceTtls === undefined
        ? {}
        : { workspaceTtls: options.workspaceTtls }),
    });
  return { backend, installed, logger, reclaim, records, run, store };
}

/**
 * The line read with each waiting session's owner running `running` of it
 * elsewhere, and `others` as they are given.
 */
function ownersRunning(
  h: ReturnType<typeof harness>,
  running: (sessionId: string) => number,
  others: OwnerFacts[] = [],
) {
  const inspect = h.store.inspectDemand.bind(h.store);
  h.store.inspectDemand = async (input) => {
    const demand = await inspect(input);
    return {
      ...demand,
      owners: [
        ...demand.waiting.map((session) => ({
          owner: session.owner,
          running: running(session.sessionId),
          releasedAt: null,
          lastSource: null,
        })),
        ...others,
      ],
    };
  };
}

/** A summary with the sessions it planned for told by how many, not by name. */
const withPlansCounted = (summary: SchedulerRunSummary) => ({
  ...summary,
  launchPlansHeld: summary.launchPlansHeld.length,
  launchPlansWritten: summary.launchPlansWritten.length,
});

/** The sessions the pass's launches are for. */
const launchedSessions = (
  h: ReturnType<typeof harness>,
  launched: readonly ExecutionRef[],
) => launched.map((ref) => h.store.executions.get(ref.executionId)?.sessionId);

describe("worker image per session", () => {
  const current: ImageRuntime = {
    engine: "claude",
    sdkVersion: "0.3.280",
    cliVersion: "2.1.280",
    profileDigestScheme: 1,
  };
  const previous: ImageRuntime = {
    ...current,
    sdkVersion: "0.3.270",
    cliVersion: "2.1.270",
  };
  const twoImages = {
    imageRuntime: current,
    olderImages: [{ image: "worker:previous", runtime: previous }],
  };
  const launchedImageOf = (store: MemoryStore, sessionId: string) =>
    [...store.executions.values()].find((e) => e.sessionId === sessionId)
      ?.image;

  test("old checkpoints resume on the previous image; new sessions, ones with no checkpoint and unrecorded pointers on the current one", async () => {
    const { run, store } = harness(10, twoImages);
    const [sealedOld, sealedNew, fresh, unrecorded] = store.addUnassigned(4);
    store.pointers.set(sealedOld as string, {
      pointer: { kind: "recorded", runtime: previous },
      checkpointRevision: 3,
    });
    store.pointers.set(sealedNew as string, {
      pointer: { kind: "recorded", runtime: current },
      checkpointRevision: 1,
    });
    store.pointers.set(unrecorded as string, {
      pointer: { kind: "unrecorded" },
      checkpointRevision: 2,
    });
    const summary = await run();
    expect(summary.launched).toHaveLength(4);
    expect(launchedImageOf(store, sealedOld as string)).toBe(
      "sha256:worker:previous",
    );
    expect(store.reservedRuntimes.get(sealedOld as string)).toEqual(previous);
    for (const id of [sealedNew, fresh, unrecorded]) {
      expect(launchedImageOf(store, id as string)).toBe("sha256:worker:test");
      expect(store.reservedRuntimes.get(id as string)).toEqual(current);
    }
  });

  test("without a previous image, a session sealed on it is stopped before launch", async () => {
    const { backend, run, store } = harness(10, { imageRuntime: current });
    const [sealedOld] = store.addUnassigned(1);
    store.pointers.set(sealedOld as string, {
      pointer: { kind: "recorded", runtime: previous },
      checkpointRevision: 3,
    });
    const summary = await run();
    expect(summary.launched).toHaveLength(0);
    expect(summary.heldIncompatible).toEqual([sealedOld as string]);
    expect(backend.containers.size).toBe(0);
    expect(store.held.get(sealedOld as string)).toContain("sdk 0.3.270");
  });

  describe("by the session's engine", () => {
    const codex: ImageRuntime = {
      ...current,
      engine: "codex",
      sdkVersion: "0.9.0",
      cliVersion: "0.9.0",
    };
    const engineOfKind = (kind: string) =>
      ({ claude_agent_sdk: "claude", codex_app_server: "codex" })[kind];
    const on = (store: MemoryStore, kind: string) => {
      const [id] = store.addUnassigned(1);
      store.runtimeKinds.set(id as string, kind);
      return id as string;
    };

    test("each session launches on its own engine's image, whichever is newest", async () => {
      const { run, store } = harness(10, {
        engineOfKind,
        imageRuntime: codex,
        olderImages: [{ image: "worker:claude", runtime: current }],
      });
      const codexSession = on(store, "codex_app_server");
      const claudeSession = on(store, "claude_agent_sdk");
      const summary = await run();
      expect(summary.launched).toHaveLength(2);
      expect(launchedImageOf(store, codexSession)).toBe("sha256:worker:test");
      expect(store.reservedRuntimes.get(codexSession)).toEqual(codex);
      // A single-image host switched from claude to codex keeps launching
      // its claude sessions on the previous image, checkpoint or not.
      expect(launchedImageOf(store, claudeSession)).toBe(
        "sha256:worker:claude",
      );
      expect(store.reservedRuntimes.get(claudeSession)).toEqual(current);
    });

    test("a session no image runs waits without a slot or a hold, and the next in line launches", async () => {
      const { backend, run, store } = harness(1, {
        engineOfKind,
        imageRuntime: current,
      });
      const codexSession = on(store, "codex_app_server");
      const unknown = on(store, "other_runtime");
      const unnamed = store.addUnassigned(1)[0] as string;
      const claudeSession = on(store, "claude_agent_sdk");
      store.pointers.set(unknown, {
        pointer: { kind: "unrecorded" },
        checkpointRevision: 2,
      });
      const summary = await run();
      expect(summary.waitingForEngine).toEqual([
        codexSession,
        unknown,
        unnamed,
      ]);
      expect(summary.heldIncompatible).toEqual([]);
      expect(store.held.size).toBe(0);
      expect(summary.launched).toHaveLength(1);
      expect(launchedImageOf(store, claudeSession)).toBe("sha256:worker:test");
      expect(backend.containers.size).toBe(1);
    });

    test("a checkpoint whose engine no image runs is stopped before launch", async () => {
      const { run, store } = harness(10, {
        engineOfKind,
        imageRuntime: current,
      });
      const sealed = on(store, "codex_app_server");
      store.pointers.set(sealed, {
        pointer: { kind: "recorded", runtime: codex },
        checkpointRevision: 4,
      });
      const summary = await run();
      expect(summary.heldIncompatible).toEqual([sealed]);
      expect(summary.waitingForEngine).toEqual([]);
      expect(store.held.get(sealed)).toContain(
        "no configured worker image runs the codex engine",
      );
    });

    // An upgrade check passes with no codex slot holder; a launch reserved
    // before the rollout drops codex can still be left behind by it.
    test("an unclaimed launch whose engine an upgrade dropped is given back, waits without a slot, and launches when its engine returns", async () => {
      const options: Parameters<typeof harness>[1] = {
        engineOfKind,
        imageRuntime: current,
        olderImages: [{ image: "worker:codex", runtime: codex }],
      };
      const { backend, run, store } = harness(10, options);
      const codexSession = on(store, "codex_app_server");
      await run();
      expect(launchedImageOf(store, codexSession)).toBe("sha256:worker:codex");
      const [intent] = backend.ensureCalls;
      if (!intent) throw new Error("no intent");
      const ref = {
        executionId: intent.executionId,
        generation: intent.generation,
      };
      const claudeSession = on(store, "claude_agent_sdk");
      options.olderImages = [];
      // Its worker found no session to claim and exited, on a launch one
      // failure short of quarantine.
      const row = store.executions.get(ref.executionId);
      if (!row) throw new Error("no row");
      row.launchFailureCount = 4;
      for (const container of backend.containers.values()) {
        container.exited = true;
      }
      const ensured = backend.ensureCalls.length;
      const dropped = await run();
      // Counted as the dropped engine it is, not as a retracted image.
      expect(dropped.launchesEngineDropped).toEqual([ref]);
      expect(dropped.launchesRetracted).toEqual([]);
      expect(dropped.launchesQuarantined).toEqual([]);
      expect(dropped.failedLaunches).toEqual([]);
      expect(row.launchFailureCount).toBe(4);
      expect(dropped.reensured).toEqual([]);
      expect(
        backend.ensureCalls
          .slice(ensured)
          .every((call) => call.image !== "sha256:worker:codex"),
      ).toBe(true);
      const waiting = await run();
      expect(waiting.waitingForEngine).toEqual([codexSession]);
      expect(launchedImageOf(store, claudeSession)).toBe("sha256:worker:test");
      expect(store.held.size).toBe(0);

      options.olderImages = [{ image: "worker:codex", runtime: codex }];
      const restored = await run();
      expect(restored.waitingForEngine).toEqual([]);
      expect(
        [...store.executions.values()]
          .filter((e) => e.sessionId === codexSession)
          .map((e) => e.image),
      ).toEqual(["sha256:worker:codex", "sha256:worker:codex"]);
    });

    test("a give-back the host stopped between its teardown and its rebuild is finished on the next pass, still not counted", async () => {
      const options: Parameters<typeof harness>[1] = {
        engineOfKind,
        imageRuntime: current,
        olderImages: [{ image: "worker:codex", runtime: codex }],
      };
      const { backend, run, store } = harness(10, options);
      const codexSession = on(store, "codex_app_server");
      await run();
      const row = [...store.executions.values()].find(
        (e) => e.sessionId === codexSession,
      );
      if (!row) throw new Error("no row");
      options.olderImages = [];
      // Torn down and recorded unknown; the host stopped before the rebuild.
      row.launchFailureCount = 4;
      row.observedState = "unknown";
      backend.containers.clear();
      const resumed = await run();
      expect(resumed.launchesEngineDropped).toHaveLength(1);
      expect(resumed.launchesRetracted).toEqual([]);
      expect(resumed.launchesQuarantined).toEqual([]);
      expect(row.launchFailureCount).toBe(4);
      expect((await run()).waitingForEngine).toEqual([codexSession]);
    });
  });

  describe("retracted images", () => {
    const sealedOn = (store: MemoryStore, runtime: ImageRuntime) => {
      const [id] = store.addUnassigned(1);
      store.pointers.set(id as string, {
        pointer: { kind: "recorded", runtime },
        checkpointRevision: 3,
      });
      return id as string;
    };

    test("a session sealed only on a retracted image stops as runtime_retired; the others launch", async () => {
      const { backend, run, store } = harness(10, {
        imageRuntime: current,
        retractedImages: [{ image: "worker:previous", runtime: previous }],
      });
      const sealedOld = sealedOn(store, previous);
      const [fresh] = store.addUnassigned(1);
      const summary = await run();
      expect(summary.heldRetired).toEqual([sealedOld]);
      expect(summary.heldIncompatible).toEqual([]);
      expect(store.heldReasons.get(sealedOld)).toBe("runtime_retired");
      expect(store.held.get(sealedOld)).toContain(
        "only a retracted worker image restores it",
      );
      expect(launchedImageOf(store, fresh as string)).toBe(
        "sha256:worker:test",
      );
      expect([...backend.containers.keys()]).toHaveLength(1);
    });

    test("a rebuild of the retracted combination takes its sessions", async () => {
      const { run, store } = harness(10, {
        imageRuntime: current,
        olderImages: [{ image: "worker:fixed", runtime: previous }],
        retractedImages: [{ image: "worker:previous", runtime: previous }],
      });
      const sealedOld = sealedOn(store, previous);
      const summary = await run();
      expect(summary.heldRetired).toEqual([]);
      expect(launchedImageOf(store, sealedOld)).toBe("sha256:worker:fixed");
      expect(store.reservedRuntimes.get(sealedOld)).toEqual(previous);
    });

    const reservedWith = (store: MemoryStore) => {
      const inputs: ReserveLaunchInput[] = [];
      const reserve = store.reserveLaunch.bind(store);
      store.reserveLaunch = async (input) => {
        inputs.push(input);
        return reserve(input);
      };
      return inputs;
    };

    test("a retracted image is never pinned, so one gone from the registry stops nothing", async () => {
      const { backend, run, store } = harness(10, {
        imageRuntime: current,
        olderImages: [{ image: "worker:previous", runtime: previous }],
        retractedImages: [{ image: "worker:previous", runtime: previous }],
      });
      const resolve = backend.resolveImage.bind(backend);
      backend.resolveImage = async (image: string) => {
        if (image === "worker:previous") throw new Error("manifest unknown");
        return resolve(image);
      };
      const inputs = reservedWith(store);
      const [fresh] = store.addUnassigned(1);
      const summary = await run();
      expect(summary.imageUnresolved).toBe(false);
      expect(launchedImageOf(store, fresh as string)).toBe(
        "sha256:worker:test",
      );
      // Judged as configured only: an id it may have been pinned to is unknown.
      expect(inputs.map((input) => input.retractedImages)).toEqual([
        ["worker:previous"],
      ]);
    });

    test("a reservation is told the retracted images as configured and as pinned, and nothing when none is retracted", async () => {
      const retracting = harness(10, {
        imageRuntime: current,
        olderImages: [{ image: "worker:fixed", runtime: previous }],
        retractedImages: [{ image: "worker:previous", runtime: previous }],
      });
      const told = reservedWith(retracting.store);
      retracting.store.addUnassigned(2);
      await retracting.run();
      expect(told.map((input) => input.retractedImages)).toEqual([
        ["worker:previous", "sha256:worker:previous"],
        ["worker:previous", "sha256:worker:previous"],
      ]);

      const plain = harness(10, {
        imageRuntime: current,
        olderImages: [{ image: "worker:previous", runtime: previous }],
      });
      const untold = reservedWith(plain.store);
      plain.store.addUnassigned(1);
      await plain.run();
      expect(untold).toHaveLength(1);
      expect(untold[0]).not.toHaveProperty("retractedImages");
    });

    describe("a launch on an image retracted since it was reserved", () => {
      const imagesOf = (store: MemoryStore, sessionId: string) =>
        [...store.executions.values()]
          .filter((e) => e.sessionId === sessionId)
          .map((e) => e.image);
      const reservedOnPrevious = async () => {
        const options: Parameters<typeof harness>[1] = {
          imageRuntime: current,
          olderImages: [{ image: "worker:previous", runtime: previous }],
        };
        const h = harness(10, options);
        const sealed = sealedOn(h.store, previous);
        await h.run();
        expect(imagesOf(h.store, sealed)).toEqual(["sha256:worker:previous"]);
        const [intent] = h.backend.ensureCalls;
        if (!intent) throw new Error("no intent");
        // The release that retracts it lists a fixed build of the same combination.
        options.olderImages = [{ image: "worker:fixed", runtime: previous }];
        options.retractedImages = [
          { image: "worker:previous", runtime: previous },
        ];
        return {
          ...h,
          options,
          sealed,
          ref: {
            executionId: intent.executionId,
            generation: intent.generation,
          },
        };
      };

      test("is given back, not built again, and its session moves to the fix", async () => {
        const { backend, records, run, sealed, ref, store } =
          await reservedOnPrevious();
        const ensured = backend.ensureCalls.length;
        backend.containers.clear();
        const summary = await run();
        expect(summary.launchesRetracted).toEqual([ref]);
        expect(summary.reensured).toEqual([]);
        expect(
          backend.ensureCalls
            .slice(ensured)
            .every((call) => call.image !== "sha256:worker:previous"),
        ).toBe(true);
        expect(
          records.some((r) =>
            r.message.includes("worker image is retracted; given back unbuilt"),
          ),
        ).toBe(true);
        await run();
        expect(imagesOf(store, sealed)).toEqual([
          "sha256:worker:previous",
          "sha256:worker:fixed",
        ]);
      });

      test("unclaimed and still up, it is torn down and given back unbuilt", async () => {
        const { backend, run, sealed, ref, store } = await reservedOnPrevious();
        const ensured = backend.ensureCalls.length;
        const terminated = backend.terminateCalls.length;
        const summary = await run();
        expect(summary.launchesRetracted).toEqual([ref]);
        expect(backend.terminateCalls.slice(terminated)).toEqual([ref]);
        expect(
          backend.ensureCalls
            .slice(ensured)
            .every((call) => call.image !== "sha256:worker:previous"),
        ).toBe(true);
        await run();
        expect(imagesOf(store, sealed)).toEqual([
          "sha256:worker:previous",
          "sha256:worker:fixed",
        ]);
      });

      test("claimed, it finishes its turn, is torn down, and its session moves to the fix", async () => {
        const { backend, run, sealed, ref, store } = await reservedOnPrevious();
        const row = store.executions.get(ref.executionId);
        if (!row) throw new Error("no row");
        row.claimed = true;
        store.busySessions.add(sealed);
        const terminated = backend.terminateCalls.length;

        const draining = await run();
        expect(draining.draining).toEqual([ref]);
        expect(draining.replaced).toEqual([]);
        expect(backend.terminateCalls.slice(terminated)).toEqual([]);
        expect(row.drainRequestedAt).toBeDefined();

        store.busySessions.delete(sealed);
        const drained = await run();
        expect(drained.replaced).toEqual([ref]);
        expect(backend.terminateCalls.slice(terminated)).toEqual([ref]);
        expect(store.confirmedGone).toContain(ref.executionId);
        await run();
        expect(imagesOf(store, sealed)).toEqual([
          "sha256:worker:previous",
          "sha256:worker:fixed",
        ]);
      });

      test("claimed, with every image retracted, it is drained by the image id it runs", async () => {
        const { options, run, ref, store } = await reservedOnPrevious();
        if (!options) throw new Error("no options");
        options.olderImages = [];
        options.retractedImages = [
          { image: "worker:previous", runtime: previous },
          { image: "worker:test", runtime: current },
        ];
        const row = store.executions.get(ref.executionId);
        if (!row) throw new Error("no row");
        row.claimed = true;
        const summary = await run();
        expect(summary.replaced).toEqual([ref]);
        expect(store.confirmedGone).toContain(ref.executionId);
        expect(summary.launched).toEqual([]);
      });

      test("claimed, it is cut at a deadline only on an image known retracted; otherwise its turn ends as its session moves to the fix", async () => {
        const { backend, records, run, ref, sealed, store } =
          await reservedOnPrevious();
        const row = store.executions.get(ref.executionId);
        if (!row) throw new Error("no row");
        row.claimed = true;
        store.busySessions.add(sealed);
        const resolve = backend.resolveImage.bind(backend);
        // The image id it runs may still be the retracted one, or may not.
        backend.resolveImage = async (image: string) => {
          if (image === "worker:previous")
            throw new Error("not on this daemon");
          return resolve(image);
        };
        const terminated = backend.terminateCalls.length;
        const summary = await run();
        expect(summary.draining).toEqual([ref]);
        expect(summary.replaced).toEqual([]);
        expect(backend.terminateCalls.slice(terminated)).toEqual([]);
        expect(
          records.find((r) =>
            r.message.startsWith("Claimed execution draining"),
          )?.fields,
        ).toMatchObject({ deadline_ms: null, reasons: ["image_superseded"] });
        expect(
          records.some((r) => r.message.includes("retracted worker image")),
        ).toBe(false);
      });

      test("claimed with no image recorded, it is left running though the current image is retracted", async () => {
        const { backend, options, run, ref, store } =
          await reservedOnPrevious();
        options.retractedImages = [
          { image: "worker:previous", runtime: previous },
          { image: "worker:test", runtime: current },
        ];
        const row = store.executions.get(ref.executionId);
        if (!row) throw new Error("no row");
        row.claimed = true;
        row.image = null;
        const terminated = backend.terminateCalls.length;
        const summary = await run();
        expect(summary.draining).toEqual([]);
        expect(summary.replaced).toEqual([]);
        expect(backend.terminateCalls.slice(terminated)).toEqual([]);
        expect(row.drainRequestedAt).toBeUndefined();
      });

      test("unclaimed, its record names a reason every scheduler reads", async () => {
        const { run, ref, store } = await reservedOnPrevious();
        const reasons: string[] = [];
        const request = store.requestReplacement.bind(store);
        store.requestReplacement = (r, reason, ...rest) => {
          reasons.push(reason);
          return request(r, reason, ...rest);
        };
        const summary = await run();
        expect(summary.launchesRetracted).toEqual([ref]);
        expect(reasons).toEqual(["stale_isolation"]);
      });

      test("with a replacement pending, the replacement is settled and it is given back", async () => {
        const { backend, run, ref, store } = await reservedOnPrevious();
        const ensured = backend.ensureCalls.length;
        backend.staleFor.add(`${ref.executionId}#${ref.generation}`);
        const summary = await run();
        // Torn down for the replacement, then not built again.
        expect(summary.replaced).toEqual([ref]);
        expect(summary.reensured).toEqual([]);
        expect(summary.launchesRetracted).toEqual([ref]);
        expect(store.executions.get(ref.executionId)?.pendingReplacement).toBe(
          null,
        );
        expect(
          backend.ensureCalls
            .slice(ensured)
            .every((call) => call.image !== "sha256:worker:previous"),
        ).toBe(true);
      });

      test("a rebuild an earlier pass recorded and never built is settled and given back", async () => {
        const { backend, run, ref, store } = await reservedOnPrevious();
        // A host that died between the teardown and the create.
        const row = store.executions.get(ref.executionId);
        if (!row) throw new Error("no row");
        row.pendingReplacement = "spec_mismatch";
        backend.containers.clear();
        const ensured = backend.ensureCalls.length;
        const summary = await run();
        expect(summary.launchesRetracted).toEqual([ref]);
        expect(summary.reensured).toEqual([]);
        expect(row.pendingReplacement).toBeNull();
        expect(
          backend.ensureCalls
            .slice(ensured)
            .every((call) => call.image !== "sha256:worker:previous"),
        ).toBe(true);
      });

      test("a worker that claims while the image is judged is not torn down", async () => {
        const { backend, records, run, ref, store } =
          await reservedOnPrevious();
        backend.staleFor.add(`${ref.executionId}#${ref.generation}`);
        const resolve = backend.resolveImage.bind(backend);
        backend.resolveImage = async (image: string) => {
          if (image === "worker:previous") {
            const row = store.executions.get(ref.executionId);
            if (row) row.claimed = true;
          }
          return resolve(image);
        };
        const terminated = backend.terminateCalls.length;
        const summary = await run();
        expect(backend.terminateCalls.slice(terminated)).toEqual([]);
        expect(summary.launchesRetracted).toEqual([]);
        expect(summary.replaced).toEqual([]);
        expect(
          records.some(
            (r) => r.level === "info" && r.message.includes("moved on"),
          ),
        ).toBe(true);
      });

      test("a retracted image that cannot be resolved leaves only the unretracted ones to build", async () => {
        const { backend, run, ref, store } = await reservedOnPrevious();
        const resolve = backend.resolveImage.bind(backend);
        // The digest reference is gone, but the image id a launch holds is not.
        backend.resolveImage = async (image: string) => {
          if (image === "worker:previous")
            throw new Error("not on this daemon");
          return resolve(image);
        };
        const [fresh] = store.addUnassigned(1);
        // Still up, the launch is judged as its rebuild would be.
        expect((await run()).launchesRetracted).toEqual([ref]);
        const freshRef = [...store.executions.values()].find(
          (e) => e.sessionId === fresh,
        );
        if (!freshRef) throw new Error("fresh not launched");
        backend.containers.clear();
        const ensured = backend.ensureCalls.length;
        const summary = await run();
        const rebuilt = backend.ensureCalls.slice(ensured).map((c) => c.image);
        expect(rebuilt).not.toContain("sha256:worker:previous");
        expect(rebuilt).toContain("sha256:worker:test");
        expect(summary.reensured).toContainEqual({
          executionId: freshRef.executionId,
          generation: freshRef.generation,
        });
      });

      test.each([
        [true, ["worker:test"]],
        [false, ["worker:previous"]],
      ])(
        "on an image no longer listed, where only listed ones are admitted: %p",
        async (listedImagesOnly, rebuilt) => {
          const options: Parameters<typeof harness>[1] = {
            imageRuntime: current,
            olderImages: [{ image: "worker:previous", runtime: current }],
          };
          const { backend, run, store } = harness(10, options);
          backend.resolveImage = async (image: string) => image;
          backend.capabilities = () => ({ listedImagesOnly, suspend: false });
          store.addUnassigned(1);
          await run();
          for (const row of store.executions.values()) {
            row.image = "worker:previous";
          }
          options.olderImages = [];
          backend.containers.clear();
          const ensured = backend.ensureCalls.length;
          const failed = [...(await run()).failedLaunches];
          failed.push(...(await run()).failedLaunches);
          expect(failed).toEqual([]);
          expect(
            backend.ensureCalls.slice(ensured).map((c) => c.image),
          ).toEqual(rebuilt);
        },
      );

      test("with every image retracted, a launch on an image no longer listed is given back too", async () => {
        const { backend, options, run, ref } = await reservedOnPrevious();
        if (!options) throw new Error("no options");
        options.olderImages = [];
        options.retractedImages = [{ image: "worker:test", runtime: current }];
        backend.containers.clear();
        const ensured = backend.ensureCalls.length;
        const summary = await run();
        expect(summary.launchesRetracted).toEqual([ref]);
        expect(backend.ensureCalls.slice(ensured)).toEqual([]);
      });
    });

    test("with every image retracted nothing launches: a sealed session stops, a new one waits", async () => {
      const { backend, run, store } = harness(10, {
        imageRuntime: current,
        retractedImages: [{ image: "worker:test", runtime: current }],
      });
      const sealed = sealedOn(store, current);
      const [fresh] = store.addUnassigned(1);
      const summary = await run();
      expect(summary.launched).toEqual([]);
      expect(backend.containers.size).toBe(0);
      expect(summary.heldRetired).toEqual([sealed]);
      expect(store.unassigned.has(fresh as string)).toBe(true);
      expect(store.held.has(fresh as string)).toBe(false);
    });
  });

  test("an image a worker refused under its configured runtime launches nothing; the other one still does", async () => {
    const { run, store } = harness(10, twoImages);
    store.refusals.push({ image: "sha256:worker:previous", assumed: previous });
    const [sealedOld, fresh] = store.addUnassigned(2);
    store.pointers.set(sealedOld as string, {
      pointer: { kind: "recorded", runtime: previous },
      checkpointRevision: 3,
    });
    const summary = await run();
    expect(summary.imagesRefused).toEqual(["sha256:worker:previous"]);
    expect(summary.launched).toHaveLength(1);
    expect(launchedImageOf(store, fresh as string)).toBe("sha256:worker:test");
    expect(launchedImageOf(store, sealedOld as string)).toBeUndefined();
    // The session waits for the image to be fixed; it is not stopped.
    expect(store.held.size).toBe(0);
    expect(store.unassigned.has(sealedOld as string)).toBe(true);
    // A refusal under another assumed runtime is not this one.
    store.refusals.length = 0;
    store.refusals.push({
      image: "sha256:worker:previous",
      assumed: { ...previous, cliVersion: "2.1.269" },
    });
    expect((await run()).imagesRefused).toEqual([]);
    expect(launchedImageOf(store, sealedOld as string)).toBe(
      "sha256:worker:previous",
    );
  });

  test("sessions waiting on a refused image do not keep the next in line from a free slot", async () => {
    const { run, store } = harness(1, twoImages);
    store.refusals.push({ image: "sha256:worker:previous", assumed: previous });
    const [first, second, fresh] = store.addUnassigned(3);
    for (const id of [first, second]) {
      store.pointers.set(id as string, {
        pointer: { kind: "recorded", runtime: previous },
        checkpointRevision: 3,
      });
    }
    const summary = await run();
    expect(summary.launched).toHaveLength(1);
    expect(launchedImageOf(store, fresh as string)).toBe("sha256:worker:test");
    expect(store.unassigned.has(first as string)).toBe(true);
    expect(store.unassigned.has(second as string)).toBe(true);
  });

  test("one digest configured under two runtimes is refused only under the one a worker contradicted", async () => {
    const { run, store } = harness(10, {
      imageRuntime: current,
      olderImages: [{ image: "worker:test", runtime: previous }],
    });
    store.refusals.push({ image: "sha256:worker:test", assumed: previous });
    const [sealedOld, fresh] = store.addUnassigned(2);
    store.pointers.set(sealedOld as string, {
      pointer: { kind: "recorded", runtime: previous },
      checkpointRevision: 3,
    });
    const summary = await run();
    expect(summary.imagesRefused).toEqual(["sha256:worker:test"]);
    expect(summary.launched).toHaveLength(1);
    expect(store.reservedRuntimes.get(fresh as string)).toEqual(current);
    expect(launchedImageOf(store, sealedOld as string)).toBeUndefined();
  });

  test("without an image runtime every session launches on the configured image, as before", async () => {
    const { run, store } = harness(10);
    const [sealedOld] = store.addUnassigned(1);
    store.pointers.set(sealedOld as string, {
      pointer: { kind: "recorded", runtime: previous },
      checkpointRevision: 3,
    });
    expect((await run()).launched).toHaveLength(1);
    expect(store.reservedRuntimes.get(sealedOld as string)).toBeUndefined();
  });

  test("an image that cannot be pinned admits nothing", async () => {
    const { backend, run, store } = harness(10, twoImages);
    store.addUnassigned(1);
    backend.failResolveImage = true;
    const summary = await run();
    expect(summary.imageUnresolved).toBe(true);
    expect(summary.launched).toHaveLength(0);
    expect(store.held.size).toBe(0);
  });

  describe("a claimed worker whose session's next launch takes another image", () => {
    const WEEK_MS = 7 * 24 * 3_600_000;
    const imagesOf = (store: MemoryStore, sessionId: string) =>
      [...store.executions.values()]
        .filter((e) => e.sessionId === sessionId)
        .map((e) => e.image);
    /** A session launched on `id`, its worker claimed; `run` then sees `options`. */
    const claimedOn = async (
      id: string,
      options: Parameters<typeof harness>[1],
      pointer?: ImageRuntime,
    ) => {
      const h = harness(10, options);
      h.backend.imageIds.set("worker:test", id);
      const [sessionId] = h.store.addUnassigned(1);
      if (!sessionId) throw new Error("no session");
      if (pointer !== undefined) {
        h.store.pointers.set(sessionId, {
          pointer: { kind: "recorded", runtime: pointer },
          checkpointRevision: 3,
        });
      }
      await h.run();
      const [intent] = h.backend.ensureCalls;
      if (!intent) throw new Error("no intent");
      const row = h.store.executions.get(intent.executionId);
      if (!row) throw new Error("no row");
      row.claimed = true;
      const ref = { executionId: intent.executionId, generation: 1 };
      return { ...h, ref, row, sessionId };
    };
    const drainLine = (records: ReturnType<typeof harness>["records"]) =>
      records.find((r) => r.message.startsWith("Claimed execution draining"))
        ?.fields;

    test("on a new image, a busy worker runs its turn to the end with no deadline, then goes, and the next launch takes the new image", async () => {
      const { backend, records, ref, row, run, sessionId, store } =
        await claimedOn("sha256:old", { imageRuntime: current });
      backend.imageIds.set("worker:test", "sha256:new");
      store.busySessions.add(sessionId);

      expect((await run()).draining).toEqual([ref]);
      expect(drainLine(records)).toMatchObject({
        deadline_ms: null,
        reasons: ["image_superseded"],
      });
      expect(
        records.find((r) =>
          r.message.includes("an image its session moves off"),
        )?.fields,
      ).toMatchObject({ image: "sha256:old", next_image: "sha256:new" });
      store.elapse(WEEK_MS);
      const later = await run();
      expect(later.draining).toEqual([ref]);
      expect(later.drainsOverdue).toEqual([]);
      expect(later.replaced).toEqual([]);
      expect(backend.terminateCalls).toEqual([]);

      store.busySessions.delete(sessionId);
      const ended = await run();
      expect(ended.replaced).toEqual([ref]);
      expect(backend.terminateCalls).toEqual([ref]);
      expect(store.confirmedGone).toContain(ref.executionId);
      store.unassigned.add(sessionId);
      await run();
      expect(imagesOf(store, sessionId)).toEqual(["sha256:old", "sha256:new"]);
      expect(row.drainRequestedAt).toBeDefined();
    });

    test("on a new image, an idle worker goes at once", async () => {
      const { backend, ref, run } = await claimedOn("sha256:old", {});
      backend.imageIds.set("worker:test", "sha256:new");
      const summary = await run();
      expect(summary.draining).toEqual([]);
      expect(summary.replaced).toEqual([ref]);
      expect(backend.terminateCalls).toEqual([ref]);
    });

    describe("idle, with a checkpoint that does not cover its last turn", () => {
      const IDLE_SEC = 120;
      const WAIT_MS =
        IDLE_SEC * 1_000 + IDLE_BACKGROUND_WAIT_MS + DRAIN_FINALIZE_GRACE_MS;
      const WAIT_LINE =
        "Claimed execution left to checkpoint before its replacement";
      /** On an image its session moves off, its last turn ended just now. */
      const idleOnOld = async (options: Parameters<typeof harness>[1] = {}) => {
        const h = await claimedOn("sha256:old", {
          workerIdleSec: async () => IDLE_SEC,
          ...options,
        });
        h.backend.imageIds.set("worker:test", "sha256:new");
        h.store.wentIdle(h.sessionId, 0);
        return h;
      };

      test("the wait is the idle time, the thirty minutes background work is left running, and the drain's five", () => {
        expect(uncoveredWaitMs(IDLE_SEC)).toBe(WAIT_MS);
        expect(WAIT_MS).toBe(2_220_000);
        expect(uncoveredWaitMs(null)).toBe(Number.POSITIVE_INFINITY);
      });

      test("the wait counts from its last turn's end: a millisecond short of it waits, on it does not, and any other fact ends it", () => {
        const endedAt = Date.parse("2026-12-16T00:00:00Z");
        const at = (now: number, over: Partial<ReplacementDrainFacts> = {}) =>
          replacementWaits({
            asked: false,
            busy: false,
            uncovered: true,
            idleForMs: now - endedAt,
            waitMs: WAIT_MS,
            ...over,
          });
        expect(at(endedAt)).toBe(true);
        expect(at(endedAt + WAIT_MS - 1)).toBe(true);
        expect(at(endedAt + WAIT_MS)).toBe(false);
        expect(at(endedAt + WAIT_MS + 1)).toBe(false);
        // Covered, it has nothing to lose to a drain.
        expect(at(endedAt, { uncovered: false })).toBe(false);
        expect(at(endedAt, { busy: true })).toBe(false);
        expect(at(endedAt, { asked: true })).toBe(false);
        // A security reason passes no wait.
        expect(at(endedAt, { waitMs: null })).toBe(false);
        // Without the idle time no worker is known to be past its time.
        expect(
          at(endedAt + 100 * WAIT_MS, { waitMs: uncoveredWaitMs(null) }),
        ).toBe(true);
      });

      test("no drain is asked while it may still capture and go by itself, and it is replaced once that time has passed", async () => {
        const { backend, records, ref, row, run, sessionId, store } =
          await idleOnOld();
        store.uncoveredSessions.add(sessionId);

        const first = await run();
        expect(first.replacementsWaiting).toEqual([ref]);
        expect(first.draining).toEqual([]);
        expect(first.replaced).toEqual([]);
        expect(row.drainRequestedAt).toBeUndefined();
        expect(backend.terminateCalls).toEqual([]);
        expect(store.drainWaits.get(ref.executionId)).toBe(WAIT_MS);
        expect(records.filter((r) => r.message === WAIT_LINE)).toEqual([
          {
            level: "info",
            message: WAIT_LINE,
            fields: {
              execution_id: ref.executionId,
              generation: 1,
              reasons: ["image_superseded"],
              session_id: sessionId,
            },
          },
        ]);
        expect(
          records
            .filter((r) => r.message === "Scheduling pass completed")
            .at(-1)?.fields,
        ).toMatchObject({ draining_count: 0, replacement_waiting_count: 1 });

        store.elapse(WAIT_MS - 1);
        const before = await run();
        expect(before.replacementsWaiting).toEqual([ref]);
        expect(before.replaced).toEqual([]);
        expect(row.drainRequestedAt).toBeUndefined();

        store.elapse(1);
        const due = await run();
        expect(due.replacementsWaiting).toEqual([]);
        expect(due.replaced).toEqual([ref]);
        expect(row.drainRequestedAt).toBeDefined();
        expect(backend.terminateCalls).toEqual([ref]);
        expect(store.confirmedGone).toContain(ref.executionId);
      });

      test.each([
        [true, "is left unasked"],
        [false, "is replaced on the first pass"],
      ] as const)(
        "the checkpoint alone decides: with uncovered %p the same worker %s",
        async (uncovered) => {
          const { backend, ref, row, run, sessionId, store } =
            await idleOnOld();
          if (uncovered) store.uncoveredSessions.add(sessionId);
          const summary = await run();
          expect(summary.replacementsWaiting).toEqual(uncovered ? [ref] : []);
          expect(summary.replaced).toEqual(uncovered ? [] : [ref]);
          expect(row.drainRequestedAt === undefined).toBe(uncovered);
          expect(backend.terminateCalls).toEqual(uncovered ? [] : [ref]);
        },
      );

      test("once it has captured, the next pass replaces it", async () => {
        const { ref, run, sessionId, store } = await idleOnOld();
        store.uncoveredSessions.add(sessionId);
        expect((await run()).replacementsWaiting).toEqual([ref]);
        store.elapse(60_000);
        store.uncoveredSessions.delete(sessionId);
        const captured = await run();
        expect(captured.replacementsWaiting).toEqual([]);
        expect(captured.replaced).toEqual([ref]);
      });

      test("a turn that comes while it waits is its own to run: the drain is asked during that turn, and it goes once the turn has ended", async () => {
        const { backend, ref, row, run, sessionId, store } = await idleOnOld();
        store.uncoveredSessions.add(sessionId);
        expect((await run()).replacementsWaiting).toEqual([ref]);
        // Nothing was written, so its poll is handed the turn.
        expect(row.drainRequestedAt).toBeUndefined();

        store.busySessions.add(sessionId);
        const during = await run();
        expect(during.replacementsWaiting).toEqual([]);
        expect(during.draining).toEqual([ref]);
        expect(during.replaced).toEqual([]);
        expect(row.drainRequestedAt).toBeDefined();
        expect(backend.terminateCalls).toEqual([]);

        // Asked during its turn, it goes at the turn's end as any drained
        // worker does, whether or not that turn was captured.
        store.busySessions.delete(sessionId);
        store.wentIdle(sessionId, 0);
        const ended = await run();
        expect(ended.replacementsWaiting).toEqual([]);
        expect(ended.replaced).toEqual([ref]);
        expect(backend.terminateCalls).toEqual([ref]);
      });

      test("a pass that cannot read the idle time knows no worker to be past its time, and leaves it", async () => {
        let unread = false;
        const { backend, ref, run, sessionId, store } = await idleOnOld({
          workerIdleSec: async () => {
            if (unread) {
              throw new InstallationConfigUnavailableError("worker_idle_sec");
            }
            return IDLE_SEC;
          },
        });
        store.uncoveredSessions.add(sessionId);
        store.elapse(100 * WAIT_MS);
        unread = true;
        const left = await run();
        expect(left.replacementsWaiting).toEqual([ref]);
        expect(left.replaced).toEqual([]);
        expect(store.drainWaits.get(ref.executionId)).toBe(
          Number.POSITIVE_INFINITY,
        );
        expect(backend.terminateCalls).toEqual([]);

        unread = false;
        expect((await run()).replaced).toEqual([ref]);
      });
    });

    test("an image taken off the list without a retraction: its worker goes once its turn ends, for the listed build its session restores on", async () => {
      const options: Parameters<typeof harness>[1] = { ...twoImages };
      const { backend, records, ref, run, sessionId, store } = await claimedOn(
        "sha256:worker:test",
        options,
        previous,
      );
      expect(imagesOf(store, sessionId)).toEqual(["sha256:worker:previous"]);
      store.busySessions.add(sessionId);
      options.olderImages = [{ image: "worker:fixed", runtime: previous }];

      expect((await run()).draining).toEqual([ref]);
      expect(drainLine(records)).toMatchObject({
        deadline_ms: null,
        reasons: ["image_superseded"],
      });
      store.busySessions.delete(sessionId);
      expect((await run()).replaced).toEqual([ref]);
      expect(backend.terminateCalls).toEqual([ref]);
      store.unassigned.add(sessionId);
      await run();
      expect(imagesOf(store, sessionId)).toEqual([
        "sha256:worker:previous",
        "sha256:worker:fixed",
      ]);
    });

    test("a session whose checkpoint only its own image's combination restores keeps its worker, listed or not", async () => {
      const options: Parameters<typeof harness>[1] = { ...twoImages };
      const { backend, ref, row, run, sessionId, store } = await claimedOn(
        "sha256:worker:test",
        options,
        previous,
      );
      store.busySessions.add(sessionId);
      for (const olderImages of [twoImages.olderImages, []]) {
        options.olderImages = olderImages;
        const summary = await run();
        expect(summary.draining).toEqual([]);
        expect(summary.replaced).toEqual([]);
      }
      store.busySessions.delete(sessionId);
      expect((await run()).replaced).toEqual([]);
      expect(backend.terminateCalls).toEqual([]);
      expect(row.drainRequestedAt).toBeUndefined();
      expect(store.executions.get(ref.executionId)?.observedState).toBe(
        "running",
      );
    });

    test("a worker whose session would take a refused image is left running", async () => {
      const { backend, ref, row, run, store } = await claimedOn("sha256:old", {
        imageRuntime: current,
      });
      backend.imageIds.set("worker:test", "sha256:new");
      store.refusals.push({ image: "sha256:new", assumed: current });
      const summary = await run();
      expect(summary.draining).toEqual([]);
      expect(summary.replaced).toEqual([]);
      expect(row.drainRequestedAt).toBeUndefined();
      expect(store.executions.get(ref.executionId)?.observedState).toBe(
        "running",
      );
    });

    test("a worker on its engine's newest image is judged without reading its session's pointer", async () => {
      const { run, store } = await claimedOn("sha256:worker:test", twoImages);
      const read: string[] = [];
      const pointerOf = store.pointerRuntimeOf.bind(store);
      store.pointerRuntimeOf = async (sessionId) => {
        read.push(sessionId);
        return pointerOf(sessionId);
      };
      const summary = await run();
      expect(summary.replaced).toEqual([]);
      expect(read).toEqual([]);
    });

    test("a worker no session has claimed yet is left on its image though the session's next launch takes another", async () => {
      const { backend, ref, row, run, store } = await claimedOn("sha256:old", {
        imageRuntime: current,
      });
      row.claimed = false;
      backend.imageIds.set("worker:test", "sha256:new");
      const ensured = backend.ensureCalls.length;
      const summary = await run();
      expect(summary.draining).toEqual([]);
      expect(summary.replaced).toEqual([]);
      expect(summary.launchesRetracted).toEqual([]);
      expect(backend.terminateCalls).toEqual([]);
      expect(backend.ensureCalls.slice(ensured)).toEqual([]);
      expect(row.drainRequestedAt).toBeUndefined();
      expect(row.image).toBe("sha256:old");
      expect(store.executions.get(ref.executionId)?.observedState).toBe(
        "running",
      );
    });

    test("a pass that cannot pin the images drains no claimed worker, the one on the newest image included", async () => {
      for (const { id, options, newer } of [
        { id: "sha256:old", options: { imageRuntime: current }, newer: true },
        { id: "sha256:worker:test", options: twoImages, newer: false },
      ]) {
        const { backend, ref, row, run, sessionId, store } = await claimedOn(
          id,
          options,
        );
        if (newer) backend.imageIds.set("worker:test", "sha256:new");
        store.busySessions.add(sessionId);
        backend.failResolveImage = true;
        const resolved = backend.resolveCalls.length;
        const summary = await run();
        expect(backend.resolveCalls.length).toBeGreaterThan(resolved);
        expect(summary.draining).toEqual([]);
        expect(summary.replaced).toEqual([]);
        expect(backend.terminateCalls).toEqual([]);
        expect(row.drainRequestedAt).toBeUndefined();
        expect(store.executions.get(ref.executionId)?.observedState).toBe(
          "running",
        );
        // Idle, the same worker would go at once on a pass that pinned them.
        store.busySessions.delete(sessionId);
        expect((await run()).replaced).toEqual([]);
        expect(backend.terminateCalls).toEqual([]);
      }
    });
  });
});

describe("runScheduler", () => {
  test("a launch is a person's work by the owner it was reserved for, and one of unknown owner is a person's too", async () => {
    const { backend, run, store } = harness(10);
    const owners = [
      queueOwnerKeySchema.parse(`user:${crypto.randomUUID()}`),
      queueOwnerKeySchema.parse(`agent:${crypto.randomUUID()}`),
      null,
    ];
    const ownerOf = new Map<string, (typeof owners)[number]>();
    const reserve = store.reserveLaunch.bind(store);
    store.reserveLaunch = async (input) => {
      const stored = await reserve(input);
      if (stored === null) return null;
      const queueOwner = owners[ownerOf.size] ?? null;
      ownerOf.set(stored.sessionId, queueOwner);
      return { ...stored, queueOwner };
    };
    store.addUnassigned(3);
    await run();
    expect(
      backend.ensureCalls
        .map((intent) => [ownerOf.get(intent.sessionId), intent.forPerson])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual(
      [
        [owners[0], true],
        [owners[1], false],
        [null, true],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
  });

  test("never launches past the slot limit and fills freed slots later", async () => {
    const { backend, run, store } = harness(10);
    store.addUnassigned(15);

    const first = await run();
    expect(first.launched).toHaveLength(10);
    expect(backend.containers.size).toBe(10);
    expect(first.activeAfter).toBe(10);

    const second = await run();
    expect(second.launched).toHaveLength(0);
    expect(backend.containers.size).toBe(10);

    for (const [name, container] of [...backend.containers.entries()].slice(
      0,
      3,
    )) {
      claimLaunchOf(store, name);
      container.exited = true;
    }
    const third = await run();
    expect(third.terminatedObserved).toHaveLength(3);
    expect(third.launched).toHaveLength(3);
    expect(backend.containers.size).toBe(10);
    expect(
      [...store.executions.values()].filter(
        (e) => e.observedState === "terminated",
      ),
    ).toHaveLength(3);
  });

  test("a failed exit's reason and log tail are logged before the resource goes", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(2);
    await run();
    const failure = {
      exitCode: 137,
      logTail: "allocating\n",
      terminationReason: "OOMKilled",
    };
    const [claimed, unclaimed] = [...backend.containers.entries()];
    if (!claimed || !unclaimed) throw new Error("no containers");
    claimLaunchOf(store, claimed[0]);
    for (const [, container] of [claimed, unclaimed]) {
      container.exited = true;
      container.failure = failure;
    }
    const present: boolean[] = [];
    backend.duringTerminate = (ref) => {
      present.push(
        records.some(
          (r) =>
            r.message === "Execution resource failed; log tail kept" &&
            (r.fields as { execution_id: string }).execution_id ===
              ref.executionId,
        ),
      );
    };
    await run();
    expect(present).toEqual([true, true]);
    const kept = records.filter(
      (r) => r.message === "Execution resource failed; log tail kept",
    );
    expect(kept.map((r) => r.fields)).toEqual(
      [claimed, unclaimed].map(([name]) =>
        expect.objectContaining({
          execution_id: name.split("#")[0],
          exit_code: 137,
          log_tail: "allocating\n",
          termination_reason: "OOMKilled",
        }),
      ),
    );
    expect(
      records.find((r) => r.message === "Execution exited; resource reclaimed")
        ?.fields,
    ).toMatchObject({ exit_code: 137, termination_reason: "OOMKilled" });
    expect(
      records.find(
        (r) => r.message === "Launch attempt failed; retrying after a backoff",
      )?.fields,
    ).toMatchObject({
      error:
        "resource exited before a worker claimed it (exit code 137, OOMKilled)",
    });
  });

  test("an exit for a lost lease names the cause and the heartbeat's refusal beside the log tail", async () => {
    const tails = [
      {
        exitCode: WORKER_EXIT_LEASE_LOST,
        logTail:
          '{"timestamp":"2026-11-25T00:00:00.000Z","level":"info","event":"worker.stopping","kind":"lost","reason":"lease given up"}\n' +
          '{"timestamp":"2026-11-25T00:00:01.000Z","level":"warn","event":"worker.ownership.lost","reason":"lease given up","heartbeat_status":404,"heartbeat_code":"NOT_FOUND"}\n',
      },
      // A worker that prints neither field, and a reason that only quotes one.
      {
        exitCode: WORKER_EXIT_LEASE_LOST,
        logTail:
          '{"level":"warn","event":"worker.ownership.lost","reason":"said \\"heartbeat_status\\":404, and \\"heartbeat_code\\":\\"NOT_FOUND\\""}\n',
      },
      // Not an exit for a lost lease: the line in its tail is not read.
      {
        exitCode: 1,
        logTail:
          '{"level":"warn","event":"worker.ownership.lost","heartbeat_status":404,"heartbeat_code":"NOT_FOUND"}\n',
      },
    ];
    const { backend, records, run, store } = harness();
    store.addUnassigned(tails.length);
    await run();
    const containers = [...backend.containers.entries()];
    expect(containers).toHaveLength(tails.length);
    for (const [index, [name, container]] of containers.entries()) {
      claimLaunchOf(store, name);
      container.exited = true;
      container.failure = {
        exitCode: tails[index]?.exitCode ?? 1,
        logTail: tails[index]?.logTail ?? "",
        terminationReason: "Error",
      };
    }
    await run();

    expect(
      records
        .filter((r) => r.message === "Execution resource failed; log tail kept")
        .map((r) => r.fields),
    ).toEqual([
      expect.objectContaining({
        cause: "worker.ownership.lost",
        exit_code: WORKER_EXIT_LEASE_LOST,
        heartbeat_code: "NOT_FOUND",
        heartbeat_status: 404,
        log_tail: tails[0]?.logTail,
      }),
      expect.objectContaining({
        cause: "worker.ownership.lost",
        heartbeat_code: null,
        heartbeat_status: null,
      }),
      expect.objectContaining({
        cause: null,
        exit_code: 1,
        heartbeat_code: null,
        heartbeat_status: null,
      }),
    ]);
  });

  async function claimRefusalErrors(
    proxyRefusalNotice?: (refusal: ProxyRefusal) => string,
  ): Promise<string[]> {
    // What a v0.4.0 worker, one beside an earlier proxy and a current one
    // print when the proxy's allowlist does not name the gateway.
    const tails = [
      "WorkerGatewayRequestError: POST /bootstrap-claim failed with HTTP 403\n    status: 403,\n      code: null,\n",
      "WorkerGatewayRequestError: POST /bootstrap-claim failed with HTTP 403: egress denied: destination is not allowlisted\n",
      "WorkerGatewayRequestError: POST /bootstrap-claim failed with address_not_allowed: No admin has opened gateway.internal for this workspace.\n",
      "WorkerGatewayRequestError: POST /bootstrap-claim failed with address_reserved: Werft never opens 10.0.0.7.\n",
      // Another refusal of the proxy's, with the allowlist phrase on a line
      // that is not the claim's: no allowlist advice.
      "destination is not allowlisted\nWorkerGatewayRequestError: POST /bootstrap-claim failed with HTTP 403: egress denied: 10.0.0.7 is private, not public\n",
      // Not the proxy's words at all.
      "WorkerGatewayRequestError: POST /bootstrap-claim failed with HTTP 403: <html>Access denied</html>\n",
      "WorkerGatewayRequestError: POST /bootstrap-claim failed with LAUNCH_FAILED: refused\n",
    ];
    const { backend, records, run, store } = harness(
      10,
      proxyRefusalNotice === undefined ? {} : { proxyRefusalNotice },
    );
    store.addUnassigned(tails.length);
    await run();
    const containers = [...backend.containers.values()];
    expect(containers).toHaveLength(tails.length);
    for (const [index, container] of containers.entries()) {
      container.exited = true;
      container.failure = {
        exitCode: 1,
        logTail: tails[index] ?? "",
        terminationReason: "Error",
      };
    }
    await run();
    return records
      .filter(
        (r) => r.message === "Launch attempt failed; retrying after a backoff",
      )
      .map((r) => (r.fields as { error: string }).error);
  }

  test("a launch the egress proxy turned away says so, with the proxy's reason when the worker relayed it", async () => {
    const exited =
      "resource exited before a worker claimed it (exit code 1, Error)";
    const doc =
      "its WORKER_GATEWAY_URL must name the same host and port as the scheduler's.";
    const other = `${exited}: the worker's bootstrap-claim was answered with HTTP 403 before it reached the gateway; if the egress proxy refused it, its Egress denied log line has the reason.`;
    expect(await claimRefusalErrors()).toEqual([
      `${exited}: the egress proxy refused the worker's bootstrap-claim (HTTP 403): ${doc}`,
      `${exited}: the egress proxy refused the worker's bootstrap-claim (destination is not allowlisted): ${doc}`,
      `${exited}: the egress proxy refused the worker's bootstrap-claim (destination is not allowlisted): ${doc}`,
      other,
      other,
      other,
      exited,
    ]);
  });

  test("a proxy refusal is worded by the notice the scheduler was given, from the refusal alone", async () => {
    const exited =
      "resource exited before a worker claimed it (exit code 1, Error)";
    expect(
      await claimRefusalErrors(
        (refusal) => `notice ${JSON.stringify(refusal)}`,
      ),
    ).toEqual([
      `${exited}: notice {"kind":"not_allowlisted","said":"HTTP 403"}`,
      `${exited}: notice {"kind":"not_allowlisted","said":"destination is not allowlisted"}`,
      `${exited}: notice {"kind":"not_allowlisted","said":"destination is not allowlisted"}`,
      `${exited}: notice {"kind":"unconfirmed"}`,
      `${exited}: notice {"kind":"unconfirmed"}`,
      `${exited}: notice {"kind":"unconfirmed"}`,
      exited,
    ]);
  });

  test("a worker that exited for a lost lease ends its attempt saying so; any other exit is just gone", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(2);
    await run();
    const [leaseLost, failed] = [...backend.containers.entries()];
    if (!leaseLost || !failed) throw new Error("no containers");
    for (const [name, container] of [leaseLost, failed]) {
      claimLaunchOf(store, name);
      container.exited = true;
    }
    leaseLost[1].failure = {
      exitCode: WORKER_EXIT_LEASE_LOST,
      logTail: "lease given up\n",
      terminationReason: "Error",
    };
    failed[1].failure = {
      exitCode: 1,
      logTail: "failed\n",
      terminationReason: "Error",
    };
    await run();

    expect(store.confirmEndReasons.get(leaseLost[0].split("#")[0] ?? "")).toBe(
      "worker_lease_lost",
    );
    expect(store.confirmEndReasons.has(failed[0].split("#")[0] ?? "")).toBe(
      true,
    );
    expect(
      store.confirmEndReasons.get(failed[0].split("#")[0] ?? ""),
    ).toBeUndefined();
  });

  test("a worker that gave its lease up mid-turn is asked about on every pass until the lease runs out, its slot kept till then", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [entry] = [...backend.containers.entries()];
    if (!entry) throw new Error("no container");
    const [name, container] = entry;
    const executionId = name.split("#")[0] ?? "";
    claimLaunchOf(store, name);
    container.exited = true;
    container.failure = {
      exitCode: WORKER_EXIT_LEASE_LOST,
      logTail: "lease given up\n",
      terminationReason: "Error",
    };
    store.leasePending.add(executionId);

    // The word is kept before the resource goes and before the settle is
    // asked for, so a pass that dies in between loses nothing.
    const keptAtSettle: string[][] = [];
    store.duringConfirm = () => keptAtSettle.push([...store.leaseGivenUp]);
    // The pass that sees the exit says what it said; the resource is gone
    // after it, so the next pass can only ask again.
    await run();
    expect(keptAtSettle).toEqual([[executionId]]);
    expect(backend.containers.has(name)).toBe(false);
    await run();
    expect(store.confirmLooks).toEqual([
      [executionId, "worker_lease_lost"],
      [executionId, undefined],
    ]);
    expect(store.confirmedGone).toEqual([]);

    store.leasePending.delete(executionId);
    await run();
    expect(store.confirmedGone).toEqual([executionId]);
  });

  test("a kill of a worker that already exited for a lost lease carries its word to the store", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [entry] = [...backend.containers.entries()];
    if (!entry) throw new Error("no container");
    const [name, container] = entry;
    const executionId = name.split("#")[0] ?? "";
    claimLaunchOf(store, name);
    container.exited = true;
    container.failure = {
      exitCode: WORKER_EXIT_LEASE_LOST,
      logTail: "lease given up\n",
      terminationReason: "Error",
    };
    // The lease sweep fenced it before any pass saw the exit.
    const row = store.executions.get(executionId);
    if (!row) throw new Error("no execution");
    row.desiredState = "terminated";

    await run();
    expect(store.leaseGivenUp).toEqual([executionId]);
    expect(store.confirmLooks).toEqual([[executionId, "worker_lease_lost"]]);
    expect(store.confirmedGone).toEqual([executionId]);
  });

  test("a session with a live execution is not launched twice", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    await run();
    await run();
    await run();
    expect(
      backend.ensureCalls.filter((i) => i.sessionId === sessionId).length,
    ).toBeGreaterThan(0);
    expect(backend.containers.size).toBe(1);
    expect(
      [...store.executions.values()].filter((e) => e.sessionId === sessionId),
    ).toHaveLength(1);
  });

  test("an intent whose resource is missing is re-created with the same intent", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    expect(intent).toBeDefined();
    if (!intent) throw new Error("no intent");

    const firstNonce = [...backend.containers.values()][0]?.nonce;
    expect(firstNonce).toBeString();

    // Control host restart after commit but before Docker created anything.
    backend.containers.clear();
    const summary = await run();

    expect(summary.reensured).toEqual([
      { executionId: intent.executionId, generation: intent.generation },
    ]);
    expect(summary.launched).toHaveLength(0);
    expect(backend.containers.size).toBe(1);
    const [again] = backend.ensureCalls.slice(-1);
    expect(again?.operationId).toBe(intent.operationId);
    // The identity is the same launch; the credential is not. The container
    // that held the old nonce is gone, so nothing is cut off by rotating it.
    const replacement = [...backend.containers.values()][0];
    expect(replacement?.nonce).not.toBe(firstNonce);
    expect(store.executions.get(intent.executionId)?.nonce).toBe(
      replacement?.nonce,
    );
    expect(
      records.some(
        (r) =>
          r.level === "warn" && r.message.includes("re-created from intent"),
      ),
    ).toBe(true);
  });

  test("a running resource on an older isolation contract is replaced", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent) throw new Error("no intent");
    const ref = { executionId: intent.executionId, generation: 1 };

    // The control host was upgraded; the container it launched was not.
    backend.staleFor.add(`${intent.executionId}#1`);
    const summary = await run();

    expect(summary.replaced).toEqual([ref]);
    expect(summary.reensured).toEqual([ref]);
    expect(backend.terminateCalls).toEqual([ref]);
    expect(backend.containers.size).toBe(1);
    const [again] = backend.ensureCalls.slice(-1);
    expect(again?.operationId).toBe(intent.operationId);
    expect(store.executions.get(intent.executionId)?.observedState).toBe(
      "running",
    );
    expect(
      records.some((r) =>
        r.message.includes("predates the isolation contract"),
      ),
    ).toBe(true);

    // The replacement is current, so the next pass leaves it alone.
    const after = await run();
    expect(after.replaced).toHaveLength(0);
    expect(after.reensured).toHaveLength(0);
  });

  describe("a claimed resource on an older isolation contract", () => {
    function claimedStale(
      store: MemoryStore,
      backend: FakeBackend,
    ): { ref: ExecutionRef; sessionId: string } {
      const row = store.seedActive({
        claimed: true,
        executionId: "exec-1",
        observedState: "running",
      });
      backend.containers.set("exec-1#1", {
        exited: false,
        generation: 1,
        operationId: row.operationId ?? "op",
        sessionId: row.sessionId,
      });
      backend.staleFor.add("exec-1#1");
      return {
        ref: { executionId: "exec-1", generation: 1 },
        sessionId: row.sessionId,
      };
    }

    test("is left running while its turn runs, and replaced on the pass after the turn ends", async () => {
      const { backend, records, run, store } = harness();
      const { ref, sessionId } = claimedStale(store, backend);
      store.busySessions.add(sessionId);

      const first = await run();
      expect(first.draining).toEqual([ref]);
      expect(first.replaced).toEqual([]);
      expect(backend.terminateCalls).toEqual([]);
      expect(backend.containers.get("exec-1#1")?.exited).toBe(false);
      expect(store.confirmedGone).toEqual([]);
      const requestedAt = store.executions.get("exec-1")?.drainRequestedAt;
      expect(requestedAt).toBeDefined();

      // Still running: the request keeps its first time.
      store.elapse(1_000);
      expect((await run()).draining).toEqual([ref]);
      expect(store.executions.get("exec-1")?.drainRequestedAt).toBe(
        requestedAt,
      );

      store.busySessions.delete(sessionId);
      const after = await run();
      expect(after.draining).toEqual([]);
      expect(after.drainsOverdue).toEqual([]);
      expect(after.replaced).toEqual([ref]);
      expect(backend.terminateCalls).toEqual([ref]);
      expect(store.confirmedGone).toEqual(["exec-1"]);
      // Nothing is rebuilt from a claimed launch; the session gets a new one.
      expect(backend.ensureCalls).toEqual([]);
      expect(
        records.filter((r) => r.message.includes("Drain deadline passed")),
      ).toEqual([]);
    });

    test("with no turn open is replaced at once, as before", async () => {
      const { backend, run, store } = harness();
      const { ref } = claimedStale(store, backend);
      const summary = await run();
      expect(summary.draining).toEqual([]);
      expect(summary.replaced).toEqual([ref]);
      expect(store.confirmedGone).toEqual(["exec-1"]);
    });

    test("is replaced with its turn still open once the drain deadline passes, and says so", async () => {
      const { backend, records, run, store } = harness(10, {
        drainDeadlineMs: 60_000,
      });
      const { ref, sessionId } = claimedStale(store, backend);
      store.busySessions.add(sessionId);
      expect((await run()).draining).toEqual([ref]);

      store.elapse(60_000);
      const overdue = await run();
      expect(overdue.draining).toEqual([]);
      expect(overdue.drainsOverdue).toEqual([ref]);
      expect(overdue.replaced).toEqual([ref]);
      expect(backend.terminateCalls).toEqual([ref]);
      expect(store.confirmedGone).toEqual(["exec-1"]);
      expect(
        records.filter(
          (r) =>
            r.level === "warn" && r.message.includes("Drain deadline passed"),
        ),
      ).toHaveLength(1);
    });

    test("past the drain deadline is not waited on while it winds down", async () => {
      const { backend, records, run, store } = harness(10, {
        drainDeadlineMs: 60_000,
      });
      const { ref, sessionId } = claimedStale(store, backend);
      store.busySessions.add(sessionId);
      await run();
      store.elapse(60_000);
      backend.drainingFor.add("exec-1#1");

      const stopping = await run();
      expect(stopping.drainsOverdue).toEqual([ref]);
      expect(stopping.replaced).toEqual([]);
      expect(stopping.reconcileFailed).toEqual([]);
      expect(store.confirmedGone).toEqual([]);
      expect(records.filter((r) => r.level === "error")).toEqual([]);

      backend.drainingFor.clear();
      const replaced = await run();
      expect(replaced.replaced).toEqual([ref]);
      expect(store.confirmedGone).toEqual(["exec-1"]);
    });
  });

  describe("worker limits pinned to the launch", () => {
    const current = { ...RESOURCES, workerLimits: limitsOf(600) };
    const pinnedAt = (seconds: number): ExecutionResources => ({
      ...RESOURCES,
      workerLimits: limitsOf(seconds),
    });
    function limitsOf(maxTurnSeconds: number): WorkerLimits {
      return { maxTurnSeconds, providerMaxRetries: 2 };
    }
    function running(
      store: MemoryStore,
      backend: FakeBackend,
      launch: {
        claimed: boolean;
        image?: string;
        resources: ExecutionResources | null;
      },
      workerLimits?: WorkerLimits,
    ): { ref: ExecutionRef; sessionId: string } {
      const row = store.seedActive({
        ...launch,
        executionId: "exec-1",
        observedState: "running",
      });
      backend.containers.set("exec-1#1", {
        exited: false,
        generation: 1,
        operationId: row.operationId ?? "op",
        sessionId: row.sessionId,
        ...(workerLimits === undefined ? {} : { workerLimits }),
      });
      return {
        ref: { executionId: "exec-1", generation: 1 },
        sessionId: row.sessionId,
      };
    }

    const RETRACTED = [
      {
        image: "worker:previous",
        runtime: {
          engine: "claude",
          sdkVersion: "0.3.270",
          cliVersion: "2.1.270",
          profileDigestScheme: 1,
        },
      },
    ];
    const retriesMoved: ExecutionResources = {
      ...RESOURCES,
      workerLimits: { maxTurnSeconds: 600, providerMaxRetries: 5 },
    };

    test.each([
      ["turn time", pinnedAt(60), false],
      ["provider retries", retriesMoved, false],
      ["isolation settings", current, true],
    ] as const)(
      "a claimed launch whose %s moved runs its turn to the end however long it takes, and goes only once it ends",
      async (_, resources, settingsOnly) => {
        const { backend, records, run, store } = harness(10, {
          resources: current,
        });
        const { ref, sessionId } = running(store, backend, {
          claimed: true,
          resources,
        });
        if (settingsOnly) {
          backend.staleFor.add("exec-1#1");
          backend.settingsOnlyFor.add("exec-1#1");
        }
        store.busySessions.add(sessionId);
        expect((await run()).draining).toEqual([ref]);

        // Up to and onto the deadline a 60 s turn time would set (360,000 ms),
        // then past the one of the longest turn time a worker may have
        // (605,100,000 ms), each counted from the first request.
        for (const step of [359_999, 1, 604_740_000]) {
          store.elapse(step);
          const pass = await run();
          expect(pass.draining).toEqual([ref]);
          expect(pass.drainsOverdue).toEqual([]);
          expect(pass.replaced).toEqual([]);
        }
        expect(backend.terminateCalls).toEqual([]);
        expect(store.confirmedGone).toEqual([]);

        store.busySessions.delete(sessionId);
        const after = await run();
        expect(after.draining).toEqual([]);
        expect(after.replaced).toEqual([ref]);
        expect(backend.terminateCalls).toEqual([ref]);
        expect(store.confirmedGone).toEqual(["exec-1"]);
        // Nothing is rebuilt from a claimed launch on its old limits.
        expect(
          backend.ensureCalls.filter((c) => c.executionId === "exec-1"),
        ).toEqual([]);
        expect(
          records.filter((r) => r.message.includes("Drain deadline passed")),
        ).toEqual([]);
      },
    );

    test.each([
      ["an older isolation contract", true, false, undefined],
      ["a moved proxy address or credential port", true, true, undefined],
      ["a retracted image", false, false, "sha256:worker:previous"],
    ] as const)(
      "a claimed launch on %s is cut once its own turn time and 5 minutes have passed",
      async (_, stale, networkMoved, image) => {
        const { backend, records, run, store } = harness(10, {
          resources: current,
          retractedImages: RETRACTED,
        });
        const { ref, sessionId } = running(store, backend, {
          claimed: true,
          ...(image === undefined ? {} : { image }),
          resources: current,
        });
        if (stale) backend.staleFor.add("exec-1#1");
        if (networkMoved) backend.networkMovedFor.add("exec-1#1");
        store.busySessions.add(sessionId);
        expect((await run()).draining).toEqual([ref]);

        store.elapse(899_999);
        const before = await run();
        expect(before.draining).toEqual([ref]);
        expect(before.drainsOverdue).toEqual([]);

        store.elapse(1);
        const due = await run();
        expect(due.draining).toEqual([]);
        expect(due.drainsOverdue).toEqual([ref]);
        expect(due.replaced).toEqual([ref]);
        expect(store.confirmedGone).toEqual(["exec-1"]);
        expect(
          records.filter(
            (r) =>
              r.message ===
              "Drain deadline passed with the worker still busy; replacing anyway",
          ),
        ).toHaveLength(1);
      },
    );

    test.each([
      [
        "isolation settings found before a retracted image",
        { settingsOnly: true, image: "sha256:worker:previous" },
        ["isolation_settings", "retracted_image"],
      ],
      [
        "an older contract found before moved retries",
        { settingsOnly: false, image: undefined },
        ["isolation_contract", "worker_limits"],
      ],
    ] as const)(
      "with %s, the reason that is cut at its deadline sets one",
      async (_, how, reasons) => {
        const { backend, records, run, store } = harness(10, {
          resources: current,
          retractedImages: RETRACTED,
        });
        const { ref, sessionId } = running(store, backend, {
          claimed: true,
          ...(how.image === undefined ? {} : { image: how.image }),
          resources: how.settingsOnly ? current : retriesMoved,
        });
        backend.staleFor.add("exec-1#1");
        if (how.settingsOnly) backend.settingsOnlyFor.add("exec-1#1");
        store.busySessions.add(sessionId);
        expect((await run()).draining).toEqual([ref]);

        store.elapse(899_999);
        expect((await run()).drainsOverdue).toEqual([]);
        store.elapse(1);
        const due = await run();
        expect(due.drainsOverdue).toEqual([ref]);
        expect(due.replaced).toEqual([ref]);
        expect(
          records.find((r) => r.message.startsWith("Drain deadline passed"))
            ?.fields,
        ).toEqual({
          deadline_ms: 900_000,
          draining_for_ms: 900_000,
          execution_id: "exec-1",
          generation: 1,
          reasons,
          session_id: sessionId,
        });
      },
    );

    test.each([
      [
        "a moved proxy address or credential port",
        "isolation_network",
        900_000,
      ],
      ["settings such as a capacity alone", "isolation_settings", null],
    ] as const)(
      "the draining line of a launch on %s names that reason and its deadline, and no address",
      async (_, reason, deadlineMs) => {
        const { backend, records, run, store } = harness(10, {
          resources: current,
        });
        const { sessionId } = running(store, backend, {
          claimed: true,
          resources: current,
        });
        backend.staleFor.add("exec-1#1");
        if (reason === "isolation_network") {
          backend.networkMovedFor.add("exec-1#1");
        } else {
          backend.settingsOnlyFor.add("exec-1#1");
        }
        store.busySessions.add(sessionId);
        await run();
        store.elapse(899_999);
        await run();
        const lines = records.filter((r) =>
          r.message.startsWith("Claimed execution draining"),
        );
        expect(lines.map((r) => r.fields)).toEqual(
          [0, 899_999].map((drainingFor) => ({
            deadline_ms: deadlineMs,
            draining_for_ms: drainingFor,
            execution_id: "exec-1",
            generation: 1,
            reasons: [reason],
            session_id: sessionId,
          })),
        );
        expect(JSON.stringify(records)).not.toContain("://");
      },
    );

    test("a reason with a deadline that comes up two hours into a wait with none counts it from the first request", async () => {
      const options: Parameters<typeof harness>[1] = { resources: current };
      const { backend, records, run, store } = harness(10, options);
      const { ref, sessionId } = running(store, backend, {
        claimed: true,
        image: "sha256:worker:previous",
        resources: pinnedAt(60),
      });
      store.busySessions.add(sessionId);
      expect((await run()).draining).toEqual([ref]);
      store.elapse(7_200_000);
      const waited = await run();
      expect(waited.draining).toEqual([ref]);
      expect(waited.drainsOverdue).toEqual([]);

      // The image it runs is retracted: its 60 s turn time and 5 minutes
      // have long passed since the first request.
      options.retractedImages = RETRACTED;
      const cut = await run();
      expect(cut.drainsOverdue).toEqual([ref]);
      expect(cut.replaced).toEqual([ref]);
      expect(store.confirmedGone).toEqual(["exec-1"]);
      expect(
        records.find((r) => r.message.startsWith("Drain deadline passed"))
          ?.fields,
      ).toEqual({
        deadline_ms: 360_000,
        draining_for_ms: 7_200_000,
        execution_id: "exec-1",
        generation: 1,
        reasons: ["worker_limits", "retracted_image"],
        session_id: sessionId,
      });
    });

    test("each pass logs how long a draining worker has run its old build, why, and that it has no deadline", async () => {
      const { backend, records, run, store } = harness(10, {
        resources: current,
      });
      const { sessionId } = running(store, backend, {
        claimed: true,
        resources: pinnedAt(60),
      });
      store.busySessions.add(sessionId);
      await run();
      store.elapse(3_600_000);
      await run();
      const line = (drainingForMs: number) => ({
        level: "info",
        message: "Claimed execution draining before its replacement",
        fields: {
          deadline_ms: null,
          draining_for_ms: drainingForMs,
          execution_id: "exec-1",
          generation: 1,
          reasons: ["worker_limits"],
          session_id: sessionId,
        },
      });
      expect(
        records.filter((r) =>
          r.message.startsWith("Claimed execution draining"),
        ),
      ).toEqual([line(0), line(3_600_000)]);
      expect(
        records
          .filter((r) => r.message === "Scheduling pass completed")
          .map((r) => r.fields),
      ).toMatchObject([{ draining_count: 1 }, { draining_count: 1 }]);
    });

    describe("idle, with a checkpoint that does not cover its last turn", () => {
      // 120 s idle, 30 min of background work, the drain's 5 min.
      const WAIT_MS = 2_220_000;
      const idleSec = { workerIdleSec: async () => 120 };

      test.each([
        ["a turn time that moved", pinnedAt(60), false, "worker_limits"],
        ["isolation settings that moved", current, true, "isolation_settings"],
      ] as const)(
        "a claimed launch with %s is not asked to drain until it would have gone by itself",
        async (_, resources, settingsOnly, reason) => {
          const { backend, records, run, store } = harness(10, {
            resources: current,
            ...idleSec,
          });
          const { ref, sessionId } = running(store, backend, {
            claimed: true,
            resources,
          });
          if (settingsOnly) {
            backend.staleFor.add("exec-1#1");
            backend.settingsOnlyFor.add("exec-1#1");
          }
          store.uncoveredSessions.add(sessionId);
          store.wentIdle(sessionId, 0);

          for (const step of [0, WAIT_MS - 1]) {
            store.elapse(step);
            const pass = await run();
            expect(pass.replacementsWaiting).toEqual([ref]);
            expect(pass.draining).toEqual([]);
            expect(pass.replaced).toEqual([]);
          }
          expect(store.executions.get("exec-1")?.drainRequestedAt).toBe(
            undefined,
          );
          expect(backend.terminateCalls).toEqual([]);
          expect(
            records.find((r) => r.message.includes("left to checkpoint"))
              ?.fields,
          ).toMatchObject({ reasons: [reason] });

          store.elapse(1);
          const due = await run();
          expect(due.replacementsWaiting).toEqual([]);
          expect(due.replaced).toEqual([ref]);
          expect(backend.terminateCalls).toEqual([ref]);
        },
      );

      test.each([
        ["an older isolation contract", true, false, undefined],
        ["a moved proxy address or credential port", true, true, undefined],
        ["a retracted image", false, false, "sha256:worker:previous"],
      ] as const)(
        "a claimed launch on %s is replaced at once all the same",
        async (_, stale, networkMoved, image) => {
          const { backend, run, store } = harness(10, {
            resources: current,
            retractedImages: RETRACTED,
            ...idleSec,
          });
          const { ref, sessionId } = running(store, backend, {
            claimed: true,
            ...(image === undefined ? {} : { image }),
            resources: current,
          });
          if (stale) backend.staleFor.add("exec-1#1");
          if (networkMoved) backend.networkMovedFor.add("exec-1#1");
          store.uncoveredSessions.add(sessionId);
          store.wentIdle(sessionId, 0);

          const summary = await run();
          expect(summary.replacementsWaiting).toEqual([]);
          expect(summary.replaced).toEqual([ref]);
          expect(store.drainWaits.get("exec-1")).toBeNull();
          expect(backend.terminateCalls).toEqual([ref]);
          expect(store.confirmedGone).toEqual(["exec-1"]);
        },
      );

      test("a security reason found beside one that waits still replaces it at once", async () => {
        const { backend, run, store } = harness(10, {
          resources: current,
          retractedImages: RETRACTED,
          ...idleSec,
        });
        const { ref, sessionId } = running(store, backend, {
          claimed: true,
          image: "sha256:worker:previous",
          resources: current,
        });
        backend.staleFor.add("exec-1#1");
        backend.settingsOnlyFor.add("exec-1#1");
        store.uncoveredSessions.add(sessionId);
        store.wentIdle(sessionId, 0);
        expect((await run()).replaced).toEqual([ref]);
      });
    });

    test("an unclaimed launch reserved with other limits is given back, and its session launches with the current ones", async () => {
      const { backend, run, store } = harness(10, { resources: current });
      const { ref, sessionId } = running(store, backend, {
        claimed: false,
        resources: pinnedAt(60),
      });
      // Still waiting for a worker, so it is due a launch once its slot is
      // given back.
      store.unassigned.add(sessionId);

      const summary = await run();
      expect(summary.launchesLimitsChanged).toEqual([ref]);
      expect(backend.terminateCalls).toEqual([ref]);
      expect(store.confirmedGone).toEqual(["exec-1"]);
      expect(summary.replacementsExhausted).toEqual([]);
      if (!store.executions.get("exec-1")?.slotReleased) await run();
      // The session is planned for at the start of the pass after the one
      // that gave its slot back.
      await run();

      const launches = [...store.executions.values()].filter(
        (e) => e.sessionId === sessionId,
      );
      expect(launches.map((e) => e.generation)).toEqual([1, 2]);
      const [, next] = launches;
      if (!next) throw new Error("no launch reserved anew");
      expect(next.resources?.workerLimits).toEqual(limitsOf(600));
      expect(next.replacementCount).toBe(0);
      const built = backend.ensureCalls.filter(
        (c) => c.sessionId === sessionId,
      );
      expect(built.map((c) => c.executionId)).toEqual([next.executionId]);
      expect(built[0]?.resources.workerLimits).toEqual(limitsOf(600));
    });

    test("a launch reserved with the current limits, or before they were pinned, is left alone", async () => {
      for (const resources of [current, null]) {
        const { backend, run, store } = harness(10, { resources: current });
        running(store, backend, { claimed: true, resources });
        const summary = await run();
        expect(summary.replaced).toEqual([]);
        expect(summary.draining).toEqual([]);
        expect(backend.terminateCalls).toEqual([]);
      }
    });

    test("a stale launch reserved before the pin drains under the turn time its worker was started with", async () => {
      const { backend, run, store } = harness(10, {
        drainDeadlineMs: 60 * 60_000,
        resources: current,
      });
      const { ref, sessionId } = running(
        store,
        backend,
        { claimed: true, resources: null },
        limitsOf(60),
      );
      backend.staleFor.add("exec-1#1");
      store.busySessions.add(sessionId);
      expect((await run()).draining).toEqual([ref]);
      store.elapse(60_000 + DRAIN_FINALIZE_GRACE_MS);
      expect((await run()).drainsOverdue).toEqual([ref]);
    });

    describe("read from the console each pass", () => {
      const unreadable = async (): Promise<WorkerLimits> => {
        throw new InstallationConfigUnavailableError("provider_max_retries");
      };

      test("each pass reads them once, and pins a launch it reserves to that pass's value", async () => {
        let console = limitsOf(600);
        let reads = 0;
        const { backend, run, store } = harness(10, {
          workerLimits: async () => {
            reads += 1;
            return console;
          },
        });
        const [first] = store.addUnassigned(1);
        await run();
        expect(reads).toBe(1);
        console = limitsOf(1200);
        const [second] = store.addUnassigned(1);
        await run();
        expect(reads).toBe(2);
        const pinned = (sessionId: string | undefined) =>
          [...store.executions.values()].find((e) => e.sessionId === sessionId)
            ?.resources?.workerLimits;
        expect(pinned(first)).toEqual(limitsOf(600));
        expect(pinned(second)).toEqual(limitsOf(1200));
        const built = (sessionId: string | undefined) =>
          backend.ensureCalls.find((c) => c.sessionId === sessionId)?.resources
            .workerLimits;
        expect(built(first)).toEqual(limitsOf(600));
        expect(built(second)).toEqual(limitsOf(1200));
      });

      test("limits that cannot be read reserve nothing and replace no running launch", async () => {
        const { backend, records, run, store } = harness(10, {
          workerLimits: unreadable,
        });
        const { sessionId } = running(store, backend, {
          claimed: true,
          resources: pinnedAt(60),
        });
        store.busySessions.add(sessionId);
        store.addUnassigned(1);

        const summary = await run();
        expect(summary.launched).toEqual([]);
        expect(summary.draining).toEqual([]);
        expect(summary.settingsUnread).toBe(true);
        expect(backend.ensureCalls).toEqual([]);
        expect(backend.terminateCalls).toEqual([]);
        expect(store.executions.size).toBe(1);
        expect(
          records.filter((r) => r.message.startsWith("Launches skipped")),
        ).toEqual([
          {
            level: "warn",
            message: "Launches skipped: the worker limits cannot be read",
            fields: { setting: "provider_max_retries" },
          },
        ]);
      });

      test("a launch from before the pin is kept up, not rebuilt, while its limits cannot be read; a pinned one is rebuilt on its own", async () => {
        for (const [resources, rebuilt] of [
          [null, false],
          [pinnedAt(600), true],
        ] as const) {
          const { backend, records, run, store } = harness(10, {
            workerLimits: unreadable,
          });
          const { ref, sessionId } = running(store, backend, {
            claimed: false,
            resources,
          });
          store.unassigned.add(sessionId);
          backend.staleFor.add("exec-1#1");

          await run();
          const held = records.filter((r) =>
            r.message.startsWith("Launch held"),
          );
          if (rebuilt) {
            expect(held).toEqual([]);
            expect(backend.terminateCalls).toEqual([ref]);
            const [build] = backend.ensureCalls.filter(
              (c) => c.executionId === "exec-1",
            );
            expect(build?.resources.workerLimits).toEqual(limitsOf(600));
          } else {
            expect(held).toMatchObject([
              {
                level: "warn",
                message:
                  "Launch held: the worker limits it would start with cannot be read",
                fields: { session_id: sessionId },
              },
            ]);
            // Judged before the teardown: the resource it has stays up.
            expect(backend.terminateCalls).toEqual([]);
            expect(backend.ensureCalls).toEqual([]);
          }
        }
      });

      test("a worker from before the pin whose env names other limits drains past its turn time", async () => {
        const { backend, run, store } = harness(10, {
          drainDeadlineMs: 60 * 60_000,
          workerLimits: async () => limitsOf(600),
        });
        const { ref, sessionId } = running(
          store,
          backend,
          { claimed: true, resources: null },
          limitsOf(60),
        );
        store.busySessions.add(sessionId);
        expect((await run()).draining).toEqual([ref]);
        store.elapse(60_000 + DRAIN_FINALIZE_GRACE_MS);
        const waiting = await run();
        expect(waiting.draining).toEqual([ref]);
        expect(waiting.drainsOverdue).toEqual([]);
        expect(waiting.replaced).toEqual([]);
      });
    });
  });

  describe("worker idle time read from the console each pass", () => {
    const unreadable = async (): Promise<number> => {
      throw new InstallationConfigUnavailableError("worker_idle_sec");
    };

    test("each pass reads it once and builds with that pass's value, storing nothing of it", async () => {
      let console = 600;
      let reads = 0;
      const { backend, run, store } = harness(10, {
        workerIdleSec: async () => {
          reads += 1;
          return console;
        },
      });
      const [first] = store.addUnassigned(1);
      await run();
      expect(reads).toBe(1);
      console = 1200;
      const [second] = store.addUnassigned(1);
      await run();
      expect(reads).toBe(2);
      const built = (sessionId: string | undefined) =>
        backend.ensureCalls.find((c) => c.sessionId === sessionId)
          ?.idleTimeoutSeconds;
      expect(built(first)).toBe(600);
      expect(built(second)).toBe(1200);
      expect([...store.executions.values()].map((e) => e.resources)).toEqual([
        RESOURCES,
        RESOURCES,
      ]);
    });

    test("a changed value replaces no running worker", async () => {
      let console = 600;
      const { backend, run, store } = harness(10, {
        workerIdleSec: async () => console,
      });
      store.addUnassigned(1);
      const [launched] = (await run()).launched;
      console = 1200;
      const after = await run();
      expect(after.replaced).toEqual([]);
      expect(after.draining).toEqual([]);
      expect(backend.terminateCalls).toEqual([]);
      expect(
        backend.ensureCalls.filter(
          (c) => c.executionId === launched?.executionId,
        ),
      ).toHaveLength(1);
    });

    test("left out, a launch carries none and the worker keeps its own default", async () => {
      const { backend, run, store } = harness(10);
      store.addUnassigned(1);
      await run();
      expect(backend.ensureCalls).toHaveLength(1);
      expect(
        backend.ensureCalls.every((c) => !("idleTimeoutSeconds" in c)),
      ).toBe(true);
    });

    test("an idle time that cannot be read reserves nothing, rebuilds nothing, and leaves running workers be", async () => {
      const { backend, records, run, store } = harness(10, {
        workerIdleSec: unreadable,
        workerLimits: async () => ({
          maxTurnSeconds: 600,
          providerMaxRetries: 2,
        }),
      });
      const pinned: ExecutionResources = {
        ...RESOURCES,
        workerLimits: { maxTurnSeconds: 600, providerMaxRetries: 2 },
      };
      const row = store.seedActive({
        claimed: false,
        executionId: "exec-1",
        observedState: "running",
        resources: pinned,
      });
      backend.containers.set("exec-1#1", {
        exited: false,
        generation: 1,
        operationId: row.operationId ?? "op",
        sessionId: row.sessionId,
      });
      store.unassigned.add(row.sessionId);
      backend.staleFor.add("exec-1#1");
      store.addUnassigned(1);

      const summary = await run();
      expect(summary.launched).toEqual([]);
      expect(summary.settingsUnread).toBe(true);
      expect(backend.ensureCalls).toEqual([]);
      expect(backend.terminateCalls).toEqual([]);
      expect(store.executions.size).toBe(1);
      expect(
        records.filter(
          (r) =>
            r.message.startsWith("Launches skipped") ||
            r.message.startsWith("Launch held"),
        ),
      ).toMatchObject([
        {
          level: "warn",
          message:
            "Launch held: the worker limits it would start with cannot be read",
          fields: { session_id: row.sessionId },
        },
        {
          level: "warn",
          message: "Launches skipped: the worker limits cannot be read",
          fields: { setting: "worker_idle_sec" },
        },
      ]);
    });
  });

  test("a stale-isolation replacement does not revoke a credential issued since it was judged", async () => {
    // Every reason is fenced on the credential, not only a mismatch: another
    // pass's `ensureExecution` issues anew without counting a replacement,
    // so a matching count says nothing about the credential.
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent) throw new Error("no intent");
    const row = store.executions.get(intent.executionId);
    if (!row) throw new Error("no row");
    backend.staleFor.add(`${intent.executionId}#1`);
    const fresh = `nonce-${crypto.randomUUID()}`;
    backend.duringInspect = () => {
      row.nonce = fresh;
      backend.duringInspect = null;
    };

    const summary = await run();

    expect(summary.replaced).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
    expect(row.nonce).toBe(fresh);
    expect(row.replacementCount).toBe(0);
    expect(row.pendingReplacement).toBeNull();
    expect(
      records.some((r) => r.level === "info" && r.message.includes("moved on")),
    ).toBe(true);
  });

  test("a stale resource whose replacement cannot be built is left running", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent) throw new Error("no intent");
    const ref = { executionId: intent.executionId, generation: 1 };

    // The upgrade marks it stale, but the image it would be rebuilt from is
    // gone. Tearing it down here would leave the session with no worker and
    // nothing to retry into, so the stale one keeps running.
    backend.staleFor.add(`${intent.executionId}#1`);
    backend.refuseReplacementFor.add(intent.sessionId);
    const summary = await run();

    // A launch that cannot be built is a failed attempt: counted, and the
    // credential the stale resource holds is revoked with the record.
    expect(summary.failedLaunches).toEqual([ref]);
    expect(summary.replaced).toHaveLength(0);
    expect(backend.terminateCalls).toHaveLength(0);
    expect(backend.containers.size).toBe(1);
    expect(backend.ensureCalls).toHaveLength(1);
    expect(store.executions.get(intent.executionId)?.launchFailureCount).toBe(
      1,
    );
    expect(
      records.some((r) => r.message.includes("Replacement would not launch")),
    ).toBe(true);

    // The image comes back. The stale resource can no longer bind, so it is
    // cleared as what the failed attempt left behind — without spending the
    // replacement budget on it — and the backoff holds the rebuild.
    backend.refuseReplacementFor.clear();
    const waiting = await run();
    expect(waiting.launchesBackingOff).toEqual([ref]);
    expect(waiting.replaced).toEqual([]);
    expect(backend.terminateCalls).toHaveLength(1);
    expect(backend.containers.size).toBe(0);

    // Once the backoff allows, the launch is built again.
    store.elapse(60_000);
    const after = await run();
    expect(after.reensured).toEqual([ref]);
    expect(after.replaced).toEqual([]);
    expect(store.executions.get(intent.executionId)?.replacementCount).toBe(0);
    expect(backend.containers.get(`${intent.executionId}#1`)?.nonce).toBe(
      store.executions.get(intent.executionId)?.nonce ?? "missing",
    );
  });

  test("a stale resource the provider will not terminate keeps its slot", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent) throw new Error("no intent");
    const ref = { executionId: intent.executionId, generation: 1 };

    backend.staleFor.add(`${intent.executionId}#1`);
    backend.failTerminateFor.add(`${intent.executionId}#1`);
    const summary = await run();

    expect(summary.reconcileFailed).toEqual([ref]);
    expect(summary.replaced).toHaveLength(0);
    expect(backend.containers.size).toBe(1);
    expect(backend.ensureCalls).toHaveLength(1);
  });

  test("a replacement whose teardown only half happened is finished by the next pass with the same intent", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent) throw new Error("no intent");
    const ref = { executionId: intent.executionId, generation: 1 };
    const name = `${intent.executionId}#1`;

    // `stop` goes through, `rm` does not: the container is left exited.
    backend.staleFor.add(name);
    backend.failRemoveFor.add(name);
    const first = await run();
    expect(first.reconcileFailed).toEqual([ref]);
    expect(first.replaced).toHaveLength(0);
    expect(backend.containers.get(name)?.exited).toBe(true);
    // The intent to rebuild was written before the teardown began.
    const row = store.executions.get(intent.executionId);
    expect(row?.pendingReplacement).toBe("stale_isolation");
    expect(row?.replacementCount).toBe(1);
    expect(row?.slotReleased).toBe(false);
    expect(store.confirmedGone).toEqual([]);

    // The next pass sees an exited container. Without the record it would
    // close the launch and reschedule the session under generation 2.
    backend.failRemoveFor.clear();
    const second = await run();
    expect(second.replaced).toEqual([ref]);
    expect(second.reensured).toEqual([ref]);
    expect(second.terminatedObserved).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    const [again] = backend.ensureCalls.slice(-1);
    expect(again?.executionId).toBe(intent.executionId);
    expect(again?.generation).toBe(1);
    expect(again?.operationId).toBe(intent.operationId);
    expect(backend.containers.size).toBe(1);
    expect(backend.containers.get(name)?.exited).toBe(false);
    expect(store.executions.size).toBe(1);
    expect(row?.pendingReplacement).toBeNull();
    // Finishing the replacement the first pass recorded is not another one.
    expect(row?.replacementCount).toBe(1);
    expect(row?.observedState).toBe("running");

    // Settled: the next pass leaves the replacement alone.
    const third = await run();
    expect(third.replaced).toHaveLength(0);
    expect(third.reensured).toHaveLength(0);
    expect(backend.terminateCalls).toHaveLength(2);
  });

  test("an expired-nonce replacement survives a half teardown and gets a fresh credential", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent) throw new Error("no intent");
    const name = `${intent.executionId}#1`;
    const row = store.executions.get(intent.executionId);
    if (!row?.nonceExpiresAt) throw new Error("no nonce");
    const oldNonce = backend.containers.get(name)?.nonce;
    row.nonceExpiresAt = new Date(Date.now() - 1);

    backend.failRemoveFor.add(name);
    const first = await run();
    expect(first.reconcileFailed).toHaveLength(1);
    expect(row.pendingReplacement).toBe("nonce_expired");

    backend.failRemoveFor.clear();
    const second = await run();
    expect(second.reensured).toEqual([
      { executionId: intent.executionId, generation: 1 },
    ]);
    expect(store.confirmedGone).toEqual([]);
    expect(backend.containers.get(name)?.nonce).not.toBe(oldNonce);
    expect(row.nonceExpiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(row.pendingReplacement).toBeNull();
  });

  test("a control host that died between the record and the teardown loses nothing", async () => {
    const { backend, run, store } = harness();
    // Recorded, never torn down: the stale container is still running.
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "running",
      replacementCount: 1,
      pendingReplacement: "stale_isolation",
    });
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    backend.staleFor.add("exec-1#1");
    const ref = { executionId: "exec-1", generation: 1 };

    const summary = await run();
    expect(summary.replaced).toEqual([ref]);
    expect(summary.reensured).toEqual([ref]);
    expect(store.confirmedGone).toEqual([]);
    const [again] = backend.ensureCalls.slice(-1);
    expect(again?.operationId).toBe(row.operationId ?? undefined);
    expect(row.pendingReplacement).toBeNull();
    // Unlabelled, it cannot be shown to be the old resource, so the
    // replacement is asked for, and counted, again.
    expect(row.replacementCount).toBe(2);
  });

  test("a control host that died after the teardown rebuilds instead of closing the launch", async () => {
    const { backend, run, store } = harness();
    // Torn down, not rebuilt, not recorded: nothing on the provider, and
    // the row still says running. Without the record this is "missing" and
    // would be re-ensured anyway; with the row saying `terminating` it would
    // be read as reclaimed and closed.
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "terminating",
      replacementCount: 1,
      pendingReplacement: "stale_isolation",
    });
    const ref = { executionId: "exec-1", generation: 1 };

    const summary = await run();
    expect(summary.reensured).toEqual([ref]);
    expect(summary.terminatedObserved).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
    const [again] = backend.ensureCalls.slice(-1);
    expect(again?.operationId).toBe(row.operationId ?? undefined);
    expect(row.pendingReplacement).toBeNull();
  });

  test("a replacement that landed before the host died is settled, not rebuilt again", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "running",
      replacementCount: 1,
      pendingReplacement: "stale_isolation",
    });
    // Current contract, running: this is the replacement itself.
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });

    const summary = await run();
    expect(summary.replaced).toHaveLength(0);
    expect(summary.reensured).toHaveLength(0);
    expect(backend.terminateCalls).toEqual([]);
    expect(backend.ensureCalls).toEqual([]);
    expect(row.pendingReplacement).toBeNull();
    expect(row.replacementCount).toBe(1);
  });

  test("a replacement caught on its way out is rebuilt, not settled into an exit", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "running",
      pendingReplacement: "stale_isolation",
      replacementCount: 1,
    });
    // Docker `removing`: the half-torn-down old container, still visible.
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      removing: true,
      sessionId: row.sessionId,
    });
    const ref = { executionId: "exec-1", generation: 1 };

    const summary = await run();
    expect(summary.replaced).toEqual([ref]);
    expect(summary.reensured).toEqual([ref]);
    expect(store.confirmedGone).toEqual([]);
    expect(row.pendingReplacement).toBeNull();
    expect(row.replacementCount).toBe(2);
    expect(backend.containers.get("exec-1#1")?.removing).toBeUndefined();
  });

  test("a replacement created but never started is started, not rebuilt or counted", async () => {
    const { backend, run, store } = harness();
    // The host died between Docker create and start, with the count already
    // at the limit: tearing this one down would strand a startable
    // container behind an exhausted launch.
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "running",
      pendingReplacement: "stale_isolation",
      replacementCount: 3,
    });
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
      started: false,
    });
    const ref = { executionId: "exec-1", generation: 1 };

    const summary = await run();
    expect(summary.reensured).toEqual([ref]);
    expect(summary.replaced).toEqual([]);
    expect(summary.replacementsExhausted).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
    expect(backend.containers.get("exec-1#1")?.started).toBe(true);
    expect(row.pendingReplacement).toBeNull();
    expect(row.replacementCount).toBe(3);
  });

  test("a rebuilt resource the daemon cannot yet show running keeps the intent until it can", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent || !sessionId) throw new Error("no intent");
    const name = `${intent.executionId}#1`;
    const row = store.executions.get(intent.executionId);
    if (!row) throw new Error("no row");

    // Start accepted, post-start inspect comes back `created`: launched,
    // but not yet proven. Settling here would make a container that dies
    // in the next second an ordinary exit.
    backend.staleFor.add(name);
    backend.createPendingFor.add(sessionId);
    const first = await run();
    expect(first.reensured).toEqual([
      { executionId: intent.executionId, generation: 1 },
    ]);
    expect(row.pendingReplacement).toBe("stale_isolation");
    expect(row.replacementCount).toBe(1);

    // Next pass: still `created`, adopted and started, and only then settled.
    backend.createPendingFor.clear();
    const second = await run();
    expect(second.reensured).toHaveLength(1);
    expect(second.replaced).toHaveLength(0);
    expect(backend.containers.get(name)?.started).toBe(true);
    expect(row.pendingReplacement).toBeNull();
    expect(row.replacementCount).toBe(1);
  });

  test("a claimed launch ignores a pending replacement and is closed like any exit", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({
      claimed: true,
      executionId: "exec-1",
      observedState: "running",
      replacementCount: 1,
      pendingReplacement: "stale_isolation",
    });
    backend.containers.set("exec-1#1", {
      exited: true,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });

    const summary = await run();
    expect(summary.terminatedObserved).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(summary.reensured).toHaveLength(0);
    expect(store.confirmedGone).toEqual(["exec-1"]);
    expect(backend.ensureCalls).toEqual([]);
  });

  test("a launch that keeps needing replacement is left alone at the limit", async () => {
    const { backend, records, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent || !sessionId) throw new Error("no intent");
    const ref = { executionId: intent.executionId, generation: 1 };
    const name = `${intent.executionId}#1`;
    const row = store.executions.get(intent.executionId);
    if (!row) throw new Error("no row");

    // Every rebuild comes up and is judged replaceable again, so every pass
    // replaces it. (A rebuild that fails is a launch failure instead, and
    // spends the launch's failure budget, not this one.)
    for (const count of [1, 2, 3]) {
      backend.staleFor.add(name);
      const pass = await run();
      expect(pass.replaced).toEqual([ref]);
      expect(pass.reensured).toEqual([ref]);
      expect(row.replacementCount).toBe(count);
    }
    expect(store.confirmedGone).toEqual([]);

    // DEFAULT_REPLACEMENT_LIMIT rebuilds are spent. Nothing is torn down,
    // nothing is built, nothing is released: the launch keeps its slot and
    // the pass keeps failing until someone looks.
    backend.staleFor.add(name);
    for (const _ of [1, 2]) {
      const exhausted = await run();
      expect(exhausted.replacementsExhausted).toEqual([ref]);
      expect(exhausted.replaced).toHaveLength(0);
      expect(exhausted.reensured).toHaveLength(0);
      expect(exhausted.terminatedObserved).toHaveLength(0);
      expect(exhausted.launched).toHaveLength(0);
    }
    expect(store.confirmedGone).toEqual([]);
    expect(row.replacementCount).toBe(3);
    expect(row.slotReleased).toBe(false);
    expect(backend.containers.get(name)?.exited).toBe(false);
    expect(backend.terminateCalls).toHaveLength(3);
    expect(backend.ensureCalls).toHaveLength(4);
    expect(
      records.filter((r) => r.message.includes("Replacement limit reached")),
    ).toHaveLength(2);
  });

  test("the replacement count survives a settle, so a launch cannot be rebuilt forever", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "running",
      pendingReplacement: null,
      replacementCount: 3,
    });
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    // Rebuilt three times already, judged stale once more.
    backend.staleFor.add("exec-1#1");

    const summary = await run();
    expect(summary.replacementsExhausted).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(backend.terminateCalls).toEqual([]);
    expect(backend.containers.get("exec-1#1")?.exited).toBe(false);
  });

  test("hung unclaimed workers are not waited on, and each replacement is counted once", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(2);
    await run();
    const names = backend.ensureCalls.map((i) => `${i.executionId}#1`);
    const rows = [...store.executions.values()];
    expect(names).toHaveLength(2);
    // Neither answers its SIGTERM: a pass that waited would sit out both
    // stops back to back.
    for (const name of names) {
      backend.staleFor.add(name);
      backend.drainingFor.add(name);
    }

    for (const _ of [1, 2, 3, 4]) {
      const pass = await run();
      expect(pass.replaced).toEqual([]);
      expect(pass.replacementsExhausted).toEqual([]);
      expect(pass.reconcileFailed).toEqual([]);
    }
    expect(backend.terminateOptions.length).toBeGreaterThan(0);
    expect(backend.terminateOptions.every((o) => o.waitForExit === false)).toBe(
      true,
    );
    for (const row of rows) {
      expect(row.pendingReplacement).toBe("stale_isolation");
      expect(row.replacementCount).toBe(1);
    }

    backend.drainingFor.clear();
    const done = await run();
    expect(done.replaced).toHaveLength(2);
    expect(done.reensured).toHaveLength(2);
    for (const row of rows) {
      expect(row.pendingReplacement).toBeNull();
      expect(row.replacementCount).toBe(1);
    }
  });

  /** A replacement rebuilt but not yet seen running, so still pending. */
  async function unsettledRebuild() {
    const fixture = harness();
    const { backend, run, store } = fixture;
    const [sessionId] = store.addUnassigned(1);
    await run();
    const [intent] = backend.ensureCalls;
    if (!intent || !sessionId) throw new Error("no intent");
    const name = `${intent.executionId}#1`;
    const row = store.executions.get(intent.executionId);
    if (!row) throw new Error("no row");
    backend.staleFor.add(name);
    backend.createPendingFor.add(sessionId);
    await run();
    backend.createPendingFor.clear();
    expect(row.pendingReplacement).toBe("stale_isolation");
    expect(row.replacementCount).toBe(1);
    expect(row.nonce).not.toBeNull();
    return { ...fixture, name, row };
  }

  test("an unlabelled unclaimed resource is waited on, so its replacement is counted once", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "running",
    });
    // Built before the credential label: nothing shows a later pass that it
    // is the old resource, so a teardown left stopping would be asked for,
    // and counted, again.
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    backend.staleFor.add("exec-1#1");
    backend.drainingFor.add("exec-1#1");

    for (const _ of [1, 2, 3]) await run();
    expect(backend.terminateOptions[0]?.waitForExit).toBe(true);
    expect(row.replacementCount).toBe(1);
  });

  test("a rebuilt replacement judged again is a new replacement and is counted", async () => {
    const { backend, run, name, row } = await unsettledRebuild();
    backend.staleFor.add(name);
    const again = await run();
    expect(again.replaced).toHaveLength(1);
    expect(row.replacementCount).toBe(2);
  });

  test("a rebuilt replacement a worker binds to while it is judged again is left to it", async () => {
    const { backend, run, store, name, row } = await unsettledRebuild();
    backend.staleFor.add(name);
    backend.duringInspect = () => {
      claimLaunchOf(store, name);
    };
    const raced = await run();
    expect(raced.replaced).toEqual([]);
    expect(backend.containers.has(name)).toBe(true);
    expect(row.replacementCount).toBe(1);
  });

  test("a created-but-never-started resource is started through the same intent", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({ executionId: "exec-1" });
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
      started: false,
    });
    const summary = await run();
    expect(summary.reensured).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(backend.containers.get("exec-1#1")?.started).toBe(true);
    expect(store.executions.get("exec-1")?.observedState).toBe("running");
    // Adopting is not creating: the container's own nonce is still the only
    // credential for this launch, so nothing was issued behind its back.
    expect(store.executions.get("exec-1")?.nonce).toBeNull();
  });

  test("a running resource whose nonce expired before it claimed is replaced", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    const first = container.nonce;

    // The bootstrap door shut and nobody came through it. The container still
    // runs, so without this it would hold its slot and its session for good.
    row.nonceExpiresAt = new Date(Date.now() - 1);
    const summary = await run();

    expect(summary.replaced).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    expect(summary.reensured).toHaveLength(1);
    expect(store.confirmedGone).toEqual([]);
    const replacement = [...backend.containers.values()][0];
    expect(replacement?.nonce).not.toBe(first);
    expect(row.nonceExpiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(
      records.some(
        (r) => r.level === "warn" && r.message.includes("Launch nonce expired"),
      ),
    ).toBe(true);
  });

  test("a running resource whose credential the launch rotated past is replaced", async () => {
    // A create from an earlier pass that landed late, after the registry had
    // already issued again — and no `ensureExecution` in between to judge it
    // (the pass that would have crashed, or lost its lock). The container
    // can never claim with what it holds.
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    const held = container.nonce;
    row.nonce = `nonce-${crypto.randomUUID()}`;

    const summary = await run();

    expect(summary.replaced).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    expect(summary.reensured).toHaveLength(1);
    expect(store.confirmedGone).toEqual([]);
    expect(row.replacementCount).toBe(1);
    expect(row.pendingReplacement).toBeNull();
    const replacement = [...backend.containers.values()][0];
    expect(replacement?.nonce).not.toBe(held);
    expect(fingerprintOf(replacement?.nonce)).toBe(fingerprintOf(row.nonce));
    expect(
      records.some(
        (r) =>
          r.level === "warn" &&
          r.message.includes("credential the launch no longer accepts"),
      ),
    ).toBe(true);
  });

  test("a credential mismatch is not acted on once the launch has moved on", async () => {
    // Another pass (one that still held the lock) replaced the resource and
    // its worker claimed while this pass was out inspecting: the snapshot
    // says mismatch, the registry says bound. The replacement record is
    // refused, and the terminate that would have taken the new worker never
    // runs.
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    row.nonce = `nonce-${crypto.randomUUID()}`;
    backend.duringInspect = () => {
      row.nonce = `nonce-${crypto.randomUUID()}`;
      row.claimed = true;
      backend.duringInspect = null;
    };

    const summary = await run();

    expect(summary.replaced).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(
      records.some((r) => r.level === "info" && r.message.includes("moved on")),
    ).toBe(true);
  });

  test("a replacement built by another pass after the record is not torn down", async () => {
    // The replacement was recorded and, before this pass got to the
    // terminate, a pass that still held the lock replaced the resource and
    // its worker claimed. The teardown is pinned to the resource this pass
    // inspected, so the replacement — the one that is bound — is refused
    // and left running.
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    row.nonce = `nonce-${crypto.randomUUID()}`;
    const replacementNonce = `nonce-${crypto.randomUUID()}`;
    backend.duringTerminate = () => {
      backend.containers.set(name, {
        ...container,
        id: `${container.id}-replacement`,
        nonce: replacementNonce,
      });
      row.nonce = replacementNonce;
      row.claimed = true;
      backend.duringTerminate = null;
    };

    const summary = await run();

    expect(summary.replaced).toEqual([]);
    expect(summary.reconcileFailed).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    expect(store.confirmedGone).toEqual([]);
    expect(backend.containers.get(name)?.nonce).toBe(replacementNonce);
    expect(
      records.some(
        (r) =>
          r.level === "error" &&
          r.message.includes("would not terminate") &&
          (r.fields as { outcome?: string } | undefined)?.outcome ===
            "provider_mismatch",
      ),
    ).toBe(true);
  });

  test("a credential mismatch on a claimed launch is left alone", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name] = [...backend.containers.keys()];
    const row = store.executions.get(name?.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    row.claimed = true;
    row.nonce = `nonce-${crypto.randomUUID()}`;

    const summary = await run();
    expect(summary.replaced).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
  });

  test("a resource without a credential label is not judged by one", async () => {
    const { backend, run, store } = harness();
    const seeded = store.seedActive({
      nonce: "nonce-issued",
      nonceExpiresAt: new Date(Date.now() + NONCE_TTL_MS),
    });
    // A container from before the label: adopted as it always was.
    backend.containers.set(nameOf(seeded), {
      exited: false,
      generation: 1,
      operationId: seeded.operationId ?? "",
      sessionId: seeded.sessionId,
    });

    const summary = await run();
    expect(summary.replaced).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
  });

  test("a resource left running by a pass that died after recording its replacement is replaced, not settled", async () => {
    // `requestReplacement` shut the door and the host died before the
    // teardown: the registry accepts nothing, the old container is still up
    // with its old label. The pending branch would read it as the
    // replacement and settle it, stranding a launch nothing can claim.
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    const held = container.nonce;
    row.nonce = null;
    row.pendingReplacement = "credential_mismatch";
    row.replacementCount = 1;

    const summary = await run();

    expect(summary.replaced).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    expect(row.pendingReplacement).toBeNull();
    expect(row.replacementCount).toBe(1);
    expect(row.nonce).not.toBeNull();
    const replacement = [...backend.containers.values()][0];
    expect(replacement?.nonce).not.toBe(held);
    expect(fingerprintOf(replacement?.nonce)).toBe(fingerprintOf(row.nonce));
    expect(
      records.some((r) => r.message.includes("already running; settled")),
    ).toBe(false);
  });

  test("a credential mismatch does not revoke a credential issued since it was judged", async () => {
    // Another pass rebuilt the resource through `ensureExecution` — which
    // issues anew without counting a replacement — while this pass was out
    // inspecting. The count still matches; only the fingerprint says the
    // snapshot is stale. The record is refused, the fresh credential stands.
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    row.nonce = `nonce-${crypto.randomUUID()}`;
    const fresh = `nonce-${crypto.randomUUID()}`;
    backend.duringInspect = () => {
      row.nonce = fresh;
      backend.duringInspect = null;
    };

    const summary = await run();

    expect(summary.replaced).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
    expect(row.nonce).toBe(fresh);
    expect(row.replacementCount).toBe(0);
    expect(
      records.some((r) => r.level === "info" && r.message.includes("moved on")),
    ).toBe(true);
  });

  test("an expired nonce on a claimed launch is left alone", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name] = [...backend.containers.keys()];
    const row = store.executions.get(name?.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    // A worker already traded the nonce: its expiry says nothing any more.
    row.claimed = true;
    row.nonceExpiresAt = new Date(Date.now() - 1);

    const summary = await run();
    expect(summary.replaced).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
  });

  test("a claim that lands mid-pass keeps its container off the replacement path", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    const claimedNonce = container.nonce;
    row.nonceExpiresAt = new Date(Date.now() - 1);
    // A worker gets through the door after the pass read the rows and before
    // it decides: the expiry the pass is holding is already out of date.
    backend.duringInspect = () => {
      row.claimed = true;
      backend.duringInspect = null;
    };

    const summary = await run();

    expect(summary.replaced).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    // Same container, same credential: the binding it made still stands.
    expect([...backend.containers.keys()]).toEqual([name]);
    expect(row.nonce).toBe(claimedNonce ?? null);
    expect(
      records.some(
        (r) => r.level === "info" && r.message.includes("already been claimed"),
      ),
    ).toBe(true);
  });

  test("a claimed launch whose resource vanished is confirmed gone, never re-created", async () => {
    const { backend, records, run, store } = harness();
    store.seedActive({
      claimed: true,
      executionId: "exec-1",
      observedState: "running",
    });
    const summary = await run();
    expect(store.confirmedGone).toEqual(["exec-1"]);
    expect(summary.terminatedObserved).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(summary.reensured).toEqual([]);
    expect(backend.ensureCalls).toEqual([]);
    expect(
      records.some((r) => r.level === "warn" && r.message.includes("vanished")),
    ).toBe(true);
  });

  test.each([false, true])(
    "the provider is asked for a launch with what its row says of Docker: %p",
    async (docker) => {
      const { backend, run, store } = harness();
      for (const row of [
        { claimed: true, executionId: "vanished", observedState: "running" },
        { desiredState: "terminated", executionId: "killed" },
      ] as const) {
        store.seedActive({ ...row, docker });
      }
      await run();
      expect([...store.confirmedGone].sort()).toEqual(["killed", "vanished"]);
      expect(new Map(backend.dockerSaid)).toEqual(
        new Map([
          ["vanished#1", docker],
          ["killed#1", docker],
        ]),
      );
    },
  );

  test("an exited resource's reclaim does not take a replacement another pass built", async () => {
    // Between the inspect that saw the exit and the terminate, a pass that
    // still held the lock replaced the resource under the same name and its
    // worker bound. The exit was unclaimed, so it was counted as a failed
    // attempt; clearing it is pinned to the exited resource, so the
    // replacement is refused and neither the slot nor the binding is given
    // back.
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    container.exited = true;
    backend.duringTerminate = () => {
      backend.containers.set(name, {
        ...container,
        exited: false,
        id: `${container.id}-replacement`,
      });
      row.claimed = true;
      backend.duringTerminate = null;
    };

    const summary = await run();

    expect(summary.reconcileFailed).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    expect(row.launchFailureCount).toBe(1);
    expect(summary.terminatedObserved).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(row.slotReleased).toBe(false);
    expect(backend.containers.get(name)?.id).toBe(
      `${container.id}-replacement`,
    );
    expect(row.observedState).not.toBe("terminating");
  });

  test("an exited resource's reclaim that races a replacement past the id check keeps the replacement's binding", async () => {
    // The pinned id matched; before the stop and remove by that id, a pass
    // that still held the lock removed the exited resource, built a
    // replacement under the same name and its worker bound. The stop and
    // remove answer 404, which reads as done. The unclaimed exit was counted
    // as a failed attempt, not confirmed as an exit, so there is no release
    // for the replacement's binding to be lost to.
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    container.exited = true;
    backend.afterPinCheck = () => {
      backend.containers.delete(name);
      // The create path issues before it creates, as the real backend does.
      row.nonce = `nonce-${crypto.randomUUID()}`;
      backend.containers.set(name, {
        ...container,
        exited: false,
        id: `${container.id}-replacement`,
        nonce: row.nonce,
      });
      row.claimed = true;
      backend.afterPinCheck = null;
    };

    const summary = await run();

    expect(backend.terminateCalls).toHaveLength(1);
    expect(summary.terminatedObserved).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(row.slotReleased).toBe(false);
    expect(row.claimed).toBe(true);
    expect(backend.containers.get(name)?.id).toBe(
      `${container.id}-replacement`,
    );

    // The next pass sees what the launch runs now and leaves it be.
    const next = await run();
    expect(next.terminatedObserved).toEqual([]);
    expect(row.slotReleased).toBe(false);
    expect(row.observedState).toBe("running");
  });

  test("an exited resource's reclaim that finds the name empty mid-replacement keeps the launch", async () => {
    // Between the other pass's delete and its create the name resolves to
    // nothing, so the terminate says `absent`. The unclaimed exit was counted
    // as a failed attempt rather than confirmed, so the launch the other pass
    // is rebuilding keeps its slot.
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    container.exited = true;
    const replacementNonce = `nonce-${crypto.randomUUID()}`;
    backend.duringTerminate = () => {
      backend.containers.delete(name);
      row.nonce = replacementNonce;
      backend.duringTerminate = null;
    };

    const summary = await run();

    expect(summary.terminatedObserved).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(row.slotReleased).toBe(false);

    // The other pass finishes its create and the worker binds; the launch
    // still holds the slot the binding needs.
    backend.containers.set(name, {
      ...container,
      exited: false,
      id: `${container.id}-replacement`,
      nonce: replacementNonce,
    });
    row.claimed = true;
    const next = await run();
    expect(next.terminatedObserved).toEqual([]);
    expect(row.slotReleased).toBe(false);
    expect(row.observedState).toBe("running");
  });

  test("a resource marked terminating that is absent mid-replacement is not confirmed on the old row", async () => {
    // The row was read as `terminating`; by the inspect, another pass had
    // removed the resource and issued the replacement's credential. Absent
    // on its own would read as "the previous pass removed it".
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    row.observedState = "terminating";
    backend.duringInspect = () => {
      backend.containers.delete(name);
      row.nonce = `nonce-${crypto.randomUUID()}`;
      backend.duringInspect = null;
    };

    const summary = await run();

    expect(summary.terminatedObserved).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(store.supersededConfirms).toEqual([row.executionId]);
    expect(row.slotReleased).toBe(false);
  });

  test("an absent resource whose launch a worker bound since is not confirmed on the credential alone", async () => {
    // The row was read `terminating`, unclaimed, naming a credential a
    // create had already issued and not yet built. By the confirmation that
    // create has landed and its worker bound — on the very credential the
    // row named, so the fingerprint matches; the claim this pass never saw
    // is what refuses it.
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    backend.containers.delete(name);
    row.observedState = "terminating";
    row.nonce = `nonce-${crypto.randomUUID()}`;
    const issued = row.nonce;
    store.duringConfirm = () => {
      backend.containers.set(name, {
        ...container,
        id: `${container.id}-replacement`,
        nonce: issued,
      });
      row.claimed = true;
      store.duringConfirm = null;
    };

    const summary = await run();

    expect(summary.terminatedObserved).toEqual([]);
    expect(store.confirmedGone).toEqual([]);
    expect(store.supersededConfirms).toEqual([row.executionId]);
    expect(row.slotReleased).toBe(false);
    expect(row.claimed).toBe(true);
  });

  test("a kill confirms a launch whose replacement is still pending", async () => {
    // A replacement recorded, then a terminate: the launch is killed, not
    // rebuilt, and nothing holds its slot for a rebuild that will not come.
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name] = [...backend.containers.keys()];
    const row = store.executions.get(name?.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    row.pendingReplacement = "stale_isolation";
    row.replacementCount = 1;
    row.desiredState = "terminated";

    const summary = await run();

    expect(summary.killed).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    expect(row.slotReleased).toBe(true);
    expect(backend.containers.has(name ?? "")).toBe(false);
  });

  test("a replacement names its new incarnation before the resource exists", async () => {
    // What a worker could bind to is only ever created after the launch row
    // names it, so a pass still holding the old resource's incarnation can
    // never confirm the new one's binding away, however early it claims.
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, before] = [...backend.containers.entries()][0] ?? [];
    if (!name || !before) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    const oldIncarnation = { nonceFingerprint: fingerprintOf(before.nonce) };
    backend.staleFor.add(name);
    let namedBeforeCreate: string | null | undefined;
    backend.duringEnsure = () => {
      // The create has not happened yet: the old one is torn down, the new
      // one not built.
      expect(backend.containers.has(name)).toBe(false);
      namedBeforeCreate = fingerprintOf(row.nonce);
    };

    const summary = await run();

    expect(summary.replaced).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    const after = backend.containers.get(name);
    expect(after?.id).not.toBe(before.id);
    // The fake issues inside ensure, before it stores the container.
    expect(namedBeforeCreate).toBeNull();
    expect(fingerprintOf(row.nonce)).toBe(fingerprintOf(after?.nonce));
    expect(fingerprintOf(row.nonce)).not.toBe(oldIncarnation.nonceFingerprint);
    row.claimed = true;
    expect(
      await store.confirmExecutionGone(
        row.executionId,
        new Date(),
        oldIncarnation,
      ),
    ).toBe("superseded");
    expect(row.slotReleased).toBe(false);
  });

  test("an exited resource whose removal fails stays live and is retried", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    claimLaunchOf(store, name);
    container.exited = true;
    backend.failTerminateFor.add(name);

    const first = await run();
    expect(first.terminatedObserved).toEqual([]);
    expect(first.reclaimFailed).toHaveLength(1);
    expect(backend.containers.has(name)).toBe(true);
    expect([...store.executions.values()][0]?.observedState).not.toBe(
      "terminated",
    );
    expect(
      records.some(
        (r) => r.level === "error" && r.message.includes("Reclaiming"),
      ),
    ).toBe(true);
    // The slot is still held, so nothing new is launched meanwhile.
    expect(first.launched).toEqual([]);

    backend.failTerminateFor.clear();
    const second = await run();
    expect(second.terminatedObserved).toHaveLength(1);
    expect(backend.containers.has(name)).toBe(false);
    expect([...store.executions.values()][0]?.observedState).toBe("terminated");
  });

  test("a generation mismatch on reclaim keeps the slot occupied", async () => {
    const { backend, records, run, store } = harness(1);
    store.addUnassigned(2);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    claimLaunchOf(store, name);
    container.exited = true;
    backend.mismatchTerminateFor.add(name);

    const summary = await run();
    expect(summary.terminatedObserved).toEqual([]);
    expect(summary.reclaimFailed).toHaveLength(1);
    expect(summary.launched).toEqual([]);
    expect([...store.executions.values()][0]?.observedState).toBe(
      "terminating",
    );
    expect(
      records.some(
        (r) =>
          r.level === "error" &&
          r.message.includes("left it in place") &&
          (r.fields as { outcome?: string } | undefined)?.outcome ===
            "generation_mismatch",
      ),
    ).toBe(true);
  });

  test("an absent resource after a terminating mark is recorded terminated, not relaunched", async () => {
    const { backend, run, store } = harness();
    // Previous pass: marked terminating, removed the container, then crashed.
    store.seedActive({ executionId: "exec-1", observedState: "terminating" });
    const summary = await run();
    expect(summary.terminatedObserved).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(summary.reensured).toEqual([]);
    expect(backend.ensureCalls).toEqual([]);
    expect(store.executions.get("exec-1")?.observedState).toBe("terminated");
  });

  test("a resource whose launch already gave its slot back is an orphan", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({
      executionId: "exec-1",
      observedState: "terminated",
      slotReleased: true,
    });
    backend.containers.set("exec-1#1", {
      exited: true,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    const summary = await run();
    expect(summary.orphansTerminated).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(backend.containers.size).toBe(0);
  });

  test("a terminated observation does not free the slot; only confirming it gone does", async () => {
    const { backend, run, store } = harness(1);
    // Two sessions, one slot: the second can only start once the first
    // launch's slot comes back, and the ledger is the launch row alone.
    store.addUnassigned(2);
    const first = await run();
    expect(first.launched).toHaveLength(1);

    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    // A row recorded terminated by hand is not a released slot.
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    row.observedState = "terminated";
    expect((await run()).launched).toEqual([]);

    row.claimed = true;
    container.exited = true;
    const third = await run();
    expect(store.confirmedGone).toEqual([row.executionId]);
    expect(third.terminatedObserved).toHaveLength(1);
    expect(third.launched).toHaveLength(1);
  });

  test("the store refuses a reservation past the slot limit even when the pass thought a slot was free", async () => {
    const { backend, run, store } = harness(2);
    store.addUnassigned(3);
    // Another pass took a slot between this pass's demand check and reserve.
    const original = store.reserveLaunch.bind(store);
    let injected = false;
    store.reserveLaunch = async (input) => {
      if (!injected) {
        injected = true;
        store.seedActive({ observedState: "running" });
      }
      return original(input);
    };
    const summary = await run();
    expect(summary.launched).toHaveLength(1);
    expect(store.executions.size).toBe(2);
    expect(backend.containers.size).toBe(1);
  });

  test("a resource with no launch intent is logged and terminated", async () => {
    const { backend, records, run, store } = harness();
    backend.containers.set("exec-ghost#4", {
      exited: false,
      generation: 4,
      operationId: "op-ghost",
      sessionId: "session-ghost",
    });
    const summary = await run();
    expect(summary.orphansTerminated).toEqual([
      { executionId: "exec-ghost", generation: 4 },
    ]);
    expect(backend.containers.has("exec-ghost#4")).toBe(false);
    expect(store.executions.size).toBe(0);
    expect(
      records.find((r) => r.message.includes("no launch intent")),
    ).toMatchObject({
      level: "warn",
      fields: expect.objectContaining({
        execution_id: "exec-ghost",
        generation: 4,
        session_id: "session-ghost",
      }),
    });
  });

  test("a resource whose generation does not match its row is an orphan", async () => {
    const { backend, run, store } = harness();
    const row = store.seedActive({ executionId: "exec-1", generation: 2 });
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      operationId: "stale",
      sessionId: row.sessionId,
    });
    const summary = await run();
    // Generation 2 had no resource, so it was re-ensured, and the stale
    // generation-1 container was terminated as an orphan.
    expect(summary.orphansTerminated).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(summary.reensured).toEqual([
      { executionId: "exec-1", generation: 2 },
    ]);
  });

  test("an orphan the provider will not terminate still occupies a slot", async () => {
    const { backend, run, store } = harness(1);
    backend.containers.set("stray#1", {
      exited: false,
      generation: 1,
      operationId: "op-stray",
      sessionId: "s-stray",
    });
    backend.mismatchTerminateFor.add("stray#1");
    store.addUnassigned(1);

    const summary = await run();
    expect(summary.orphansTerminated).toEqual([]);
    expect(summary.orphansUnresolved).toEqual([
      { executionId: "stray", generation: 1 },
    ]);
    expect(summary.launched).toEqual([]);
    expect(backend.containers.size).toBe(1);

    backend.mismatchTerminateFor.clear();
    const next = await run();
    expect(next.orphansTerminated).toHaveLength(1);
    expect(next.launched).toHaveLength(1);
  });

  test("a busy orphan is not waited on, and holds its slot until it is gone", async () => {
    const { backend, records, run, store } = harness(1);
    backend.containers.set("stray#1", {
      exited: false,
      generation: 1,
      operationId: "op-stray",
      sessionId: "s-stray",
    });
    backend.drainingFor.add("stray#1");
    store.addUnassigned(1);

    const summary = await run();
    expect(summary.orphansStopping).toEqual([
      { executionId: "stray", generation: 1 },
    ]);
    expect(summary.orphansUnresolved).toEqual([]);
    expect(summary.launched).toEqual([]);
    expect(records.filter((r) => r.level === "error")).toEqual([]);

    backend.drainingFor.clear();
    const next = await run();
    expect(next.orphansTerminated).toHaveLength(1);
    expect(next.launched).toHaveLength(1);
  });

  test("another backend's intent is never recreated on this provider", async () => {
    const { backend, run, store } = harness();
    store.seedActive({ backend: "kubernetes", observedState: "running" });
    const summary = await run();
    expect(summary.activeBefore).toBe(0);
    expect(summary.reensured).toEqual([]);
    expect(backend.ensureCalls).toEqual([]);
    expect(backend.containers.size).toBe(0);
  });

  test("a resource that dies right after launch is a failed launch, not a success", async () => {
    const { backend, records, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.exitOnStartFor.add(sessionId);

    const summary = await run();
    expect(summary.launched).toEqual([]);
    expect(summary.failedLaunches).toHaveLength(1);
    expect(
      records.some(
        (r) => r.level === "error" && r.message.includes("right after launch"),
      ),
    ).toBe(true);
    const [row] = store.executions.values();
    if (!row) throw new Error("no row");
    expect(row.launchFailureCount).toBe(1);
    // The launch still holds its slot. The next pass clears the dead
    // resource as its own — no orphan, no exit, and not counted twice — and
    // waits out the backoff before building it again.
    backend.exitOnStartFor.clear();
    const next = await run();
    expect(next.terminatedObserved).toEqual([]);
    expect(next.orphansTerminated).toEqual([]);
    expect(next.launchesBackingOff).toHaveLength(1);
    expect(store.confirmedGone).toEqual([]);
    expect(backend.containers.size).toBe(0);
    expect(row.launchFailureCount).toBe(1);

    store.elapse(60_000);
    const retried = await run();
    expect(retried.reensured).toHaveLength(1);
    expect(row.generation).toBe(1);
    expect(store.executions.size).toBe(1);
  });

  test("an orphan whose termination throws is unresolved and holds a slot", async () => {
    const { backend, records, run, store } = harness(1);
    backend.containers.set("stray#1", {
      exited: false,
      generation: 1,
      operationId: "op-stray",
      sessionId: "s-stray",
    });
    backend.failTerminateFor.add("stray#1");
    store.addUnassigned(1);

    const summary = await run();
    expect(summary.orphansUnresolved).toEqual([
      { executionId: "stray", generation: 1 },
    ]);
    expect(summary.launched).toEqual([]);
    expect(
      records.some((r) => r.level === "error" && r.message.includes("orphan")),
    ).toBe(true);
  });

  test("a legacy row without an intent is inspected and closed, never relaunched", async () => {
    const { backend, run, store } = harness();
    const gone = store.seedActive({
      executionId: "legacy-gone",
      observedState: "running",
      operationId: null,
    });
    const exited = store.seedActive({
      executionId: "legacy-exited",
      observedState: "running",
      operationId: null,
    });
    backend.containers.set("legacy-exited#1", {
      exited: true,
      generation: 1,
      operationId: "op-old",
      sessionId: exited.sessionId,
    });

    const summary = await run();
    expect(backend.ensureCalls).toEqual([]);
    expect(summary.terminatedObserved.map((r) => r.executionId).sort()).toEqual(
      ["legacy-exited", "legacy-gone"],
    );
    expect(store.executions.get(gone.executionId)?.observedState).toBe(
      "terminated",
    );
    expect(backend.containers.size).toBe(0);
  });

  test("a failed launch keeps the intent and is retried next pass", async () => {
    const { backend, records, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.failEnsureFor.add(sessionId);

    const first = await run();
    expect(first.failedLaunches).toHaveLength(1);
    expect(first.launched).toHaveLength(0);
    const [row] = store.executions.values();
    expect(row?.observedState).toBe("unknown");
    expect(
      records.some((r) => r.level === "error" && r.message.includes("kept")),
    ).toBe(true);

    expect(row?.launchFailureCount).toBe(1);

    // Too soon: the pass leaves it alone and says so.
    backend.failEnsureFor.clear();
    const early = await run();
    expect(early.launchesBackingOff).toHaveLength(1);
    expect(early.reensured).toHaveLength(0);
    expect(backend.ensureCalls).toHaveLength(1);

    store.elapse(30_000);
    const second = await run();
    expect(second.reensured).toHaveLength(1);
    expect(second.launched).toHaveLength(0);
    expect(store.executions.size).toBe(1);
    expect(backend.containers.size).toBe(1);
  });

  test("a create the daemon never answered is adopted by the next pass, not counted", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.unansweredFor.set(sessionId, "created");

    const first = await run();
    expect(first.failedLaunches).toHaveLength(1);
    expect(first.launched).toHaveLength(0);
    const [row] = store.executions.values();
    const [container] = backend.containers.values();
    expect(row?.observedState).toBe("unknown");
    expect(row?.launchFailureCount).toBe(0);
    expect(store.launchFailures).toEqual([]);
    // The credential the container was built with is still the accepted one.
    expect(row?.nonce).toBe(container?.nonce ?? "missing");

    // No backoff to wait out: the next pass inspects, finds the container
    // the create left behind, and starts it rather than building another.
    const second = await run();
    expect(second.failedLaunches).toEqual([]);
    expect(second.reensured).toHaveLength(1);
    expect(backend.terminateCalls).toEqual([]);
    expect(backend.containers.size).toBe(1);
    expect(container?.started).toBe(true);
    expect(row?.observedState).toBe("running");
    expect(row?.launchFailureCount).toBe(0);
    expect(row?.nonce).toBe(container?.nonce ?? "missing");
  });

  test("a start the daemon never answered but carried out is recorded running next pass", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.unansweredFor.set(sessionId, "created");
    await run();
    const [container] = backend.containers.values();
    if (!container) throw new Error("no container");
    container.started = true;

    const second = await run();
    expect(second.failedLaunches).toEqual([]);
    expect(second.reensured).toEqual([]);
    expect(backend.ensureCalls).toHaveLength(1);
    expect(store.executions.values().next().value?.observedState).toBe(
      "running",
    );
    expect(store.launchFailures).toEqual([]);
  });

  test("an unanswered create that never took is counted by the next pass, and bounded", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.unansweredFor.set(sessionId, "not_created");

    const first = await run();
    expect(first.failedLaunches).toHaveLength(1);
    expect(backend.containers.size).toBe(0);
    expect(store.launchFailures).toEqual([]);

    // Inspect finds nothing: the create failed after all.
    const second = await run();
    expect(second.reensured).toEqual([]);
    expect(backend.ensureCalls).toHaveLength(1);
    const [row] = store.executions.values();
    expect(row?.launchFailureCount).toBe(1);
    expect(row?.nonce).toBeNull();
    expect(store.launchFailures[0]?.error).toContain("never answered");

    // A create that never takes runs into the limit like any failure.
    for (let pass = 0; pass < 2 * DEFAULT_LAUNCH_FAILURE_LIMIT; pass += 1) {
      store.elapse(11 * 60_000);
      await run();
    }
    expect(store.quarantined.has(sessionId)).toBe(true);
    expect(row?.launchFailureCount).toBe(DEFAULT_LAUNCH_FAILURE_LIMIT);
  });

  test("an unanswered create that lands after its failure was counted is torn down, not adopted", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.unansweredFor.set(sessionId, "not_created");
    await run();
    await run();
    const [row] = store.executions.values();
    const [intent] = backend.ensureCalls;
    if (!row || !intent) throw new Error("no launch");
    expect(row.launchFailureCount).toBe(1);
    // The daemon carries the lost create out after all, with the credential
    // the failure record revoked.
    backend.containers.set(nameOf(intent), {
      exited: false,
      generation: intent.generation,
      id: "ctr-late",
      nonce: "nonce-revoked",
      operationId: intent.operationId,
      sessionId,
    });
    backend.unansweredFor.clear();
    store.elapse(11 * 60_000);
    await run();
    expect(backend.terminateCalls).toHaveLength(1);
    expect(row.launchFailureCount).toBe(1);
  });

  test("a pass that cannot take the lock does nothing and says so", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(2);
    store.locked = true;
    const summary = await run();
    expect(summary.skipped).toBe(true);
    expect(summary.launched).toEqual([]);
    expect(backend.ensureCalls).toEqual([]);
    expect(records.some((r) => r.message.includes("holds the lock"))).toBe(
      true,
    );

    store.locked = false;
    const next = await run();
    expect(next.skipped).toBe(false);
    expect(next.launched).toHaveLength(2);
    expect(store.locked).toBe(false);
  });

  test("the lock is released even when the pass throws", async () => {
    const { run, store } = harness();
    store.failList = true;
    await expect(run()).rejects.toThrow("database down");
    expect(store.locked).toBe(false);
  });

  test("a pass whose lock connection drops stops before tearing anything down", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(2);
    await run();
    for (const container of backend.containers.values()) {
      container.exited = true;
    }
    // Lost while the pass is out at the provider: another pass may now be
    // judging the same rows.
    backend.duringInspect = () => {
      store.loseLock();
      backend.duringInspect = null;
    };
    const ensuresBefore = backend.ensureCalls.length;

    await expect(run()).rejects.toThrow("pass lock connection ended");

    expect(backend.terminateCalls).toEqual([]);
    expect(backend.ensureCalls).toHaveLength(ensuresBefore);
    expect(store.confirmedGone).toEqual([]);
    expect([...store.executions.values()].every((e) => !e.slotReleased)).toBe(
      true,
    );
    // Nothing is marked on the way out either.
    expect([...store.executions.values()].map((e) => e.observedState)).toEqual([
      "running",
      "running",
    ]);
    expect(store.locked).toBe(false);
  });

  test("a lock lost after the last change still fails the pass", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.clear();
    store.addUnassigned(1);
    backend.duringEnsure = () => {
      store.loseLock();
      delete backend.duringEnsure;
    };

    await expect(run()).rejects.toThrow("pass lock connection ended");
    expect(store.locked).toBe(false);
  });

  test("a stop request ends the pass before its next reservation and releases the lock", async () => {
    const stop = new AbortController();
    const { backend, run, store } = harness(10, { stop: stop.signal });
    store.addUnassigned(3);
    backend.duringEnsure = () => {
      stop.abort(new Error("SIGTERM received; the pass stopped early"));
      delete backend.duringEnsure;
    };

    await expect(run()).rejects.toThrow("the pass stopped early");
    // The launch in flight finished its call; nothing was reserved after it.
    expect(backend.ensureCalls).toHaveLength(1);
    expect(store.executions.size).toBe(1);
    expect(store.locked).toBe(false);
  });

  test("workspace reclaim stops when its lock connection drops", async () => {
    const { backend, reclaim, store } = harness();
    backend.workspaces.set("ap-ws-a", "session-a");
    backend.workspaces.set("ap-ws-b", "session-b");
    const list = backend.listWorkspaces;
    backend.listWorkspaces = async () => {
      store.loseLock();
      return (await list?.()) ?? [];
    };

    await expect(reclaim()).rejects.toThrow("pass lock connection ended");
    expect([...backend.workspaces.keys()]).toEqual(["ap-ws-a", "ap-ws-b"]);
  });

  test("one row's inspect failure does not stop the rest of the pass", async () => {
    const { backend, records, run, store } = harness();
    const bad = store.seedActive({
      executionId: "exec-bad",
      observedState: "running",
    });
    const good = store.seedActive({
      executionId: "exec-good",
      observedState: "running",
    });
    backend.containers.set("exec-good#1", {
      exited: false,
      generation: 1,
      operationId: good.operationId ?? "op",
      sessionId: good.sessionId,
    });
    backend.failInspectFor.add(bad.executionId);
    store.addUnassigned(1);

    const summary = await run();
    expect(summary.reconcileFailed).toEqual([
      { executionId: "exec-bad", generation: 1 },
    ]);
    expect(summary.launched).toHaveLength(1);
    expect(store.executions.get("exec-bad")?.observedState).toBe("running");
    expect(
      records.some(
        (r) => r.level === "error" && r.message.includes("Reconciling"),
      ),
    ).toBe(true);
  });

  test("a kill intent tears the resource down before anything else and confirms it gone once", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    launch.desiredState = "terminated";
    launch.claimed = true;
    // A terminate also blocks dispatch, so the session is not waiting.
    store.unassigned.delete(launch.sessionId);

    const summary = await run();
    expect(summary.killed).toEqual([
      { executionId: launch.executionId, generation: launch.generation },
    ]);
    expect(summary.terminatedObserved).toEqual(summary.killed);
    expect(backend.terminateCalls).toEqual(summary.killed);
    expect(backend.containers.size).toBe(0);
    expect(store.confirmedGone).toEqual([launch.executionId]);
    expect(launch.slotReleased).toBe(true);
    // Not inspected, not re-ensured: the intent is to remove it.
    expect(backend.ensureCalls).toHaveLength(1);
    expect(
      records.some(
        (r) => r.message === "Execution killed on request; resource removed",
      ),
    ).toBe(true);
  });

  test("a kill still stopping past the stop deadline fails the pass", async () => {
    const { backend, records, run, store } = harness(10, {
      stopDeadlineMs: 60_000,
    });
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    const ref = { executionId: launch.executionId, generation: 1 };
    launch.desiredState = "terminated";
    launch.claimed = true;
    store.unassigned.delete(launch.sessionId);
    // The daemon answers inspects but never takes the stop.
    backend.drainingFor.add(`${launch.executionId}#1`);

    const asked = await run();
    expect(asked.killsStopping).toEqual([ref]);
    expect(asked.killFailed).toEqual([]);
    expect(launch.observedState).toBe("terminating");
    const firstAsked = launch.observedAt;

    // Asking again within the deadline is still a stop in progress, and
    // does not move the time the first one went out.
    const within = await run();
    expect(within.killsStopping).toEqual([ref]);
    expect(within.killFailed).toEqual([]);
    expect(launch.observedAt).toBe(firstAsked);

    if (!launch.observedAt) throw new Error("no first stop time");
    launch.observedAt = new Date(launch.observedAt.getTime() - 61_000);
    const overdue = await run();
    expect(overdue.killFailed).toEqual([ref]);
    expect(overdue.killsStopping).toEqual([]);
    expect(
      records.some(
        (r) =>
          r.level === "error" &&
          r.message === "Kill still stopping past the stop deadline",
      ),
    ).toBe(true);

    backend.drainingFor.clear();
    const confirmed = await run();
    expect(confirmed.killed).toEqual([ref]);
    expect(store.confirmedGone).toEqual([launch.executionId]);
  });

  test("a kill's deadline does not start from another resource's teardown", async () => {
    const { backend, run, store } = harness(10, { stopDeadlineMs: 60_000 });
    // An earlier resource of this launch was being reclaimed long ago; the
    // one the kill now stops is another.
    const row = store.seedActive({
      claimed: true,
      desiredState: "terminated",
      executionId: "exec-1",
      observedAt: new Date(Date.now() - 10 * 60_000),
      observedState: "terminating",
      providerRef: "ctr-old",
    });
    backend.containers.set("exec-1#1", {
      exited: false,
      generation: 1,
      id: "ctr-new",
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    backend.drainingFor.add("exec-1#1");

    const asked = await run();
    expect(asked.killFailed).toEqual([]);
    expect(asked.killsStopping).toEqual([
      { executionId: "exec-1", generation: 1 },
    ]);
    expect(row.providerRef).toBe("ctr-new");
    expect(row.observedAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  test("a kill does not wait on a worker draining its turn, and a later pass confirms it gone", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    const ref = { executionId: launch.executionId, generation: 1 };
    launch.desiredState = "terminated";
    launch.claimed = true;
    store.unassigned.delete(launch.sessionId);
    backend.drainingFor.add(`${launch.executionId}#1`);

    const asked = await run();
    expect(asked.killsStopping).toEqual([ref]);
    expect(asked.killed).toEqual([]);
    expect(asked.killFailed).toEqual([]);
    expect(backend.containers.size).toBe(1);
    expect(store.confirmedGone).toEqual([]);
    expect(launch.slotReleased).toBe(false);
    expect(records.filter((r) => r.level === "error")).toEqual([]);

    // The daemon's SIGKILL, or the worker's own exit, ends the drain.
    backend.drainingFor.clear();
    const confirmed = await run();
    expect(confirmed.killsStopping).toEqual([]);
    expect(confirmed.killed).toEqual([ref]);
    expect(backend.containers.size).toBe(0);
    expect(store.confirmedGone).toEqual([launch.executionId]);
    expect(launch.slotReleased).toBe(true);
  });

  test("a kill that commits while the pass is out at the provider is honoured, not re-ensured", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    // The resource is gone and the row still says running: the pass would
    // re-create it, but a terminate lands during its inspect.
    backend.containers.clear();
    store.unassigned.delete(launch.sessionId);
    backend.duringInspect = () => {
      launch.desiredState = "terminated";
    };

    const summary = await run();
    expect(summary.reensured).toEqual([]);
    expect(summary.killed).toHaveLength(1);
    expect(backend.ensureCalls).toHaveLength(1);
    expect(launch.slotReleased).toBe(true);
  });

  test("a kill that commits while a live resource is being inspected is carried out this pass", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    store.unassigned.delete(launch.sessionId);
    backend.duringInspect = () => {
      launch.desiredState = "terminated";
    };

    const summary = await run();
    expect(summary.killed).toHaveLength(1);
    expect(summary.terminatedObserved).toHaveLength(1);
    expect(launch.slotReleased).toBe(true);
    expect(backend.containers.size).toBe(0);
  });

  test("a kill that commits while the first launch is being created takes it down in the same pass", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    backend.duringEnsure = (intent) => {
      const row = store.executions.get(intent.executionId);
      if (!row) throw new Error("launch row missing during ensure");
      row.desiredState = "terminated";
    };

    const summary = await run();
    // Asked to go before the create got its credential: nothing is built,
    // nothing counted, and the kill still lands this pass.
    expect(summary.launched).toHaveLength(0);
    expect(summary.failedLaunches).toHaveLength(0);
    expect(summary.killed).toHaveLength(1);
    expect(backend.containers.size).toBe(0);
    const [launch] = [...store.executions.values()];
    expect(launch?.slotReleased).toBe(true);
    expect(launch?.launchFailureCount).toBe(0);
  });

  test("a kill that commits while the resource is being re-created takes it down again", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    backend.containers.clear();
    store.unassigned.delete(launch.sessionId);
    backend.duringEnsure = () => {
      launch.desiredState = "terminated";
    };

    const summary = await run();
    expect(summary.reensured).toHaveLength(0);
    expect(summary.failedLaunches).toHaveLength(0);
    expect(summary.killed).toHaveLength(1);
    expect(launch.slotReleased).toBe(true);
    expect(launch.launchFailureCount).toBe(0);
    expect(backend.containers.size).toBe(0);
  });

  test("a kill the provider will not carry out keeps the slot and is retried next pass", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    launch.desiredState = "terminated";
    backend.failTerminateFor.add(nameOf(launch));

    const failed = await run();
    expect(failed.killFailed).toEqual([
      { executionId: launch.executionId, generation: launch.generation },
    ]);
    expect(failed.killed).toEqual([]);
    expect(launch.slotReleased).toBe(false);
    expect(store.confirmedGone).toEqual([]);
    expect(failed.launched).toEqual([]);

    backend.failTerminateFor.clear();
    const retried = await run();
    expect(retried.killed).toHaveLength(1);
    expect(launch.slotReleased).toBe(true);
  });

  test("a kill whose resource is already absent still confirms the execution gone", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [launch] = [...store.executions.values()];
    if (!launch) throw new Error("nothing launched");
    launch.desiredState = "terminated";
    backend.containers.clear();

    const summary = await run();
    expect(summary.killed).toHaveLength(1);
    expect(store.confirmedGone).toEqual([launch.executionId]);
    expect(summary.reensured).toEqual([]);
  });

  test("terminate receipts past the deadline are reported unknown, later ones are left alone", async () => {
    const { run, store } = harness();
    const start = new Date("2026-09-23T00:00:00.000Z");
    let clock = start;
    const summaryOf = () =>
      runScheduler({
        backend: new FakeBackend(),
        image: "worker:test",
        installedIsolation: INSTALLED,
        logger: recordingLogger().logger,
        now: () => clock,
        resources: RESOURCES,
        slotLimit: 10,
        store,
      });
    store.terminateReceipts.push(
      { createdAt: start, status: "accepted" },
      { createdAt: new Date(start.getTime() + 10_000), status: "accepted" },
    );
    clock = new Date(start.getTime() + 29_999);
    expect((await summaryOf()).terminationsOverdue).toBe(0);
    clock = new Date(start.getTime() + 30_000);
    expect((await summaryOf()).terminationsOverdue).toBe(1);
    expect(store.terminateReceipts.map((r) => r.status)).toEqual([
      "unknown",
      "accepted",
    ]);
    await run();
  });

  test("rejects a negative or fractional slot limit", async () => {
    const { backend, store } = harness();
    const { logger } = recordingLogger();
    for (const slotLimit of [-1, 1.5]) {
      await expect(
        runScheduler({
          backend,
          image: "worker:test",
          installedIsolation: INSTALLED,
          logger,
          resources: RESOURCES,
          slotLimit,
          store,
        }),
      ).rejects.toThrow("slotLimit");
    }
  });
});

describe("runScheduler launch failures", () => {
  /** Past any backoff the default schedule can hand out. */
  const PAST_ANY_BACKOFF = 11 * 60_000;

  function sessionOf(store: MemoryStore, ref: ExecutionRef): string {
    const row = store.executions.get(ref.executionId);
    if (!row) throw new Error(`no row for ${ref.executionId}`);
    return row.sessionId;
  }

  test("two launches that always fail give their slots back to a healthy session (slotLimit=2)", async () => {
    const { backend, records, run, store } = harness(2);
    const [badA, badB, good] = store.addUnassigned(3);
    if (!badA || !badB || !good) throw new Error("no sessions");
    backend.failEnsureFor.add(badA);
    backend.failEnsureFor.add(badB);

    const first = await run();
    expect(first.failedLaunches).toHaveLength(2);
    expect(first.launched).toEqual([]);

    // Inside the backoff the two hold their slots and the pass says why.
    const waiting = await run();
    expect(waiting.launchesBackingOff).toHaveLength(2);
    expect(waiting.launched).toEqual([]);
    expect(backend.ensureCalls).toHaveLength(2);
    expect(
      records.some(
        (r) =>
          r.message === "Scheduling pass completed" &&
          (r.fields as { launch_backoff_count?: number })
            .launch_backoff_count === 2,
      ),
    ).toBe(true);

    let healthy: ExecutionRef | undefined;
    for (let pass = 0; pass < DEFAULT_LAUNCH_FAILURE_LIMIT; pass += 1) {
      store.elapse(PAST_ANY_BACKOFF);
      const summary = await run();
      healthy ??= summary.launched.find(
        (ref) => sessionOf(store, ref) === good,
      );
    }
    expect(healthy).toBeDefined();
    // Each failing session was tried exactly as many times as the limit
    // allows and no more, all within its first generation.
    for (const session of [badA, badB]) {
      expect(
        backend.ensureCalls.filter((intent) => intent.sessionId === session),
      ).toHaveLength(DEFAULT_LAUNCH_FAILURE_LIMIT);
      expect(
        backend.ensureCalls
          .filter((intent) => intent.sessionId === session)
          .every((intent) => intent.generation === 1),
      ).toBe(true);
      expect(store.quarantined.get(session)).toBe("docker unavailable");
    }
    const failing = [...store.executions.values()].filter(
      (e) => e.sessionId !== good,
    );
    expect(failing.every((e) => e.slotReleased)).toBe(true);
    expect(failing.every((e) => e.launchFailureCount === 5)).toBe(true);

    // Given up on, they are not admitted again on their own.
    store.elapse(PAST_ANY_BACKOFF);
    const after = await run();
    expect(after.launched).toEqual([]);
    expect(after.failedLaunches).toEqual([]);
  });

  test("the slot the limit gives back is filled in that pass or the next, never later", async () => {
    const { backend, run, store } = harness(1);
    const [bad, good] = store.addUnassigned(2);
    if (!bad || !good) throw new Error("no sessions");
    backend.failEnsureFor.add(bad);
    // The give-up is a step 1 rebuild's, and step 3 counts its slots while
    // that rebuild is still out: as on a database, the writes that give a
    // slot back answer only once step 3 is done.
    const record = store.recordLaunchFailure.bind(store);
    const gone = store.confirmExecutionGone.bind(store);
    let step3Done = Promise.withResolvers<void>();
    store.recordLaunchFailure = async (ref, input) => {
      if (input.quarantine) await step3Done.promise;
      return record(ref, input);
    };
    store.confirmExecutionGone = async (...args) => {
      await step3Done.promise;
      return gone(...args);
    };
    const summaries: SchedulerRunSummary[] = [];
    for (let pass = 0; pass < DEFAULT_LAUNCH_FAILURE_LIMIT + 3; pass += 1) {
      step3Done = Promise.withResolvers<void>();
      const running = run();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      step3Done.resolve();
      summaries.push(await running);
      store.elapse(PAST_ANY_BACKOFF);
    }
    const gaveUpIn = summaries.findIndex((s) => s.launchesQuarantined.length);
    const launchedIn = summaries.findIndex((s) => s.launched.length);
    expect(gaveUpIn).toBe(DEFAULT_LAUNCH_FAILURE_LIMIT - 1);
    expect(launchedIn).toBeGreaterThanOrEqual(gaveUpIn);
    expect(launchedIn).toBeLessThanOrEqual(gaveUpIn + 1);
    const upTo = summaries.slice(0, launchedIn + 1);
    expect(upTo.flatMap((s) => s.launchesQuarantined)).toHaveLength(1);
    expect(upTo.flatMap((s) => s.killed)).toHaveLength(1);
    expect(
      summaries.flatMap((s) => s.launched).map((ref) => sessionOf(store, ref)),
    ).toEqual([good]);
  });

  test("a launch step 3 gives up on is killed in that pass", async () => {
    const { backend, logger, store } = harness(1);
    const [bad] = store.addUnassigned(1);
    if (!bad) throw new Error("no session");
    backend.failEnsureFor.add(bad);

    const summary = await runScheduler({
      backend,
      image: "worker:test",
      installedIsolation: INSTALLED,
      launchFailureLimit: 1,
      logger,
      resources: RESOURCES,
      slotLimit: 1,
      store,
    });
    expect(summary.launchesQuarantined).toHaveLength(1);
    expect(summary.killed).toEqual(summary.launchesQuarantined);
    expect(backend.terminateCalls).toEqual(summary.launchesQuarantined);
  });

  test("a worker that crashes before it claims is retried in place, never cycled into new generations", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.exitOnStartFor.add(sessionId);

    for (let pass = 0; pass < 2 * DEFAULT_LAUNCH_FAILURE_LIMIT; pass += 1) {
      await run();
      store.elapse(PAST_ANY_BACKOFF);
    }
    expect(store.executions.size).toBe(1);
    const [row] = store.executions.values();
    expect(row?.launchFailureCount).toBe(DEFAULT_LAUNCH_FAILURE_LIMIT);
    expect(row?.slotReleased).toBe(true);
    expect(store.quarantined.has(sessionId)).toBe(true);
    expect(backend.ensureCalls).toHaveLength(DEFAULT_LAUNCH_FAILURE_LIMIT);
    expect(backend.containers.size).toBe(0);
  });

  test("an unclaimed exit whose launch a worker bound since is an ordinary exit", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    container.exited = true;
    // Bound after the rows were read, before the failure was recorded.
    backend.duringInspect = () => {
      claimLaunchOf(store, name);
    };

    const refused = await run();
    expect(refused.terminatedObserved).toEqual([]);
    expect(refused.failedLaunches).toEqual([]);
    const row = store.executions.get(name.split("#")[0] ?? "");
    expect(row?.launchFailureCount).toBe(0);
    expect(row?.slotReleased).toBe(false);
    expect(store.launchFailures.map((f) => f.expectedNonceFingerprint)).toEqual(
      [fingerprintOf(container.nonce)],
    );

    // Read afresh, the launch is claimed and its exit an ordinary one.
    backend.duringInspect = null;
    const summary = await run();
    expect(summary.terminatedObserved).toHaveLength(1);
    expect(row?.launchFailureCount).toBe(0);
    expect(row?.slotReleased).toBe(true);
  });

  test("an unclaimed exit of a launch asked to go is carried out as a kill, never rebuilt or counted", async () => {
    // A claim that refuses the session for recovery marks the launch to go
    // and the worker leaves without binding — before or while a pass looks.
    for (const when of ["before", "during"] as const) {
      const { backend, run, store } = harness();
      store.addUnassigned(1);
      await run();
      const [name, container] = [...backend.containers.entries()][0] ?? [];
      if (!name || !container) throw new Error("no container");
      const row = store.executions.get(name.split("#")[0] ?? "");
      if (!row) throw new Error("no row");
      container.exited = true;
      if (when === "before") row.desiredState = "terminated";
      else {
        backend.duringInspect = () => {
          row.desiredState = "terminated";
        };
      }
      backend.ensureCalls.length = 0;

      const summary = await run();
      expect(summary.killed).toHaveLength(1);
      expect(summary.failedLaunches).toEqual([]);
      // Whatever the session is launched for next, this launch is not rebuilt.
      expect(
        backend.ensureCalls.filter((i) => i.executionId === row.executionId),
      ).toEqual([]);
      expect(row.launchFailureCount).toBe(0);
      expect(row.slotReleased).toBe(true);
      expect(backend.containers.has(name)).toBe(false);
    }
  });

  test("an unclaimed exit judged on a snapshot another pass has since opened an attempt past is left alone", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row) throw new Error("no row");
    container.exited = true;
    // After this pass read the rows, a newer pass opened the next attempt,
    // adopting the resource on the credential it already holds.
    backend.duringInspect = () => {
      row.launchAttempts += 1;
    };

    const stale = await run();
    expect(stale.terminatedObserved).toEqual([]);
    expect(row.slotReleased).toBe(false);
    expect(row.launchFailureCount).toBe(0);
    expect(row.generation).toBe(1);

    // The next pass counts the exit against the attempt that is current.
    backend.duringInspect = null;
    const next = await run();
    expect(next.terminatedObserved).toEqual([]);
    expect(row.launchFailureCount).toBe(1);
    expect(row.slotReleased).toBe(false);
    expect(row.generation).toBe(1);
  });

  test("a rebuild that keeps failing spends the launch's failure budget, not the replacement budget", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    await run();
    const [row] = store.executions.values();
    if (!row) throw new Error("no row");
    backend.staleFor.add(`${row.executionId}#1`);
    backend.failEnsureFor.add(sessionId);

    const first = await run();
    expect(first.replaced).toHaveLength(1);
    expect(first.failedLaunches).toHaveLength(1);
    expect(row.replacementCount).toBe(1);
    expect(row.pendingReplacement).toBe("stale_isolation");

    for (let pass = 0; pass < DEFAULT_LAUNCH_FAILURE_LIMIT; pass += 1) {
      store.elapse(PAST_ANY_BACKOFF);
      const summary = await run();
      expect(summary.replacementsExhausted).toEqual([]);
    }
    expect(row.replacementCount).toBe(1);
    expect(row.launchFailureCount).toBe(DEFAULT_LAUNCH_FAILURE_LIMIT);
    expect(row.slotReleased).toBe(true);
    expect(store.quarantined.has(sessionId)).toBe(true);
  });

  test("a launch in backoff is refused a credential, so a stale pass cannot reopen it", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    backend.failEnsureFor.add(sessionId);
    await run();
    const [row] = store.executions.values();
    if (!row) throw new Error("no row");
    await expect(store.issueBootstrapNonce(row)).rejects.toThrow(
      "no credential",
    );
    store.elapse(PAST_ANY_BACKOFF);
    await expect(store.issueBootstrapNonce(row)).resolves.toStartWith("nonce-");
  });

  test("a replacement that dies before it claims is a launch failure, not another replacement", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    await run();
    const [row] = store.executions.values();
    if (!row) throw new Error("no row");
    const name = `${row.executionId}#1`;
    // The rebuild is taken but not yet shown running, so the replacement
    // stays pending — and then its worker dies before claiming.
    backend.staleFor.add(name);
    backend.createPendingFor.add(sessionId);
    const replaced = await run();
    expect(replaced.replaced).toHaveLength(1);
    expect(row.pendingReplacement).toBe("stale_isolation");
    const rebuilt = backend.containers.get(name);
    if (!rebuilt) throw new Error("no rebuild");
    rebuilt.exited = true;

    const next = await run();
    expect(next.replaced).toEqual([]);
    expect(next.failedLaunches).toEqual([]);
    expect(next.terminatedObserved).toEqual([]);
    expect(row.replacementCount).toBe(1);
    expect(row.launchFailureCount).toBe(1);
    // Still pending: the gone resource is a rebuild in progress, not an exit.
    expect(row.pendingReplacement).toBe("stale_isolation");
    expect(row.slotReleased).toBe(false);
    expect(backend.containers.has(name)).toBe(false);
  });

  test("a failure reported for an attempt another pass has since opened is refused, even mid-ensure", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    // A pass that lost its lock read the launch before this pass opened its
    // attempt, and reports its own ensure failed while this one is still
    // out at the provider — before anything records this one's outcome.
    const stale: Array<Promise<string>> = [];
    backend.duringEnsure = (intent) => {
      const row = store.executions.get(intent.executionId);
      if (!row) throw new Error("no row");
      stale.push(
        store.recordLaunchFailure(row, {
          error: "docker timed out",
          expectedAttempts: row.launchAttempts - 1,
          expectedCount: 0,
          quarantine: false,
          retryDelayMs: 30_000,
        }),
      );
    };

    const summary = await run();
    expect(await Promise.all(stale)).toEqual(["stale"]);
    expect(summary.launched).toHaveLength(1);
    const [row] = store.executions.values();
    expect(row?.launchFailureCount).toBe(0);
    expect(row?.launchRetryAt).toBeNull();
    expect(backend.containers.get(`${row?.executionId}#1`)?.nonce).toBe(
      row?.nonce ?? "missing",
    );
  });

  test("a pass that lost its lock cannot rotate out the credential a newer attempt launched with", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    let newer: Promise<SchedulerRunSummary> | undefined;
    let launchedWith: string | undefined;
    backend.beforeCreate = async (intent) => {
      if (newer) return;
      // The stale pass stalls at the provider past its lock; another
      // scheduler takes the lock and opens the next attempt, which launches.
      store.loseLock();
      store.locked = false;
      newer = run();
      await newer;
      launchedWith = backend.containers.get(nameOf(intent))?.nonce;
    };

    await expect(run()).rejects.toThrow("pass lock connection ended");
    const summary = await newer;
    expect(summary?.reensured).toHaveLength(1);
    const [row] = store.executions.values();
    expect(row?.launchAttempts).toBe(2);
    // Resuming, the stale pass was refused a credential: the registry still
    // expects the one the newer attempt's resource was launched with.
    expect(launchedWith).toStartWith("nonce-");
    expect(row?.nonce).toBe(launchedWith ?? "missing");
    expect(backend.containers.size).toBe(1);
  });

  test("a resource refused for another launch spec is not a failed launch", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    const other = launchSpecFingerprint("sha256:other", RESOURCES);
    // Another hand built under this launch's name before the create got
    // there: the backend refuses to adopt it and leaves it standing.
    let planted = false;
    backend.duringEnsure = (intent) => {
      if (planted) return;
      planted = true;
      backend.containers.set(`${intent.executionId}#${intent.generation}`, {
        exited: false,
        generation: intent.generation,
        launchSpec: other,
        operationId: intent.operationId,
        sessionId: intent.sessionId,
      });
    };

    const summary = await run();
    expect(summary.failedLaunches).toHaveLength(1);
    const [row] = store.executions.values();
    expect(row?.launchFailureCount).toBe(0);
    expect(row?.launchRetryAt).toBeNull();
    expect(store.launchFailures).toEqual([]);

    // The next pass replaces it as the spec mismatch it is.
    const next = await run();
    expect(next.replaced).toHaveLength(1);
    expect(row?.launchFailureCount).toBe(0);
  });

  test("a resource refused for another launch spec that is gone by the next pass is not a failed launch", async () => {
    const { backend, run, store } = harness();
    const [sessionId] = store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    await run();
    const [row] = store.executions.values();
    const [intent] = backend.ensureCalls;
    if (!row || !intent) throw new Error("no launch");
    expect(row.nonce).not.toBeNull();
    // Ours goes away, and another hand builds under the name before the
    // re-create gets there.
    backend.containers.clear();
    const other = launchSpecFingerprint("sha256:other", RESOURCES);
    let planted = false;
    backend.duringEnsure = (ensuring) => {
      if (planted) return;
      planted = true;
      backend.containers.set(nameOf(ensuring), {
        exited: false,
        generation: ensuring.generation,
        launchSpec: other,
        operationId: ensuring.operationId,
        sessionId,
      });
    };
    const refused = await run();
    expect(refused.failedLaunches).toHaveLength(1);
    expect(row.launchFailureCount).toBe(0);

    // The foreign resource is gone again before the next look. No create was
    // ever sent for it, so nothing failed: the launch is simply built.
    backend.containers.clear();
    const next = await run();
    expect(store.launchFailures).toEqual([]);
    expect(row.launchFailureCount).toBe(0);
    expect(next.reensured).toHaveLength(1);
    expect(backend.containers.size).toBe(1);
  });

  test("the backoff doubles from its base and stops at its cap", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => launchRetryDelayMs(n))).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000, 600_000,
    ]);
    expect(launchRetryDelayMs(1_000)).toBe(600_000);
    expect(launchRetryDelayMs(3, 10, 1_000)).toBe(40);
  });

  test("rejects a launch failure limit or backoff that cannot be honoured", async () => {
    const { backend, store } = harness();
    const { logger } = recordingLogger();
    const base = {
      backend,
      image: "worker:test",
      installedIsolation: INSTALLED,
      logger,
      resources: RESOURCES,
      slotLimit: 1,
      store,
    };
    for (const launchFailureLimit of [0, 1.5]) {
      await expect(
        runScheduler({ ...base, launchFailureLimit }),
      ).rejects.toThrow("launchFailureLimit");
    }
    await expect(
      runScheduler({ ...base, launchRetryBaseMs: -1 }),
    ).rejects.toThrow("launchRetryBaseMs");
    await expect(
      runScheduler({ ...base, launchRetryCapMs: Number.NaN }),
    ).rejects.toThrow("launchRetryCapMs");
  });
});

describe("a pass over launches still running", () => {
  const LIMITS = { maxTurnSeconds: 600, providerMaxRetries: 2 };
  const ref = (executionId: string) => ({ executionId, generation: 1 });

  /**
   * Three launches a worker claimed, each last recorded running on the very
   * container the provider still lists.
   */
  function threeRunning(
    options: Parameters<typeof harness>[1] = {},
    overrides: Partial<Launch> = {},
  ) {
    const h = harness(10, options);
    const rows = ["exec-1", "exec-2", "exec-3"].map((executionId) => {
      const row = h.store.seedActive({
        claimed: true,
        executionId,
        observedState: "running",
        providerRef: `ctr-${executionId}`,
        ...overrides,
      });
      h.backend.containers.set(`${executionId}#1`, {
        exited: false,
        generation: 1,
        operationId: row.operationId ?? "op",
        sessionId: row.sessionId,
      });
      return row;
    });
    return { ...h, rows };
  }

  test("is told from one listing and one read of the kill requests, and recorded in one write", async () => {
    const at = new Date("2026-12-08T03:00:00.000Z");
    const { backend, rows, run, store } = threeRunning({ now: () => at });

    const summary = await run();

    expect(backend.inspectCalls).toEqual([]);
    expect(store.desiredStateReads).toEqual([]);
    expect(store.observationWrites).toEqual([]);
    expect(store.stillRunningWrites).toEqual([["exec-1", "exec-2", "exec-3"]]);
    expect(rows.map((row) => row.observedAt?.toISOString())).toEqual([
      "2026-12-08T03:00:00.000Z",
      "2026-12-08T03:00:00.000Z",
      "2026-12-08T03:00:00.000Z",
    ]);
    // One listing for this step, one for the resources nobody owns.
    expect(backend.listCalls).toBe(2);
    expect(summary.activeBefore).toBe(3);
    expect(summary.activeAfter).toBe(3);
    expect(summary.terminatedObserved).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
  });

  test("a pass with no launch open asks the provider for no listing of its own", async () => {
    const { backend, run, store } = harness();
    await run();
    // Only the one for the resources nobody owns.
    expect(backend.listCalls).toBe(1);
    expect(store.stillRunningWrites).toEqual([]);
  });

  test("one that ends after the listing is left as it is, and the next pass finds it gone", async () => {
    const { backend, rows, run, store } = threeRunning();
    // After the listing answered and before the pass ends.
    store.duringKillRequests = () => {
      backend.containers.delete("exec-2#1");
    };

    const listedAlive = await run();
    expect(backend.inspectCalls).toEqual([]);
    expect(listedAlive.terminatedObserved).toEqual([]);
    expect(rows[1]?.slotReleased).toBe(false);

    store.duringKillRequests = null;
    const next = await run();
    expect(backend.inspectCalls).toEqual(["exec-2#1"]);
    expect(next.terminatedObserved).toEqual([ref("exec-2")]);
    expect(store.confirmedGone).toEqual(["exec-2"]);
    expect(rows[1]?.slotReleased).toBe(true);
    expect(store.stillRunningWrites).toEqual([
      ["exec-1", "exec-2", "exec-3"],
      ["exec-1", "exec-3"],
    ]);
  });

  test("one the listing shows exited is inspected, reclaimed pinned to what was inspected, and its slot handed back", async () => {
    const { backend, rows, run, store } = threeRunning();
    const container = backend.containers.get("exec-2#1");
    if (!container) throw new Error("no container");
    container.exited = true;

    const summary = await run();

    expect(backend.inspectCalls).toEqual(["exec-2#1"]);
    expect(backend.terminateCalls).toEqual([ref("exec-2")]);
    expect(backend.terminateOptions).toEqual([{ providerRef: "ctr-exec-2" }]);
    expect(summary.terminatedObserved).toEqual([ref("exec-2")]);
    expect(rows[1]?.slotReleased).toBe(true);
    expect(store.stillRunningWrites).toEqual([["exec-1", "exec-3"]]);
  });

  test("a terminate that commits while the pass is out for the listing is carried out in that pass, after an inspect", async () => {
    const { backend, rows, run, store } = threeRunning();
    store.duringKillRequests = () => {
      const row = rows[1];
      if (row) row.desiredState = "terminated";
    };

    const summary = await run();

    expect(summary.killed).toEqual([ref("exec-2")]);
    // The kill reads the worker's last word before it removes the resource.
    expect(backend.inspectCalls).toEqual(["exec-2#1"]);
    expect(backend.terminateCalls).toEqual([ref("exec-2")]);
    expect(store.desiredStateReads).toEqual(["exec-2"]);
    expect(rows[1]?.slotReleased).toBe(true);
    expect(store.stillRunningWrites).toEqual([["exec-1", "exec-3"]]);
  });

  test("one built under an older isolation contract is inspected before it is torn down", async () => {
    const { backend, run, store } = threeRunning();
    backend.staleFor.add("exec-2#1");
    const order: string[] = [];
    backend.duringInspect = (inspected) =>
      order.push(`inspect ${nameOf(inspected)}`);
    backend.duringTerminate = (terminated) =>
      order.push(`terminate ${nameOf(terminated)}`);

    const summary = await run();

    expect(summary.replaced).toEqual([ref("exec-2")]);
    expect(order).toEqual(["inspect exec-2#1", "terminate exec-2#1"]);
    // Pinned to the container that was inspected, not to the name.
    expect(backend.terminateOptions).toEqual([
      { providerRef: "ctr-exec-2", waitForExit: false },
    ]);
    expect(store.stillRunningWrites).toEqual([["exec-1", "exec-3"]]);
  });

  test("one started with other worker limits is inspected before it is torn down", async () => {
    const { backend, rows, run, store } = threeRunning(
      { resources: { ...RESOURCES, workerLimits: LIMITS } },
      { resources: { ...RESOURCES, workerLimits: LIMITS } },
    );
    const row = rows[1];
    if (!row) throw new Error("no row");
    row.resources = {
      ...RESOURCES,
      workerLimits: { maxTurnSeconds: 300, providerMaxRetries: 2 },
    };
    const order: string[] = [];
    backend.duringInspect = (inspected) =>
      order.push(`inspect ${nameOf(inspected)}`);
    backend.duringTerminate = (terminated) =>
      order.push(`terminate ${nameOf(terminated)}`);

    const summary = await run();

    expect(summary.replaced).toEqual([ref("exec-2")]);
    expect(order).toEqual(["inspect exec-2#1", "terminate exec-2#1"]);
    expect(store.stillRunningWrites).toEqual([["exec-1", "exec-3"]]);
  });

  test("one on a retracted worker image is inspected before it is torn down", async () => {
    const runtime: ImageRuntime = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
      profileDigestScheme: 1,
    };
    const { backend, rows, run, store } = threeRunning({
      imageRuntime: runtime,
      retractedImages: [
        {
          image: "worker:previous",
          runtime: { ...runtime, sdkVersion: "0.3.270" },
        },
      ],
    });
    const row = rows[1];
    if (!row) throw new Error("no row");
    // As the backend pinned the retracted reference when it was reserved.
    row.image = "sha256:worker:previous";
    const order: string[] = [];
    backend.duringInspect = (inspected) =>
      order.push(`inspect ${nameOf(inspected)}`);
    backend.duringTerminate = (terminated) =>
      order.push(`terminate ${nameOf(terminated)}`);

    const summary = await run();

    expect(summary.replaced).toEqual([ref("exec-2")]);
    expect(order).toEqual(["inspect exec-2#1", "terminate exec-2#1"]);
    expect(store.stillRunningWrites).toEqual([["exec-1", "exec-3"]]);
  });

  test.each([
    [
      "its limits are on the resource alone",
      (row: Launch) => {
        row.resources = null;
      },
    ],
    [
      "no worker claimed it",
      (row: Launch) => {
        row.claimed = false;
      },
    ],
    [
      "it was never recorded running",
      (row: Launch) => {
        row.observedState = "pending";
      },
    ],
    [
      "the row names another resource than the one listed",
      (row: Launch) => {
        row.providerRef = "ctr-exec-2-before";
      },
    ],
    [
      "it waited for room and no pass has seen it find some",
      (row: Launch) => {
        row.capacityWaitSince = new Date(0);
      },
    ],
  ])(
    "one is inspected, not taken at the listing's word, when %s",
    async (_why, change) => {
      const { backend, rows, run, store } = threeRunning(
        { resources: { ...RESOURCES, workerLimits: LIMITS } },
        { resources: { ...RESOURCES, workerLimits: LIMITS } },
      );
      const row = rows[1];
      if (!row) throw new Error("no row");
      change(row);

      const summary = await run();

      expect(backend.inspectCalls).toEqual(["exec-2#1"]);
      expect(store.stillRunningWrites).toEqual([["exec-1", "exec-3"]]);
      // Found running under the current contract: recorded, nothing removed.
      expect(store.observationWrites).toEqual(["exec-2"]);
      expect(row.observedState).toBe("running");
      expect(row.providerRef).toBe("ctr-exec-2");
      expect(backend.terminateCalls).toEqual([]);
      expect(summary.terminatedObserved).toEqual([]);
    },
  );

  test("one the provider lists twice is inspected", async () => {
    const { backend, run, store } = threeRunning();
    backend.listedTwice.add("exec-2#1");

    await run();

    expect(backend.inspectCalls).toEqual(["exec-2#1"]);
    expect(store.stillRunningWrites).toEqual([["exec-1", "exec-3"]]);
  });

  test("a listing that fails leaves every launch to its own inspect, and says so", async () => {
    const { backend, records, run, store } = threeRunning();
    backend.failNextList = true;

    const summary = await run();

    expect(backend.inspectCalls).toEqual(["exec-1#1", "exec-2#1", "exec-3#1"]);
    expect(store.stillRunningWrites).toEqual([]);
    expect(store.observationWrites).toEqual(["exec-1", "exec-2", "exec-3"]);
    expect(summary.reconcileFailed).toEqual([]);
    expect(
      records.filter(
        (r) =>
          r.message === "Listing execution resources failed; each is inspected",
      ),
    ).toEqual([
      {
        fields: { error: new Error("daemon unreachable") },
        level: "warn",
        message: "Listing execution resources failed; each is inspected",
      },
    ]);
  });
});

describe("a pass that launches past its time", () => {
  /** A clock only the test moves. */
  function clockAt(start = "2026-12-08T03:00:00.000Z") {
    let at = Date.parse(start);
    return {
      advance: (ms: number) => {
        at += ms;
      },
      now: () => new Date(at),
    };
  }

  /**
   * Ten sessions in line for ten free slots, with three seconds passing
   * between one reservation and the next (the clock moves as each start goes
   * out), under a pass interval of five.
   */
  function slowLine(options: Parameters<typeof harness>[1] = {}) {
    const clock = clockAt();
    const h = harness(10, {
      now: clock.now,
      passIntervalMs: 5_000,
      ...options,
    });
    const line = h.store.addUnassigned(10);
    const order: string[] = [];
    h.backend.duringEnsure = (intent) => {
      order.push(`ensure ${line.indexOf(intent.sessionId)}`);
      clock.advance(3_000);
    };
    h.backend.duringTerminate = (terminated) =>
      order.push(`terminate ${nameOf(terminated)}`);
    return { ...h, clock, line, order };
  }

  test("a pass whose workspace step failed is a failed pass, not more, though its other steps ran and left a line", async () => {
    const { backend, records, run, store } = slowLine();
    backend.workspaces.set("ap-ws-done", crypto.randomUUID());
    store.failRetained = true;

    const summary = await run();

    expect(summary.launched).toHaveLength(4);
    expect(summary.moreToLaunch).toBe(true);
    expect(summary.workspaceScanFailed).toBe(true);
    expect(store.passes).toMatchObject([{ outcome: "failed", launches: 4 }]);
    expect(
      records.filter((r) => r.message === "Scheduling pass completed"),
    ).toMatchObject([
      { level: "error", fields: { outcome: "failed", more_to_launch: true } },
    ]);
  });

  test("stops reserving two intervals after its first launch and says more; the passes after it take the rest of the line in order", async () => {
    const { line, order, records, run } = slowLine();

    // Reserved at 0, 3, 6 and 9 seconds; at 12 the ten seconds are up.
    const first = await run();
    expect(first.launched).toHaveLength(4);
    expect(first.moreToLaunch).toBe(true);
    expect(order).toEqual(["ensure 0", "ensure 1", "ensure 2", "ensure 3"]);
    expect(
      records.filter(
        (r) =>
          r.message ===
          "Launching stopped at the pass's time; the next pass goes on",
      ),
    ).toEqual([
      {
        fields: { free: 6, launched_count: 4 },
        level: "info",
        message: "Launching stopped at the pass's time; the next pass goes on",
      },
    ]);

    const second = await run();
    expect(second.launched).toHaveLength(4);
    expect(second.moreToLaunch).toBe(true);

    const third = await run();
    expect(third.launched).toHaveLength(2);
    expect(third.moreToLaunch).toBe(false);
    expect(order.slice(4)).toEqual([
      "ensure 4",
      "ensure 5",
      "ensure 6",
      "ensure 7",
      "ensure 8",
      "ensure 9",
    ]);
    expect(line).toHaveLength(10);
  });

  test.each([
    // Reserved at 0 and 5 seconds; at 10 the time is up exactly.
    [5_000, 2],
    // At 0, 4.999 and 9.998 seconds: the third is reserved just inside it.
    [4_999, 3],
  ])(
    "reservations %i ms apart: %i are made before two intervals of five seconds are up",
    async (buildMs, launched) => {
      const clock = clockAt();
      const { backend, run, store } = harness(10, {
        now: clock.now,
        passIntervalMs: 5_000,
      });
      store.addUnassigned(10);
      backend.duringEnsure = () => clock.advance(buildMs);

      const summary = await run();

      expect(summary.launched).toHaveLength(launched);
      expect(summary.moreToLaunch).toBe(true);
    },
  );

  test("a caller that names no interval gets the whole line in one pass", async () => {
    const clock = clockAt();
    const { backend, run, store } = harness(10, { now: clock.now });
    store.addUnassigned(10);
    backend.duringEnsure = () => clock.advance(3_000);

    const summary = await run();

    expect(summary.launched).toHaveLength(10);
    expect(summary.moreToLaunch).toBe(false);
  });

  test("the pass after one cut short hands back an exited worker's slot and carries out a kill before it launches again", async () => {
    const { backend, order, run, store } = slowLine();
    const cut = await run();
    expect(cut.moreToLaunch).toBe(true);
    const [exited, asked] = cut.launched;
    if (!exited || !asked) throw new Error("nothing launched");
    // While the cut pass was launching: one worker ended its session and
    // exited, and another launch was asked to go.
    const exitedRow = claimLaunchOf(store, nameOf(exited));
    const container = backend.containers.get(nameOf(exited));
    if (!container) throw new Error("no container");
    container.exited = true;
    store.unassigned.delete(exitedRow.sessionId);
    const askedRow = claimLaunchOf(store, nameOf(asked));
    askedRow.desiredState = "terminated";
    store.unassigned.delete(askedRow.sessionId);
    order.length = 0;

    const next = await run();

    expect(next.terminatedObserved).toEqual([exited, asked]);
    expect(next.killed).toEqual([asked]);
    expect(exitedRow.slotReleased).toBe(true);
    expect(askedRow.slotReleased).toBe(true);
    // Reclaimed and killed first, then four more of the line.
    expect(order).toEqual([
      `terminate ${nameOf(exited)}`,
      `terminate ${nameOf(asked)}`,
      "ensure 4",
      "ensure 5",
      "ensure 6",
      "ensure 7",
    ]);
    expect(next.launched).toHaveLength(4);
    expect(next.moreToLaunch).toBe(true);
  });

  test("time spent passing over sessions that cannot launch does not count: the ones behind them are launched", async () => {
    const runtime: ImageRuntime = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
      profileDigestScheme: 1,
    };
    const clock = clockAt();
    const { backend, run, store } = harness(10, {
      engineOfKind: (kind) =>
        kind === "claude_agent_sdk" ? "claude" : "codex",
      imageRuntime: runtime,
      now: clock.now,
      passIntervalMs: 5_000,
    });
    // Three sessions of an engine no listed image runs, then two that launch.
    const waiting = store.addUnassigned(3);
    for (const id of waiting) store.runtimeKinds.set(id, "codex_app_server");
    const launchable = store.addUnassigned(2);
    for (const id of launchable) store.runtimeKinds.set(id, "claude_agent_sdk");
    // Judging each session takes six seconds: eighteen before the first
    // that can launch, more than the pass's ten.
    const read = store.pointerRuntimeOf.bind(store);
    store.pointerRuntimeOf = async (sessionId) => {
      clock.advance(6_000);
      return read(sessionId);
    };
    backend.duringEnsure = () => clock.advance(3_000);

    const summary = await run();

    expect(summary.waitingForEngine).toEqual(waiting);
    expect(backend.ensureCalls.map((intent) => intent.sessionId)).toEqual(
      launchable,
    );
    expect(summary.launched).toHaveLength(2);
    expect(summary.moreToLaunch).toBe(false);
  });

  test("an interval that is not a time is refused", async () => {
    const { backend, logger, store } = harness();
    for (const passIntervalMs of [-1, Number.NaN]) {
      await expect(
        runScheduler({
          backend,
          image: "worker:test",
          installedIsolation: INSTALLED,
          logger,
          passIntervalMs,
          resources: RESOURCES,
          slotLimit: 1,
          store,
        }),
      ).rejects.toThrow("passIntervalMs");
    }
  });
});

describe("starts out at the provider at once", () => {
  const AT_ONCE = LAUNCH_STARTS_AT_ONCE;

  /** Holds each start `held` names at the provider until the test lets it go. */
  function holdStarts(
    backend: FakeBackend,
    held: (sessionId: string) => boolean = () => true,
  ) {
    const gates = new Map<string, () => void>();
    let holding = true;
    backend.beforeCreate = async ({ sessionId }) => {
      if (!holding || !held(sessionId)) return;
      const gate = Promise.withResolvers<void>();
      gates.set(sessionId, gate.resolve);
      await gate.promise;
    };
    return {
      release(sessionId: string) {
        gates.get(sessionId)?.();
        gates.delete(sessionId);
      },
      releaseAll() {
        holding = false;
        for (const open of gates.values()) open();
        gates.clear();
      },
    };
  }

  /** Lets everything that is not held run on to where it waits. */
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const firstOf = (line: string[]): string => {
    const [first] = line;
    if (first === undefined) throw new Error("empty line");
    return first;
  };

  test("a start that hangs does not hold up the line behind it; launched stays in line order", async () => {
    const h = harness(10);
    const line = h.store.addUnassigned(10);
    const starts = holdStarts(h.backend, (id) => id === firstOf(line));

    const pass = h.run();
    await settle();

    expect(h.backend.ensureCalls.map((i) => i.sessionId)).toEqual(line);
    expect(h.backend.containers.size).toBe(9);

    starts.release(firstOf(line));
    const summary = await pass;

    expect(launchedSessions(h, summary.launched)).toEqual(line);
    expect(summary.failedLaunches).toEqual([]);
  });

  describe("a session that joins the line while the pass launches", () => {
    test("is launched by that pass, no more at once than before", async () => {
      const h = harness(10);
      h.store.addUnassigned(AT_ONCE);
      const starts = holdStarts(h.backend);
      const pass = h.run();
      await settle();

      const joined = h.store.addUnassigned(2);
      await settle();
      expect(h.backend.ensureCalls).toHaveLength(AT_ONCE);

      starts.release(h.backend.ensureCalls[0]?.sessionId ?? "");
      await settle();
      expect(h.backend.ensureCalls.map((i) => i.sessionId)).toEqual([
        ...h.backend.ensureCalls.slice(0, AT_ONCE).map((i) => i.sessionId),
        firstOf(joined),
      ]);

      starts.releaseAll();
      const summary = await pass;
      expect(launchedSessions(h, summary.launched).slice(AT_ONCE)).toEqual(
        joined,
      );
      expect(summary.launchPlansWritten).toHaveLength(AT_ONCE + 2);
    });

    test("takes no slot past the limit", async () => {
      const h = harness(3);
      h.store.addUnassigned(2);
      const starts = holdStarts(h.backend);
      const pass = h.run();
      await settle();
      h.store.addUnassigned(4);
      starts.releaseAll();

      expect((await pass).launched).toHaveLength(3);
      expect(h.store.executions.size).toBe(3);
    });

    test("is held when the installation lacks the runtime its agent needs", async () => {
      const h = harness(10, {
        installedIsolation: { standard: false, highest: false },
      });
      h.store.addUnassigned(1);
      const starts = holdStarts(h.backend);
      const pass = h.run();
      await settle();
      const [held, behind] = h.store.addUnassigned(2) as [string, string];
      h.store.agentLevels.set(held, "highest");
      starts.releaseAll();
      const summary = await pass;

      expect(summary.launchPlansHeld).toEqual([held]);
      expect(launchedSessions(h, summary.launched).slice(1)).toEqual([behind]);
    });

    test("does not keep the pass from its end: with one more for each start it still stops at its time", async () => {
      let at = Date.parse("2026-12-12T03:00:00.000Z");
      const h = harness(100, {
        now: () => new Date(at),
        passIntervalMs: 5_000,
      });
      h.store.addUnassigned(1);
      h.backend.duringEnsure = () => {
        at += 3_000;
        h.store.addUnassigned(1);
      };

      const summary = await h.run();

      // Reserved at 0, 3, 6 and 9 seconds, as from a line that stood there.
      expect(summary.launched).toHaveLength(4);
      expect(summary.moreToLaunch).toBe(true);
    });

    test("fails the pass when its plan cannot be written, and the others launch", async () => {
      const h = harness(10);
      h.store.addUnassigned(1);
      const starts = holdStarts(h.backend);
      const pass = h.run();
      await settle();
      const [unplanned, behind] = h.store.addUnassigned(2) as [string, string];
      h.store.planWriteFails.add(unplanned);
      starts.releaseAll();
      const summary = await pass;

      expect(summary.planFailed).toBe(true);
      expect(launchedSessions(h, summary.launched).slice(1)).toEqual([behind]);
    });
  });

  test("with as many starts out as go at once, the next in line is reserved only once one answers", async () => {
    const h = harness(10);
    const line = h.store.addUnassigned(10);
    const starts = holdStarts(h.backend);

    const pass = h.run();
    await settle();

    expect(h.backend.ensureCalls.map((i) => i.sessionId)).toEqual(
      line.slice(0, AT_ONCE),
    );
    expect(h.store.executions.size).toBe(AT_ONCE);

    starts.release(firstOf(line));
    await settle();

    expect(h.backend.ensureCalls.map((i) => i.sessionId)).toEqual(
      line.slice(0, AT_ONCE + 1),
    );
    expect(h.store.executions.size).toBe(AT_ONCE + 1);

    starts.releaseAll();
    const summary = await pass;

    expect(launchedSessions(h, summary.launched)).toEqual(line);
    expect(summary.failedLaunches).toEqual([]);
    expect(summary.waitingForRoom).toEqual([]);
    expect(summary.moreToLaunch).toBe(false);
  });

  test.each([
    [9_999, AT_ONCE + 1],
    [10_000, AT_ONCE],
  ])(
    "the pass's time is judged after the wait for a start: %i ms spent waiting leaves %i reserved",
    async (waitedMs, reserved) => {
      let at = Date.parse("2026-12-12T03:00:00.000Z");
      const h = harness(10, {
        now: () => new Date(at),
        passIntervalMs: 5_000,
      });
      const line = h.store.addUnassigned(10);
      const starts = holdStarts(h.backend);

      const pass = h.run();
      await settle();
      at += waitedMs;
      starts.release(firstOf(line));
      await settle();

      expect(h.store.executions.size).toBe(reserved);
      expect(h.backend.ensureCalls).toHaveLength(reserved);

      starts.releaseAll();
      const summary = await pass;

      expect(summary.moreToLaunch).toBe(reserved === AT_ONCE);
    },
  );

  test("a pass cut at its time logs what it launched once every start out has answered", async () => {
    let at = Date.parse("2026-12-12T03:00:00.000Z");
    const h = harness(10, { now: () => new Date(at), passIntervalMs: 5_000 });
    const line = h.store.addUnassigned(10);
    const starts = holdStarts(h.backend);

    const pass = h.run();
    await settle();
    at += 10_000;
    starts.release(firstOf(line));
    await settle();
    starts.releaseAll();
    const summary = await pass;

    expect(summary.moreToLaunch).toBe(true);
    expect(launchedSessions(h, summary.launched)).toEqual(
      line.slice(0, AT_ONCE),
    );
    expect(h.store.passes).toMatchObject([
      { outcome: "more", launches: AT_ONCE },
    ]);
    expect(
      h.records.filter(
        (r) =>
          r.message ===
          "Launching stopped at the pass's time; the next pass goes on",
      ),
    ).toEqual([
      {
        fields: { free: 10 - AT_ONCE, launched_count: AT_ONCE },
        level: "info",
        message: "Launching stopped at the pass's time; the next pass goes on",
      },
    ]);
  });

  test("a start that fails beside one that is slow: launched and failedLaunches each keep line order", async () => {
    const h = harness(10);
    const line = h.store.addUnassigned(3);
    const [first, second, third] = line;
    if (!first || !second || !third) throw new Error("short line");
    h.backend.failEnsureFor.add(second);
    const starts = holdStarts(h.backend, (id) => id === first);

    const pass = h.run();
    await settle();

    expect(h.backend.containers.size).toBe(1);

    starts.release(first);
    const summary = await pass;

    expect(launchedSessions(h, summary.launched)).toEqual([first, third]);
    expect(launchedSessions(h, summary.failedLaunches)).toEqual([second]);
  });

  test("a lock lost with starts out reserves nothing more and ends the pass only once they all answered", async () => {
    const h = harness(10);
    const line = h.store.addUnassigned(10);
    const starts = holdStarts(h.backend);

    let ended = false;
    const pass = h.run().finally(() => {
      ended = true;
    });
    await settle();
    expect(h.backend.ensureCalls).toHaveLength(AT_ONCE);

    h.store.loseLock();
    starts.release(firstOf(line));
    await settle();

    expect(h.store.executions.size).toBe(AT_ONCE);
    expect(ended).toBe(false);
    expect(h.store.locked).toBe(true);

    starts.releaseAll();
    await expect(pass).rejects.toThrow("pass lock connection ended");

    expect(h.backend.ensureCalls).toHaveLength(AT_ONCE);
    expect(h.store.executions.size).toBe(AT_ONCE);
    expect(h.store.locked).toBe(false);
  });

  test("a start whose record fails ends the pass with that error: nothing more is reserved or sent to the provider", async () => {
    const h = harness(10);
    const line = h.store.addUnassigned(10);
    const first = firstOf(line);
    const starts = holdStarts(h.backend);
    const record = h.store.recordObservation.bind(h.store);
    h.store.recordObservation = async (ref, observation) => {
      if (h.store.executions.get(ref.executionId)?.sessionId === first) {
        throw new Error("observation write refused");
      }
      return record(ref, observation);
    };

    let ended = false;
    const pass = h.run().finally(() => {
      ended = true;
    });
    await settle();
    expect(h.backend.ensureCalls).toHaveLength(AT_ONCE);

    starts.release(first);
    await settle();

    expect(h.backend.ensureCalls).toHaveLength(AT_ONCE);
    expect(h.store.executions.size).toBe(AT_ONCE);
    expect(ended).toBe(false);

    starts.releaseAll();
    await expect(pass).rejects.toThrow("observation write refused");

    expect(h.backend.ensureCalls.map((i) => i.sessionId)).toEqual(
      line.slice(0, AT_ONCE),
    );
    expect(h.store.executions.size).toBe(AT_ONCE);
    expect(h.store.locked).toBe(false);
  });

  test("a pass whose start failed gives the warm seat left to no session passed over", async () => {
    const h = harness(1);
    const [starting, passed] = h.store.addUnassigned(2) as [string, string];
    const starts = holdStarts(h.backend);
    h.store.recordObservation = async () => {
      throw new Error("observation write refused");
    };
    h.store.warm = 1;
    const asked: boolean[] = [];
    h.store.giveWarm = async (input) => {
      if (input.sessionId === passed) {
        asked.push(input.leaveVolume ?? false);
        starts.release(starting);
        await settle();
      }
      return null;
    };

    await expect(h.run()).rejects.toThrow("observation write refused");
    expect(asked).toEqual([false]);
  });

  describe("step 1's rebuilds", () => {
    /** Launches `count`, then loses their containers: the next pass rebuilds each. */
    async function missing(
      h: ReturnType<typeof harness>,
      count: number,
    ): Promise<string[]> {
      const rows = h.store.addUnassigned(count);
      await h.run();
      h.backend.containers.clear();
      h.backend.ensureCalls.length = 0;
      return rows;
    }

    const sent = (h: ReturnType<typeof harness>) =>
      h.backend.ensureCalls.map((i) => i.sessionId);

    test("go out as many at once as starts do; the next row's waits until one answers", async () => {
      const h = harness(10);
      const rows = await missing(h, AT_ONCE + 2);
      const starts = holdStarts(h.backend);

      const pass = h.run();
      await settle();

      expect(sent(h)).toHaveLength(AT_ONCE);

      starts.release(firstOf(sent(h)));
      await settle();

      expect(sent(h)).toHaveLength(AT_ONCE + 1);

      starts.releaseAll();
      const summary = await pass;

      expect(new Set(sent(h))).toEqual(new Set(rows));
      expect(summary.reensured).toHaveLength(AT_ONCE + 2);
      expect(summary.reconcileFailed).toEqual([]);
    });

    test("step 3's launches go out beside them, within the same number at once", async () => {
      const h = harness(10);
      const rows = await missing(h, 2);
      const line = h.store.addUnassigned(AT_ONCE);
      const starts = holdStarts(h.backend);

      const pass = h.run();
      await settle();

      expect(new Set(sent(h).slice(0, 2))).toEqual(new Set(rows));
      expect(sent(h).slice(2)).toEqual(line.slice(0, AT_ONCE - 2));

      starts.release(firstOf(rows));
      await settle();

      expect(sent(h).slice(2)).toEqual(line.slice(0, AT_ONCE - 1));

      starts.releaseAll();
      const summary = await pass;

      expect(summary.reensured).toHaveLength(2);
      expect(launchedSessions(h, summary.launched)).toEqual(line);
    });

    test("one that hangs holds up neither the other rows' rebuilds nor step 3", async () => {
      const h = harness(10);
      await missing(h, 3);
      const line = h.store.addUnassigned(2);
      let slow: string | undefined;
      const starts = holdStarts(h.backend, (id) => {
        slow ??= id;
        return slow === id;
      });

      let ended = false;
      const pass = h.run().finally(() => {
        ended = true;
      });
      await settle();

      expect(sent(h)).toHaveLength(5);
      expect(sent(h).slice(3)).toEqual(line);
      expect(h.backend.containers.size).toBe(4);
      expect(ended).toBe(false);

      starts.release(slow ?? "");
      const summary = await pass;

      expect(summary.reensured).toHaveLength(3);
      expect(launchedSessions(h, summary.launched)).toEqual(line);
    });

    test("once one's record fails, none more goes out: its row and the rows after it are left for the next pass", async () => {
      const h = harness(10);
      await missing(h, AT_ONCE + 2);
      h.store.addUnassigned(2);
      const starts = holdStarts(h.backend);
      let failing: string | undefined;
      const record = h.store.recordObservation.bind(h.store);
      h.store.recordObservation = async (ref, observation) => {
        const row = h.store.executions.get(ref.executionId);
        if (failing !== undefined && row?.sessionId === failing) {
          throw new Error("observation write refused");
        }
        return record(ref, observation);
      };

      const pass = h.run();
      await settle();
      expect(sent(h)).toHaveLength(AT_ONCE);

      failing = firstOf(sent(h));
      starts.release(failing);
      await settle();

      expect(sent(h)).toHaveLength(AT_ONCE);

      starts.releaseAll();
      const summary = await pass;

      expect(sent(h)).toHaveLength(AT_ONCE);
      expect(summary.reensured).toHaveLength(AT_ONCE - 1);
      expect(summary.reconcileFailed).toHaveLength(3);
      expect(summary.launched).toEqual([]);
      expect(h.store.executions.size).toBe(AT_ONCE + 2);
      expect(
        h.records
          .filter(
            (r) => r.message === "Reconciling execution failed; row left as is",
          )
          .map((r) => (r.fields as { error: Error }).error.message),
      ).toEqual([
        "observation write refused",
        "Another start threw this pass; none more goes out",
        "Another start threw this pass; none more goes out",
      ]);
    });

    test("a lock lost with rebuilds out sends none more and ends the pass only once they all answered", async () => {
      const h = harness(10);
      await missing(h, AT_ONCE + 2);
      const starts = holdStarts(h.backend);

      let ended = false;
      const pass = h.run().finally(() => {
        ended = true;
      });
      await settle();
      expect(sent(h)).toHaveLength(AT_ONCE);

      h.store.loseLock();
      starts.release(firstOf(sent(h)));
      await settle();

      expect(sent(h)).toHaveLength(AT_ONCE);
      expect(ended).toBe(false);
      expect(h.store.locked).toBe(true);

      starts.releaseAll();
      await expect(pass).rejects.toThrow("pass lock connection ended");

      expect(sent(h)).toHaveLength(AT_ONCE);
      expect(h.store.locked).toBe(false);
    });

    test("a stop only a rebuild saw still fails the pass, once it answered", async () => {
      const stop = new AbortController();
      const h = harness(10, { stop: stop.signal });
      await missing(h, 1);
      const gate = Promise.withResolvers<void>();
      h.backend.beforeCreate = async () => {
        await gate.promise;
        throw new Error("docker unavailable");
      };

      const pass = h.run();
      await settle();
      stop.abort(new Error("stopping"));
      gate.resolve();

      await expect(pass).rejects.toThrow("stopping");
      expect(h.store.locked).toBe(false);
    });
  });
});

describe("queue samples", () => {
  test("a pass ends with one sample carrying its slot limit", async () => {
    const { run, store } = harness(3);
    store.addUnassigned(5);
    await run();
    expect(store.queueSamples).toEqual([3]);
    await run();
    expect(store.queueSamples).toEqual([3, 3]);
  });

  test("a pass that cannot take the lock, and the reclaim entry points, write none", async () => {
    const { reclaim, run, store, backend, logger } = harness();
    store.locked = true;
    expect((await run()).skipped).toBe(true);
    store.locked = false;
    await reclaim();
    await reclaimNetworks({ backend, logger, store });
    expect(store.queueSamples).toEqual([]);
  });

  test("a sample that throws leaves the pass going to its end with the same summary, and says so once", async () => {
    const plain = harness(3);
    plain.store.addUnassigned(5);
    const failing = harness(3);
    failing.store.addUnassigned(5);
    failing.store.recordQueueSample = async () => {
      throw new Error("sample refused");
    };

    const expected = await plain.run();
    const summary = await failing.run();

    // Each store has sessions of its own: the planned ones differ by name.
    expect(withPlansCounted(summary)).toEqual(withPlansCounted(expected));
    expect(summary.launched).toHaveLength(3);
    expect(failing.backend.containers.size).toBe(3);
    expect(
      failing.records.filter((r) => r.message === "Queue sample not recorded"),
    ).toEqual([
      {
        level: "warn",
        message: "Queue sample not recorded",
        fields: { error: new Error("sample refused") },
      },
    ]);
    expect(
      failing.records.some((r) => r.message === "Scheduling pass completed"),
    ).toBe(true);
  });
});

describe("pass totals", () => {
  test("a pass adds what it launched, and the next the executions it went through", async () => {
    const { records, run, store } = harness(3);
    store.addUnassigned(2);

    await run();
    await run();

    expect(
      store.passes.map(({ outcome, launches, reconciled, idleStops }) => ({
        outcome,
        launches,
        reconciled,
        idleStops,
      })),
    ).toEqual([
      { outcome: "completed", launches: 2, reconciled: 0, idleStops: 0 },
      { outcome: "completed", launches: 0, reconciled: 2, idleStops: 0 },
    ]);
    expect(
      records.filter((r) => r.message === "Scheduling pass completed"),
    ).toMatchObject([
      { level: "info", fields: { outcome: "completed" } },
      { level: "info", fields: { outcome: "completed" } },
    ]);
  });

  test("a pass that cannot take the lock, and the reclaim entry points, add nothing", async () => {
    const { reclaim, run, store, backend, logger } = harness();
    store.locked = true;
    expect((await run()).skipped).toBe(true);
    store.locked = false;
    await reclaim();
    await reclaimNetworks({ backend, logger, store });
    expect(store.passes).toEqual([]);
  });

  test("totals that throw leave the pass going to its end with the same summary, and say so once", async () => {
    const plain = harness(3);
    plain.store.addUnassigned(5);
    const failing = harness(3);
    failing.store.addUnassigned(5);
    failing.store.recordPass = async () => {
      throw new Error("totals refused");
    };

    const expected = await plain.run();
    const summary = await failing.run();

    expect(withPlansCounted(summary)).toEqual(withPlansCounted(expected));
    expect(summary.launched).toHaveLength(3);
    expect(
      failing.records.filter((r) => r.message === "Pass totals not recorded"),
    ).toEqual([
      {
        level: "warn",
        message: "Pass totals not recorded",
        fields: { error: new Error("totals refused") },
      },
    ]);
    expect(
      failing.records.some((r) => r.message === "Scheduling pass completed"),
    ).toBe(true);
  });

  test("each step's time goes to its phase, and the whole to the pass's duration and its log line", async () => {
    let at = Date.parse("2026-12-17T00:00:00.000Z");
    const h = harness(3, { now: () => new Date(at) });
    h.store.addUnassigned(1);
    h.backend.workspaces.set("ap-ws-1", null);
    const taking =
      <A extends unknown[], R>(ms: number, call: (...args: A) => Promise<R>) =>
      async (...args: A) => {
        at += ms;
        return call(...args);
      };
    h.store.listActiveExecutions = taking(
      1_000,
      h.store.listActiveExecutions.bind(h.store),
    );
    h.store.reserveLaunch = taking(2_000, h.store.reserveLaunch.bind(h.store));
    h.store.runningTurns = taking(3_000, h.store.runningTurns.bind(h.store));
    const list = h.backend.listWorkspaces;
    if (!list) throw new Error("fixture has no workspace GC");
    h.backend.listWorkspaces = taking(4_000, list);

    await h.run();

    const phaseMs = {
      reconcile: 1_000,
      make_room: 3_000,
      fill: 2_000,
      workspaces: 4_000,
    };
    expect(h.store.passes).toMatchObject([{ durationMs: 10_000, phaseMs }]);
    expect(
      h.records
        .filter((r) => r.message === "Scheduling pass completed")
        .map((r) => r.fields),
    ).toMatchObject([{ duration_ms: 10_000, phase_ms: phaseMs }]);
    // Ten seconds is the line itself, not past it.
    expect(
      h.records.filter((r) => r.message === "Scheduling pass ran long"),
    ).toEqual([]);
  });

  test("a pass past ten seconds says so in one warn line", async () => {
    let at = Date.parse("2026-12-17T00:00:00.000Z");
    const h = harness(3, { now: () => new Date(at) });
    const list = h.store.listActiveExecutions.bind(h.store);
    h.store.listActiveExecutions = async (kind) => {
      at += 12_000;
      return list(kind);
    };

    await h.run();

    expect(h.store.passes).toMatchObject([{ durationMs: 12_000 }]);
    expect(
      h.records.filter((r) => r.message === "Scheduling pass ran long"),
    ).toEqual([
      {
        level: "warn",
        message: "Scheduling pass ran long",
        fields: {
          duration_ms: 12_000,
          phase_ms: {
            reconcile: 12_000,
            make_room: 0,
            fill: 0,
            workspaces: 0,
          },
        },
      },
    ]);
  });

  test("every workspace listed is counted, young or not", async () => {
    const { backend, records, run, store } = harness(3, {
      workspaceGcMinAgeSec: 3_600,
    });
    backend.workspaces.set("ap-ws-old", "session-old");
    backend.workspaces.set("ap-ws-young", "session-young");
    backend.workspaceDates.set("ap-ws-young", new Date());

    const summary = await run();

    expect(summary.workspacesScanned).toBe(2);
    expect(store.passes).toMatchObject([{ workspacesScanned: 2 }]);
    expect(
      records
        .filter((r) => r.message === "Scheduling pass completed")
        .map((r) => r.fields),
    ).toMatchObject([{ workspace_scanned_count: 2 }]);
  });
});

describe("reclaimWorkspaces", () => {
  test("frees finished workspaces without starting or replacing anything", async () => {
    // The caller has just been refused admission. A pass with no free slots
    // would still re-ensure the missing container below and replace the stale
    // one; this must do neither.
    const { backend, reclaim, store } = harness();
    store.addUnassigned(2);
    await harness().run();
    const [live] = store.addUnassigned(1);
    if (live === undefined) throw new Error("fixture has no session");
    const intent = await store.reserveLaunch({
      backend: "local_docker",
      queue: {
        owner: queueOwnerKeySchema.parse(`session:${live}`),
        source: queueSourceKeySchema.parse("chat"),
      },
      image: "sha256:worker:test",
      now: new Date(),
      resources: RESOURCES,
      sessionId: live,
      slotLimit: 10,
    });
    if (!intent) throw new Error("reservation refused");
    backend.ensureCalls.length = 0;
    backend.workspaces.set("ap-ws-done", "session-done");
    backend.workspaces.set("ap-ws-live", live);
    store.retainedSessions.add(live);

    const summary = await reclaim();

    expect(summary.workspacesReclaimed).toEqual(["ap-ws-done"]);
    expect(backend.workspaces.has("ap-ws-live")).toBe(true);
    // Nothing was launched, adopted or torn down.
    expect(backend.ensureCalls).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
    expect(summary.launched).toEqual([]);
    expect(summary.reensured).toEqual([]);
    expect(summary.replaced).toEqual([]);
  });

  test("a held lock skips it, as it does a whole pass", async () => {
    const { backend, reclaim, store } = harness();
    backend.workspaces.set("ap-ws-done", "session-done");
    await store.acquirePassLock();

    const summary = await reclaim();

    expect(summary.skipped).toBe(true);
    expect(backend.workspaces.has("ap-ws-done")).toBe(true);
  });

  test("a failed scan is reported, not swallowed", async () => {
    const { backend, reclaim } = harness();
    backend.failListWorkspaces = true;

    expect((await reclaim()).workspaceScanFailed).toBe(true);
  });
});

describe("runScheduler worker network reconcile", () => {
  test("a backend without isolation resources is never asked", async () => {
    const { backend, run } = harness();
    expect(backend.reconcileNetworks).toBeUndefined();

    const summary = await run();

    expect(summary.networksReclaimed).toEqual([]);
    expect(summary.networkScanFailed).toBe(false);
  });

  test("runs after orphans are terminated and before any slot is filled", async () => {
    const { backend, run, store } = harness();
    const order: string[] = [];
    backend.containers.set("exec-orphan#1", {
      exited: false,
      generation: 1,
      operationId: "op-orphan",
      sessionId: "session-orphan",
    });
    backend.duringTerminate = () => order.push("terminate");
    backend.duringEnsure = () => order.push("ensure");
    backend.reconcileNetworks = async () => {
      order.push("reconcile");
      return { failed: [], removed: [], repaired: [] };
    };
    store.addUnassigned(1);

    await run();

    // Admission creates networks; a leak it could have waited behind is
    // cleared first.
    expect(order).toEqual(["terminate", "reconcile", "ensure"]);
  });

  test("what the backend reports lands in the summary and the log", async () => {
    const { backend, records, run } = harness();
    backend.reconcileNetworks = async () => ({
      failed: [{ error: "still has members", id: "ap-net-stuck" }],
      removed: ["ap-net-gone"],
      repaired: ["ap-net-cut"],
    });

    const summary = await run();

    expect(summary.networksReclaimed).toEqual(["ap-net-gone"]);
    expect(summary.networksRepaired).toEqual(["ap-net-cut"]);
    expect(summary.networksFailed).toEqual(["ap-net-stuck"]);
    expect(
      records.some(
        (record) =>
          record.level === "error" &&
          (record.fields as { network_id?: string } | undefined)?.network_id ===
            "ap-net-stuck",
      ),
    ).toBe(true);
  });

  test("a failed listing is a scan failure and does not stop the pass", async () => {
    const { backend, run, store } = harness();
    backend.reconcileNetworks = async () => {
      throw new Error("daemon unreachable");
    };
    store.addUnassigned(1);

    const summary = await run();

    expect(summary.networkScanFailed).toBe(true);
    expect(summary.launched).toHaveLength(1);
  });
});

describe("reclaimNetworks", () => {
  test("reconciles worker networks and nothing else", async () => {
    const { backend, logger, store } = harness();
    store.addUnassigned(1);
    backend.reconcileNetworks = async () => ({
      failed: [{ error: "2 running proxies", id: "ap-net-live" }],
      removed: ["ap-net-gone"],
      repaired: [],
    });

    const summary = await reclaimNetworks({ backend, logger, store });

    expect(summary.networksReclaimed).toEqual(["ap-net-gone"]);
    expect(summary.networksFailed).toEqual(["ap-net-live"]);
    expect(backend.ensureCalls).toEqual([]);
    expect(summary.launched).toEqual([]);
  });

  test("a held lock skips it, so it never races a pass", async () => {
    const { backend, logger, store } = harness();
    let asked = false;
    backend.reconcileNetworks = async () => {
      asked = true;
      return { failed: [], removed: [], repaired: [] };
    };
    await store.acquirePassLock();

    const summary = await reclaimNetworks({ backend, logger, store });

    expect(summary.skipped).toBe(true);
    expect(asked).toBe(false);
  });

  test("a lock lost before the reconcile touches no network", async () => {
    const { backend, logger, store } = harness();
    let asked = false;
    backend.reconcileNetworks = async () => {
      asked = true;
      return { failed: [], removed: [], repaired: [] };
    };
    const acquire = store.acquirePassLock.bind(store);
    store.acquirePassLock = async () => {
      const lock = await acquire();
      store.loseLock();
      return lock;
    };

    await expect(reclaimNetworks({ backend, logger, store })).rejects.toThrow(
      "pass lock connection ended",
    );
    expect(asked).toBe(false);
    expect(store.locked).toBe(false);
  });

  test("a lock lost during the reconcile still fails it", async () => {
    const { backend, logger, store } = harness();
    backend.reconcileNetworks = async () => {
      store.loseLock();
      return { failed: [], removed: ["ap-net-gone"], repaired: [] };
    };

    await expect(reclaimNetworks({ backend, logger, store })).rejects.toThrow(
      "pass lock connection ended",
    );
    expect(store.locked).toBe(false);
  });
});

describe("runScheduler workspace GC", () => {
  test("reclaims a finished session's workspace and keeps a live one's", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-live", "session-live");
    backend.workspaces.set("ap-ws-done", "session-done");
    store.retainedSessions.add("session-live");

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual(["ap-ws-done"]);
    expect([...backend.workspaces.keys()]).toEqual(["ap-ws-live"]);
  });

  for (const via of ["run", "reclaim"] as const) {
    test(`a workspace younger than the GC age is not a candidate (${via})`, async () => {
      // It may be a launch's whose session row is not visible yet.
      const h = harness(10, { workspaceGcMinAgeSec: 3_600 });
      h.backend.workspaces.set("ap-ws-young", "session-young");
      h.backend.workspaces.set("ap-ws-old", "session-old");
      h.backend.workspaceDates.set(
        "ap-ws-young",
        new Date(Date.now() - 3_590_000),
      );
      h.backend.workspaceDates.set(
        "ap-ws-old",
        new Date(Date.now() - 3_610_000),
      );

      const summary = await (via === "run" ? h.run() : h.reclaim());

      expect(summary.workspacesReclaimed).toEqual(["ap-ws-old"]);
      expect([...h.backend.workspaces.keys()]).toEqual(["ap-ws-young"]);
    });
  }

  test("with no GC age given, an hour is the age", async () => {
    const { backend, run } = harness();
    backend.workspaces.set("ap-ws-young", "session-young");
    backend.workspaceDates.set("ap-ws-young", new Date(Date.now() - 3_590_000));

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual([]);
    expect([...backend.workspaces.keys()]).toEqual(["ap-ws-young"]);
  });

  test("a GC age of 0 makes a workspace made just now a candidate", async () => {
    const { backend, run } = harness(10, { workspaceGcMinAgeSec: 0 });
    backend.workspaces.set("ap-ws-new", "session-new");
    backend.workspaceDates.set("ap-ws-new", new Date());

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual(["ap-ws-new"]);
  });

  test("a longer age once set holds every workspace not known to be made under the fixed one, whenever it was made", async () => {
    const ago = (sec: number) => new Date(Date.now() - sec * 1_000);
    const { backend, run } = harness(10, {
      workspaceGcSetAgeSec: async () => 86_400,
    });
    // The release before made its own after this one's: a rollback between.
    for (const [id, age, fixed] of [
      ["ap-ws-older", 10_000, false],
      ["ap-ws-older-and-past", 90_000, false],
      ["ap-ws-this", 5_000, true],
      ["ap-ws-rolled-back", 3_700, false],
      ["ap-ws-this-and-young", 3_500, true],
    ] as const) {
      backend.workspaces.set(id, `session-of-${id}`);
      backend.workspaceDates.set(id, ago(age));
      if (fixed) backend.ageFixed.add(id);
    }

    const summary = await run();

    expect([...summary.workspacesReclaimed].sort()).toEqual([
      "ap-ws-older-and-past",
      "ap-ws-this",
    ]);
    expect([...backend.workspaces.keys()].sort()).toEqual([
      "ap-ws-older",
      "ap-ws-rolled-back",
      "ap-ws-this-and-young",
    ]);
  });

  test("an age once set below the fixed one shortens nothing", async () => {
    const { backend, run } = harness(10, {
      workspaceGcSetAgeSec: async () => 0,
    });
    backend.workspaces.set("ap-ws-young", "session-young");
    backend.workspaceDates.set("ap-ws-young", new Date(Date.now() - 3_500_000));

    expect((await run()).workspacesReclaimed).toEqual([]);
  });

  for (const via of ["run", "reclaim"] as const) {
    test(`an unread GC age reclaims no listed workspace, after the pending claims, and fails the pass (${via})`, async () => {
      const h = harness(10, {
        workspaceGcSetAgeSec: async () => {
          throw new InstallationConfigUnavailableError(null);
        },
      });
      h.store.pendingClaims.set("session-pending", {
        claimId: "claim-earlier",
        sessionId: "session-pending",
        workspaceId: "ap-ws-pending",
      });
      h.backend.workspaces.set("ap-ws-done", "session-done");

      const summary = await (via === "run" ? h.run() : h.reclaim());

      expect(h.store.settledClaims.map((claim) => claim.claimId)).toEqual([
        "claim-earlier",
      ]);
      expect([...h.backend.workspaces.keys()]).toEqual(["ap-ws-done"]);
      expect(summary.workspacesReclaimed).not.toContain("ap-ws-done");
      expect(summary.settingsUnread).toBe(true);
      expect(
        h.records.filter((r) => r.message.startsWith("Workspace GC age")),
      ).toEqual([
        {
          level: "warn",
          message:
            "Workspace GC age cannot be read; reclaiming no listed workspace",
          fields: { setting: null },
        },
      ]);
    });
  }

  test("limits that cannot be read skip the launches, not the reclaim", async () => {
    const { backend, records, run, store } = harness();
    backend.workspaces.set("ap-ws-done", "session-done");
    store.addUnassigned(1);
    const inspect = store.inspectDemand.bind(store);
    store.inspectDemand = async (input) => {
      // The store reads the budget only when it is asked for sessions.
      if (input.limit > 0) {
        throw new InstallationConfigUnavailableError("session_cost_limit_usd");
      }
      return inspect(input);
    };

    const summary = await run();

    expect(summary.launched).toEqual([]);
    expect(backend.ensureCalls).toHaveLength(0);
    expect(summary.workspacesReclaimed).toEqual(["ap-ws-done"]);
    expect(summary.settingsUnread).toBe(true);
    expect(
      records.filter((r) => r.message.startsWith("Launches skipped")),
    ).toEqual([
      {
        level: "warn",
        message: "Launches skipped: the session limits cannot be read",
        fields: { setting: "session_cost_limit_usd" },
      },
    ]);

    store.inspectDemand = async () => {
      throw new Error("connection reset");
    };
    await expect(run()).rejects.toThrow("connection reset");
  });

  test("asks the daemon before the database, never the other way round", async () => {
    // A session created between the two calls has to land in the retained
    // set. Listing after the query would make its brand-new workspace look
    // unowned by the time it was seen.
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-1", "session-1");
    const order: string[] = [];
    const listed = backend.listWorkspaces;
    if (!listed) throw new Error("fixture has no workspace GC");
    backend.listWorkspaces = async () => {
      order.push("list");
      return listed();
    };
    const filter = store.filterRetainedSessions.bind(store);
    store.filterRetainedSessions = async (ids, options) => {
      order.push("query");
      return filter(ids, options);
    };

    await run();

    expect(order).toEqual(["list", "query"]);
  });

  test("a workspace with no session label is left alone and reported", async () => {
    const { backend, records, run, store } = harness();
    backend.workspaces.set("ap-ws-unlabelled", null);

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspacesUnresolved).toEqual([]);
    expect(backend.workspaces.has("ap-ws-unlabelled")).toBe(true);
    // Never asked about: nothing here can turn it into a session id.
    expect(store.retainedQueries).toEqual([]);
    expect(records.some((r) => r.message.includes("carries no session"))).toBe(
      true,
    );
  });

  test("a mounted workspace stays and is counted unresolved", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-busy", "session-busy");
    backend.workspacesInUse.add("ap-ws-busy");
    void store;

    const summary = await run();

    expect(summary.workspacesUnresolved).toEqual(["ap-ws-busy"]);
    expect(backend.workspaces.has("ap-ws-busy")).toBe(true);
  });

  test("a removal that throws leaves the rest of GC running", async () => {
    const { backend, run } = harness();
    backend.workspaces.set("ap-ws-a", "session-a");
    backend.workspaces.set("ap-ws-b", "session-b");
    backend.failRemoveWorkspaceFor.add("ap-ws-a");

    const summary = await run();

    // A removal that threw is a fault, not a decision to leave it.
    expect(summary.workspacesFailed).toEqual(["ap-ws-a"]);
    expect(summary.workspacesUnresolved).toEqual([]);
    expect(summary.workspacesReclaimed).toEqual(["ap-ws-b"]);
  });

  test("a daemon that will not list reclaims nothing and does not fail the pass", async () => {
    const { backend, run, store } = harness();
    backend.failListWorkspaces = true;
    store.addUnassigned(1);

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspaceScanFailed).toBe(true);
    // The launches still happened; GC is the last step for exactly this reason.
    expect(summary.launched).toHaveLength(1);
  });

  test("a database that will not answer reclaims nothing", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-done", "session-done");
    store.failRetained = true;

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspaceScanFailed).toBe(true);
    expect(backend.workspaces.has("ap-ws-done")).toBe(true);
  });

  test("a refused session query's log line holds the driver's own words and the id count, not the values", async () => {
    const { backend, records, run, store } = harness();
    const sessionId = crypto.randomUUID();
    backend.workspaces.set("ap-ws-done", sessionId);
    const cause = Object.assign(
      new Error("bind message has 4467 parameter formats but 0 parameters"),
      { code: "08P01" },
    );
    store.filterRetainedSessions = async (ids) => {
      throw new Error(
        `Failed query: select "id" from "sessions" where "sessions"."id" in ($1)\nparams: ${ids.join(",")}`,
        { cause },
      );
    };

    const summary = await run();

    expect(summary.workspaceScanFailed).toBe(true);
    const failed = records.filter((r) =>
      r.message.startsWith("Listing workspaces for reclaim failed"),
    );
    expect(failed).toEqual([
      {
        level: "error",
        message: "Listing workspaces for reclaim failed; none reclaimed",
        fields: { error: expect.any(Error), session_count: 1 },
      },
    ]);
    const { error } = failed[0]?.fields as { error: Error };
    const line = logError(error, false);
    expect(line.causes).toEqual([
      { kind: "Error", message: cause.message, source_code: "08P01" },
    ]);
    expect(JSON.stringify(line)).not.toContain(sessionId);
  });

  test("a backend that does not own its workspaces runs no GC", async () => {
    const { backend, run, store } = harness(10, { workspaceGc: false });
    expect(backend.listWorkspaces).toBeUndefined();

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(store.retainedQueries).toEqual([]);
  });

  /** A hundred a pass, whatever the settings are. */
  const DETACHED = { detachedBatch: DETACHED_RECLAIM_BATCH };

  test("a stopped session past its TTL loses its workspace through a claim", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-stopped", "session-stopped");
    store.claimVerdicts.set("session-stopped", "claimed");

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual(["ap-ws-stopped"]);
    expect(backend.workspaces.has("ap-ws-stopped")).toBe(false);
    expect(store.settledClaims.map((claim) => claim.outcome)).toEqual([
      "removed",
    ]);
    expect(store.pendingClaims.size).toBe(0);
    const defaults = {
      stoppedTtlMs: DEFAULT_STOPPED_WORKSPACE_TTL_MS,
      pausedTtlMs: DEFAULT_PAUSED_WORKSPACE_TTL_MS,
      detachedTtlMs: DEFAULT_DETACHED_WORKSPACE_TTL_MS,
      ...DETACHED,
    };
    expect(DEFAULT_DETACHED_WORKSPACE_TTL_MS).toBe(24 * 60 * 60 * 1_000);
    expect(store.retainedTtls).toEqual([defaults]);
    expect(store.claimTtls).toEqual([defaults]);
  });

  test("the configured TTLs are the ones the store judges by, a hundred detached sessions a pass whatever they are", async () => {
    expect(DETACHED).toEqual({ detachedBatch: 100 });
    const configured = {
      stoppedTtlMs: 0,
      pausedTtlMs: 3_600_000,
      detachedTtlMs: 7_200_000,
    };
    const { backend, run, store } = harness(10, {
      workspaceTtls: async () => configured,
    });
    backend.workspaces.set("ap-ws-stopped", "session-stopped");

    await run();

    const ttls = { ...configured, ...DETACHED };
    expect(store.retainedTtls).toEqual([ttls]);
    expect(store.claimTtls).toEqual([ttls]);
  });

  test("a caller that names a detached batch is judged by its own", async () => {
    const ttls = { stoppedTtlMs: 0, detachedTtlMs: 1_000, detachedBatch: 2 };
    const { backend, run, store } = harness(10, {
      workspaceTtls: async () => ttls,
    });
    backend.workspaces.set("ap-ws-stopped", "session-stopped");

    await run();

    expect(store.retainedTtls).toEqual([ttls]);
    expect(store.claimTtls).toEqual([ttls]);
  });

  for (const via of ["run", "reclaim"] as const) {
    test(`unread TTLs claim no stopped or paused workspace, and the rest still goes (${via})`, async () => {
      let settledAtRead = -1;
      const h = harness(10, {
        workspaceTtls: async () => {
          settledAtRead = h.store.settledClaims.length;
          throw new InstallationConfigUnavailableError(
            "workspace_stopped_ttl_sec",
          );
        },
      });
      const { backend, records, store } = h;
      // An earlier pass's claim, its volume already gone from the listing.
      store.pendingClaims.set("session-pending", {
        claimId: "claim-earlier",
        sessionId: "session-pending",
        workspaceId: "ap-ws-pending",
      });
      backend.workspaces.set("ap-ws-closed", "session-closed");
      backend.workspaces.set("ap-ws-stopped", "session-stopped");
      store.claimVerdicts.set("session-stopped", "retained");

      const summary = await (via === "run" ? h.run() : h.reclaim());

      expect(settledAtRead).toBe(1);
      expect(store.retainedTtls).toEqual([{}]);
      expect(store.claimTtls).toEqual([{}, {}]);
      expect(store.settledClaims.map((claim) => claim.claimId)).toEqual([
        "claim-earlier",
      ]);
      expect(backend.workspaces.has("ap-ws-closed")).toBe(false);
      expect(backend.workspaces.has("ap-ws-stopped")).toBe(true);
      expect(summary.workspacesReclaimed).toContain("ap-ws-closed");
      expect(summary.workspaceScanFailed).toBe(false);
      expect(summary.settingsUnread).toBe(true);
      expect(
        records.filter((r) => r.message.startsWith("Workspace TTLs")),
      ).toEqual([
        {
          level: "warn",
          message:
            "Workspace TTLs cannot be read; keeping every stopped, paused and detached session's workspace",
          fields: { setting: "workspace_stopped_ttl_sec" },
        },
      ]);
    });
  }

  for (const via of ["run", "reclaim"] as const) {
    test(`a TTL read that fails otherwise fails the ${via}, after the pending claims are settled`, async () => {
      // A claim left pending keeps its session from resuming, so it is
      // settled before anything the read could stop.
      let settledAtRead = -1;
      const h = harness(10, {
        workspaceTtls: async () => {
          settledAtRead = h.store.settledClaims.length;
          throw new Error("boom");
        },
      });
      h.store.pendingClaims.set("session-pending", {
        claimId: "claim-earlier",
        sessionId: "session-pending",
        workspaceId: "ap-ws-pending",
      });
      h.backend.workspaces.set("ap-ws-stopped", "session-stopped");

      await expect(via === "run" ? h.run() : h.reclaim()).rejects.toThrow(
        "boom",
      );
      expect(settledAtRead).toBe(1);
      expect(h.store.pendingClaims.size).toBe(0);
      expect(h.backend.workspaces.has("ap-ws-stopped")).toBe(true);
    });
  }

  test("the verdict under the session lock wins over the listing's", async () => {
    // Between the listing and the claim the session was resumed: its
    // workspace is the one the next launch mounts.
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-resumed", "session-resumed");
    store.claimVerdicts.set("session-resumed", "retained");

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspacesUnresolved).toEqual([]);
    expect(backend.workspaces.has("ap-ws-resumed")).toBe(true);
  });

  test("a claimed removal that throws keeps the claim until a later pass settles it", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-stopped", "session-stopped");
    store.claimVerdicts.set("session-stopped", "claimed");
    backend.failRemoveWorkspaceFor.add("ap-ws-stopped");

    const first = await run();

    expect(first.workspacesFailed).toEqual(["ap-ws-stopped"]);
    // Whether the volume went is unknown, so resume stays refused.
    expect(store.pendingClaims.has("session-stopped")).toBe(true);
    expect(store.settledClaims).toEqual([]);

    // The removal did go through; the daemon just never said so.
    backend.failRemoveWorkspaceFor.clear();
    backend.workspaces.delete("ap-ws-stopped");
    const second = await run();

    expect(second.workspacesReclaimed).toEqual(["ap-ws-stopped"]);
    expect(store.settledClaims.map((claim) => claim.outcome)).toEqual([
      "removed",
    ]);
    expect(store.pendingClaims.size).toBe(0);
  });

  test("a pending claim is not claimed twice while its workspace is still listed", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-stopped", "session-stopped");
    store.claimVerdicts.set("session-stopped", "claimed");
    backend.failRemoveWorkspaceFor.add("ap-ws-stopped");
    await run();

    const again = await run();

    // Once from the sweep; the listing's second look is turned away.
    expect(again.workspacesFailed).toEqual(["ap-ws-stopped"]);
    expect(store.pendingClaims.size).toBe(1);
  });

  test("a pending claim never removes a name that now holds another session's workspace", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-stopped", "session-stopped");
    store.claimVerdicts.set("session-stopped", "claimed");
    backend.failRemoveWorkspaceFor.add("ap-ws-stopped");
    await run();

    // Between the passes the name came to carry someone else's workspace.
    backend.failRemoveWorkspaceFor.clear();
    backend.workspaces.set("ap-ws-stopped", "session-other");
    store.retainedSessions.add("session-other");
    const summary = await run();

    expect(backend.workspaces.get("ap-ws-stopped")).toBe("session-other");
    expect(summary.workspacesReclaimed).toEqual([]);
    expect(summary.workspacesUnresolved).toEqual(["ap-ws-stopped"]);
    expect(store.settledClaims.map((claim) => claim.outcome)).toEqual([
      "released",
    ]);
  });

  test("a mounted claimed workspace gives its claim back", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-busy", "session-busy");
    backend.workspacesInUse.add("ap-ws-busy");
    store.claimVerdicts.set("session-busy", "claimed");

    const summary = await run();

    expect(summary.workspacesUnresolved).toEqual(["ap-ws-busy"]);
    expect(store.settledClaims.map((claim) => claim.outcome)).toEqual([
      "released",
    ]);
    expect(store.pendingClaims.size).toBe(0);
  });

  test("a claim that cannot be settled is a failure and stays pending", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-stopped", "session-stopped");
    store.claimVerdicts.set("session-stopped", "claimed");
    store.failFinish = true;

    const summary = await run();

    expect(summary.workspacesFailed).toEqual(["ap-ws-stopped"]);
    expect(summary.workspacesReclaimed).toEqual([]);
    expect(store.pendingClaims.has("session-stopped")).toBe(true);
  });

  test("a claim the store cannot make leaves the workspace and fails the pass", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-done", "session-done");
    store.failClaim = true;

    const summary = await run();

    expect(summary.workspacesFailed).toEqual(["ap-ws-done"]);
    expect(backend.workspaces.has("ap-ws-done")).toBe(true);
  });

  test("pending claims that cannot be listed stop GC as a scan failure", async () => {
    const { backend, run, store } = harness();
    backend.workspaces.set("ap-ws-done", "session-done");
    store.listPendingWorkspaceReclaims = async () => {
      throw new Error("database down");
    };

    const summary = await run();

    expect(summary.workspaceScanFailed).toBe(true);
    expect(backend.workspaces.has("ap-ws-done")).toBe(true);
  });

  test("a workspace whose volume is already gone counts as reclaimed", async () => {
    // The scheduler asks for a removal it cannot know has already happened;
    // `absent` is the same end state, not a failure to report.
    const { backend, run } = harness();
    backend.workspaces.set("ap-ws-gone", "session-gone");
    backend.workspaces.delete("ap-ws-gone");
    const listed = backend.listWorkspaces;
    if (!listed) throw new Error("fixture has no workspace GC");
    backend.listWorkspaces = async () => [
      { createdAt: new Date(0), id: "ap-ws-gone", sessionId: "session-gone" },
    ];

    const summary = await run();

    expect(summary.workspacesReclaimed).toEqual(["ap-ws-gone"]);
  });
});

describe("launch spec", () => {
  test("a new launch is pinned to what the image names when it is reserved, once per pass", async () => {
    const { backend, run, store } = harness();
    backend.imageIds.set("worker:test", "sha256:first");
    store.addUnassigned(3);

    await run();

    expect(backend.resolveCalls).toEqual(["worker:test"]);
    expect(backend.ensureCalls).toHaveLength(3);
    for (const intent of backend.ensureCalls) {
      expect(intent.image).toBe("sha256:first");
      expect(intent.resources).toEqual(RESOURCES);
      expect(intent.launchSpec).toBe(
        launchSpecFingerprint("sha256:first", RESOURCES, "standard"),
      );
    }
    for (const row of store.executions.values()) {
      expect(row.image).toBe("sha256:first");
      expect(row.resources).toEqual(RESOURCES);
    }
  });

  test("every launch is reserved to run standard, which its build carries and its spec names", async () => {
    const { backend, run, store } = harness();
    backend.imageIds.set("worker:test", "sha256:first");
    store.addUnassigned(2);

    await run();

    expect(backend.ensureCalls).toHaveLength(2);
    for (const intent of backend.ensureCalls) {
      expect(intent.runtime).toBe("standard");
    }
    for (const row of store.executions.values()) {
      expect(row.runtime).toBe("standard");
    }
  });

  test("a launch reserved before the runtime was kept runs standard and keeps the spec its resource is labelled with", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [row] = [...store.executions.values()];
    if (!row?.image || !row.resources) throw new Error("no stored spec");
    // The same launch as a row from before the column existed.
    delete row.runtime;
    backend.ensureCalls.length = 0;
    const [name] = [...backend.containers.keys()];
    if (name === undefined) throw new Error("no container");
    backend.containers.delete(name);

    await run();

    const [intent] = backend.ensureCalls;
    expect(intent?.runtime).toBe("standard");
    expect(intent?.launchSpec).toBe(
      launchSpecFingerprint(row.image, row.resources),
    );
  });

  test("a launch rebuilt later asks for the runtime its row holds, and its spec names it", async () => {
    const { backend, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [row] = [...store.executions.values()];
    if (!row?.image || !row.resources) throw new Error("no stored spec");
    row.runtime = "highest";
    backend.ensureCalls.length = 0;
    const [name] = [...backend.containers.keys()];
    if (name === undefined) throw new Error("no container");
    backend.containers.delete(name);

    await run();

    const [intent] = backend.ensureCalls;
    expect(intent?.runtime).toBe("highest");
    expect(intent?.launchSpec).toBe(
      launchSpecFingerprint(row.image, row.resources, "highest"),
    );
  });

  describe("a launch at the highest level on an installation with no highest runtime", () => {
    test("a launch rebuilt is not built as standard, and is a failed launch that waits out its backoff", async () => {
      const { backend, run, store } = harness();
      store.addUnassigned(1);
      await run();
      const [row] = [...store.executions.values()];
      const [name] = [...backend.containers.keys()];
      if (!row || name === undefined) throw new Error("no launch");
      row.runtime = "highest";
      backend.containers.delete(name);
      backend.ensureCalls.length = 0;
      backend.highestInstalled = false;

      const refused = await run();

      expect(backend.ensureCalls.map((intent) => intent.runtime)).toEqual([
        "highest",
      ]);
      expect(backend.containers.size).toBe(0);
      expect(refused.failedLaunches).toHaveLength(1);
      expect(store.launchFailures).toHaveLength(1);
      expect(store.launchFailures[0]?.error).toContain("highest_unavailable");
      expect(row.launchFailureCount).toBe(1);
      expect(row.runtime).toBe("highest");

      // Installed later, the same launch is built, still at the highest level.
      backend.highestInstalled = true;
      store.elapse(30_000);
      await run();
      expect(backend.containers.size).toBe(1);
      expect(backend.ensureCalls.map((intent) => intent.runtime)).toEqual([
        "highest",
        "highest",
      ]);
    });

    test("a launch reserved at the highest level is not built as standard, and is a failed launch", async () => {
      const { backend, run, store } = harness();
      store.reserveAt = "highest";
      store.addUnassigned(1);
      backend.highestInstalled = false;

      const refused = await run();

      expect(backend.ensureCalls.map((intent) => intent.runtime)).toEqual([
        "highest",
      ]);
      expect(backend.containers.size).toBe(0);
      expect(refused.failedLaunches).toHaveLength(1);
      expect(refused.launched).toHaveLength(0);
      expect(store.launchFailures).toHaveLength(1);
      expect(store.launchFailures[0]?.error).toContain("highest_unavailable");
    });

    test("a launch committed and not yet built is not built as standard, and is a failed launch", async () => {
      const { backend, run, store } = harness();
      const row = store.seedActive({ runtime: "highest" });
      backend.highestInstalled = false;

      const refused = await run();

      expect(backend.ensureCalls.map((intent) => intent.runtime)).toEqual([
        "highest",
      ]);
      expect(backend.containers.size).toBe(0);
      expect(refused.failedLaunches).toHaveLength(1);
      expect(store.launchFailures).toHaveLength(1);
      expect(store.launchFailures[0]?.error).toContain("highest_unavailable");
      expect(row.launchFailureCount).toBe(1);
    });
  });

  test("a pass with nobody to admit does not ask for the image", async () => {
    const { backend, run } = harness();
    const summary = await run();
    expect(backend.resolveCalls).toEqual([]);
    expect(summary.imageUnresolved).toBe(false);
  });

  test("a launch re-created after a rollout runs what it was reserved with; only a new launch gets the new settings", async () => {
    const store = new MemoryStore();
    const backend = new FakeBackend();
    const { logger } = recordingLogger();
    const pass = (resources: typeof RESOURCES) =>
      runScheduler({
        backend,
        image: "worker:test",
        installedIsolation: INSTALLED,
        logger,
        resources,
        slotLimit: 10,
        store,
      });
    backend.imageIds.set("worker:test", "sha256:before");
    const [early] = store.addUnassigned(1);
    await pass(RESOURCES);

    // The tag moves and the limits change; then the early launch's
    // container disappears before any worker claimed it.
    backend.imageIds.set("worker:test", "sha256:after");
    const bigger = { ...RESOURCES, memoryBytes: RESOURCES.memoryBytes * 2 };
    backend.containers.clear();
    backend.ensureCalls.length = 0;
    const [late] = store.addUnassigned(1);
    const summary = await pass(bigger);

    expect(summary.reensured).toHaveLength(1);
    expect(summary.launched).toHaveLength(1);
    const rebuilt = backend.ensureCalls.find((i) => i.sessionId === early);
    const fresh = backend.ensureCalls.find((i) => i.sessionId === late);
    expect(rebuilt?.generation).toBe(1);
    expect(rebuilt?.image).toBe("sha256:before");
    expect(rebuilt?.resources).toEqual(RESOURCES);
    expect(fresh?.image).toBe("sha256:after");
    expect(fresh?.resources).toEqual(bigger);
  });

  test("an image that cannot be pinned admits nobody and fails the pass, and the rest of the pass still runs", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    backend.containers.clear();
    backend.ensureCalls.length = 0;
    store.addUnassigned(2);
    backend.failResolveImage = true;

    const summary = await run();

    expect(summary.imageUnresolved).toBe(true);
    expect(summary.launched).toEqual([]);
    // Reconciling what already exists does not need the configured image.
    expect(summary.reensured).toHaveLength(1);
    expect(backend.ensureCalls).toHaveLength(1);
    expect(store.executions.size).toBe(1);
    expect(
      records.some(
        (r) => r.level === "error" && r.message.includes("could not be pinned"),
      ),
    ).toBe(true);
  });

  test("a running resource built from another spec is replaced with the one the launch was reserved with", async () => {
    const { backend, records, run, store } = harness();
    store.addUnassigned(1);
    await run();
    const [name, container] = [...backend.containers.entries()][0] ?? [];
    if (!name || !container) throw new Error("no container");
    const row = store.executions.get(name.split("#")[0] ?? "");
    if (!row?.image || !row.resources) throw new Error("no stored spec");
    container.launchSpec = launchSpecFingerprint("sha256:other", RESOURCES);

    const summary = await run();

    expect(summary.replaced).toEqual([
      { executionId: row.executionId, generation: 1 },
    ]);
    expect(summary.reensured).toHaveLength(1);
    expect(row.replacementCount).toBe(1);
    expect(row.pendingReplacement).toBeNull();
    expect(store.confirmedGone).toEqual([]);
    const replacement = [...backend.containers.values()][0];
    expect(replacement?.launchSpec).toBe(
      launchSpecFingerprint(row.image, row.resources, "standard"),
    );
    expect(
      records.some(
        (r) => r.level === "warn" && r.message.includes("another launch spec"),
      ),
    ).toBe(true);
  });

  test("a spec mismatch is left alone on a claimed launch, an unlabelled resource, and a launch with no stored spec", async () => {
    const { backend, run, store } = harness();
    const other = launchSpecFingerprint("sha256:other", RESOURCES);
    // Claimed: a worker is bound, so the resource finishes where it is.
    store.addUnassigned(1);
    await run();
    const [claimedName, claimedContainer] =
      [...backend.containers.entries()][0] ?? [];
    const claimed = store.executions.get(claimedName?.split("#")[0] ?? "");
    if (!claimed || !claimedContainer) throw new Error("no launch");
    claimed.claimed = true;
    claimedContainer.launchSpec = other;
    // Unlabelled: from before the label, adopted as it always was.
    const unlabelled = store.seedActive({
      image: "sha256:worker:test",
      nonce: "nonce-unlabelled",
      nonceExpiresAt: new Date(Date.now() + NONCE_TTL_MS),
      resources: RESOURCES,
    });
    backend.containers.set(nameOf(unlabelled), {
      exited: false,
      generation: 1,
      operationId: unlabelled.operationId ?? "",
      sessionId: unlabelled.sessionId,
    });
    // No stored spec: nothing durable says what it should run.
    const legacy = store.seedActive({
      nonce: "nonce-legacy",
      nonceExpiresAt: new Date(Date.now() + NONCE_TTL_MS),
    });
    backend.containers.set(nameOf(legacy), {
      exited: false,
      generation: 1,
      launchSpec: other,
      nonce: "nonce-legacy",
      operationId: legacy.operationId ?? "",
      sessionId: legacy.sessionId,
    });
    backend.terminateCalls.length = 0;

    const summary = await run();

    expect(summary.replaced).toEqual([]);
    expect(backend.terminateCalls).toEqual([]);
  });

  test("a launch reserved before the spec was stored is re-created on the host's current settings", async () => {
    const { backend, run, store } = harness();
    const legacy = store.seedActive({});
    const summary = await run();
    expect(summary.reensured).toEqual([
      { executionId: legacy.executionId, generation: 1 },
    ]);
    const [intent] = backend.ensureCalls;
    expect(intent?.image).toBe("worker:test");
    expect(intent?.resources).toEqual(RESOURCES);
    expect(intent?.launchSpec).toBeNull();
    expect([...backend.containers.values()][0]?.launchSpec).toBeUndefined();
  });

  test("limits the host could never launch are refused before any pass starts", async () => {
    const store = new MemoryStore();
    const { logger } = recordingLogger();
    await expect(
      runScheduler({
        backend: new FakeBackend(),
        image: "worker:test",
        installedIsolation: INSTALLED,
        logger,
        resources: { ...RESOURCES, pidsLimit: 0 },
        slotLimit: 10,
        store,
      }),
    ).rejects.toThrow("pidsLimit 0 is not a positive integer");
    expect(store.locked).toBe(false);
  });
});

describe("a launch waiting for room", () => {
  const NO_ROOM =
    "0/1 nodes are available: 1 Insufficient memory. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.";

  async function waiting() {
    const h = harness();
    const [sessionId] = h.store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    h.backend.createPendingFor.add(sessionId);
    h.backend.unschedulableFor.set(sessionId, NO_ROOM);
    await h.run();
    const [intent] = h.backend.ensureCalls;
    if (!intent) throw new Error("no intent");
    const row = h.store.executions.get(intent.executionId);
    if (!row) throw new Error("no row");
    const ref = { executionId: intent.executionId, generation: 1 };
    return { ...h, ref, row, sessionId };
  }

  const waitLogs = (
    records: Array<{ level: string; message: string; fields?: unknown }>,
  ) =>
    records.filter((r) =>
      r.message.startsWith("Execution waiting for capacity"),
    );

  test("is recorded and logged with the provider's words, once", async () => {
    const { backend, records, ref, row, run } = await waiting();
    const ensured = backend.ensureCalls.length;

    const first = await run();
    const second = await run();

    expect(first.waitingForCapacity).toEqual([ref]);
    expect(second.waitingForCapacity).toEqual([ref]);
    expect(row.capacityWaitSince).not.toBeNull();
    // Waited on, not re-ensured every pass.
    expect(backend.ensureCalls).toHaveLength(ensured);
    expect(first.reensured).toEqual([]);
    expect(
      records.some(
        (r) => r.message === "Execution resource re-created from intent",
      ),
    ).toBe(false);
    const logged = waitLogs(records);
    expect(logged).toHaveLength(1);
    expect(logged[0]?.level).toBe("warn");
    expect(logged[0]?.fields).toMatchObject({
      unschedulable_reason: NO_ROOM,
      session_id: row.sessionId,
    });
  });

  test("is not replaced when its nonce runs out, and keeps it open", async () => {
    const { backend, ref, row, run } = await waiting();
    await run();
    const held = [...backend.containers.values()][0]?.nonce;
    row.nonceExpiresAt = new Date(Date.now() - 1);
    row.nonceExpired = true;

    const summary = await run();

    expect(summary.replaced).toEqual([]);
    expect(summary.waitingForCapacity).toEqual([ref]);
    expect([...backend.containers.values()][0]?.nonce).toBe(held);
    expect(row.nonceExpiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  test("ends when the resource it waited with has gone, as a Pod's wait always has", async () => {
    const { backend, records, row, run } = await waiting();
    await run();
    expect(row.providerRef).not.toBeNull();
    expect(row.capacityWaitSince).not.toBeNull();
    backend.containers.clear();

    await run();

    expect(row.capacityWaitSince).toBeNull();
    expect(
      records.find(
        (r) => r.message === "Execution waited for capacity and found it",
      )?.fields,
    ).toMatchObject({ found: false });
  });

  test("ends once the resource finds room", async () => {
    const { backend, records, row, run, sessionId } = await waiting();
    await run();
    backend.unschedulableFor.delete(sessionId);
    backend.createPendingFor.clear();
    const container = [...backend.containers.values()][0];
    if (!container) throw new Error("no container");
    container.started = true;

    const summary = await run();

    expect(summary.waitingForCapacity).toEqual([]);
    expect(row.capacityWaitSince).toBeNull();
    expect(
      records.some(
        (r) =>
          r.level === "info" &&
          r.message === "Execution waited for capacity and found it",
      ),
    ).toBe(true);
  });

  /** A claimed worker on its own session, idle since `idleSince`. */
  function claimedWorker(
    h: ReturnType<typeof harness>,
    executionId: string,
    idleSince: number,
  ) {
    const row = h.store.seedActive({
      claimed: true,
      executionId,
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set(`${executionId}#1`, {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    h.store.idleSince.set(row.sessionId, idleSince);
    return { ref: { executionId, generation: 1 }, row };
  }

  test("asks the worker idle longest to stop, one at a time, then the next", async () => {
    const h = harness();
    const older = claimedWorker(h, "exec-older", 1_000);
    const newer = claimedWorker(h, "exec-newer", 2_000);
    const [sessionId] = h.store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    h.backend.createPendingFor.add(sessionId);
    h.backend.unschedulableFor.set(sessionId, NO_ROOM);
    await h.run();

    const first = await h.run();
    expect(first.idleWorkersStopped).toEqual([older.ref]);
    expect(h.store.passes.at(-1)?.idleStops).toBe(1);
    expect(older.row.drainRequestedAt).toBeDefined();
    expect(newer.row.drainRequestedAt).toBeUndefined();
    // Stopped by its worker, not torn down by the scheduler.
    expect(h.backend.terminateCalls).toEqual([]);
    expect(
      h.records.some(
        (r) =>
          r.message ===
          "Idle worker asked to stop; a launch waits for its room",
      ),
    ).toBe(true);

    // While it is on its way out, nothing more is asked.
    expect((await h.run()).idleWorkersStopped).toEqual([]);

    // It went and the launch still has no room: the next one is asked.
    const container = h.backend.containers.get("exec-older#1");
    if (!container) throw new Error("no container");
    container.exited = true;
    const next = await h.run();
    expect(h.store.confirmedGone).toContain("exec-older");
    expect(next.idleWorkersStopped).toEqual([newer.ref]);
  });

  test("never asks a worker with a turn open, a person's answer awaited included", async () => {
    const h = harness();
    const busy = claimedWorker(h, "exec-busy", 1_000);
    h.store.busySessions.add(busy.row.sessionId);
    const [sessionId] = h.store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    h.backend.createPendingFor.add(sessionId);
    h.backend.unschedulableFor.set(sessionId, NO_ROOM);
    await h.run();

    const summary = await h.run();

    expect(summary.waitingForCapacity).toHaveLength(1);
    expect(summary.idleWorkersStopped).toEqual([]);
    expect(busy.row.drainRequestedAt).toBeUndefined();
    expect(h.backend.terminateCalls).toEqual([]);
  });

  test("a worker drained with its turn still open does not hold the next idle one back", async () => {
    const h = harness();
    const draining = claimedWorker(h, "exec-draining", 1_000);
    draining.row.drainRequestedAt = 0;
    h.store.busySessions.add(draining.row.sessionId);
    const idle = claimedWorker(h, "exec-idle", 2_000);
    const [sessionId] = h.store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    h.backend.createPendingFor.add(sessionId);
    h.backend.unschedulableFor.set(sessionId, NO_ROOM);
    await h.run();

    expect((await h.run()).idleWorkersStopped).toEqual([idle.ref]);
  });

  test("short of fifteen minutes it holds its slot and waits, and starts once room comes", async () => {
    const { backend, records, ref, row, run, sessionId, store } =
      await waiting();
    await run();
    const since = row.capacityWaitSince;

    for (const waited of [60_000, 15 * 60_000 - 61_000]) {
      store.elapse(waited);
      const summary = await run();
      expect(summary.waitingForCapacity).toEqual([ref]);
      expect(summary.replaced).toEqual([]);
      expect(summary.failedLaunches).toEqual([]);
      // Still meant to run, still holding its slot and its credential, and
      // still shown as waiting from when it began.
      expect(row.desiredState).toBe("running");
      expect(row.slotReleased).toBe(false);
      expect(row.nonce).not.toBeNull();
      expect(row.nonceExpired).toBe(false);
      expect(row.capacityWaitSince).toEqual(since);
    }
    expect(store.launchFailures).toEqual([]);
    expect(store.quarantined.size).toBe(0);
    expect(records.filter((r) => r.level === "error")).toEqual([]);

    backend.unschedulableFor.delete(sessionId);
    backend.createPendingFor.clear();
    const container = [...backend.containers.values()][0];
    if (!container) throw new Error("no container");
    container.started = true;
    const found = await run();

    expect(found.waitingForCapacity).toEqual([]);
    expect(row.capacityWaitSince).toBeNull();
    expect(row.desiredState).toBe("running");
    expect(
      records.find(
        (r) => r.message === "Execution waited for capacity and found it",
      )?.fields,
    ).toMatchObject({ waited_ms: 15 * 60_000 - 1_000 });
  });

  test("past fifteen minutes gives its slot back to the line without failing anything, and asks no idle worker to go once it has", async () => {
    const h = await waiting();
    const { backend, records, ref, row, run, store } = h;
    await run();
    const idle = claimedWorker(h, "exec-idle", 1_000);
    expect(idle.row.drainRequestedAt).toBeUndefined();

    store.elapse(15 * 60_000);
    const returned = await run();
    expect(returned.slotsReturnedForRoom).toEqual([ref]);
    expect(returned.waitingForCapacity).toEqual([]);
    expect(returned.idleWorkersStopped).toEqual([]);
    // Its kill is written and its door shut; its slot comes back with the
    // exit, as any killed launch's does.
    expect(row.desiredState).toBe("terminated");
    expect(row.nonce).toBeNull();
    expect(row.capacityWaitSince).toBeNull();
    expect(
      records.find(
        (r) =>
          r.message ===
          "Execution waited long for a node with room; its slot goes back to the line",
      ),
    ).toMatchObject({ level: "warn" });

    const gone = await run();
    expect(backend.terminateCalls).toContainEqual(ref);
    expect(store.confirmedGone).toContain(ref.executionId);
    expect(row.slotReleased).toBe(true);
    expect(gone.waitingForCapacity).toEqual([]);
    expect(gone.idleWorkersStopped).toEqual([]);
    expect(idle.row.drainRequestedAt).toBeUndefined();
    expect(store.launchFailures).toEqual([]);
    expect(store.quarantined.size).toBe(0);
    expect(records.filter((r) => r.level === "error")).toEqual([]);
  });
});

describe("a launch without room on the host", () => {
  const ROOM = 2;

  function crowded(sessions: number) {
    const h = harness(10);
    h.backend.roomLimit = ROOM;
    const sessionIds = h.store.addUnassigned(sessions);
    return { ...h, sessionIds };
  }

  const roomLogs = <R extends { message: string }>(records: R[]) =>
    records.filter(
      (r) => r.message === "Execution waiting for room; nothing was built",
    );

  test("never builds past the room, and every launch that waits holds its slot", async () => {
    const { backend, records, run, store } = crowded(5);

    const summaries = [];
    for (let pass = 0; pass < 4; pass += 1) {
      summaries.push(await run());
      expect(backend.containers.size).toBeLessThanOrEqual(ROOM);
    }

    expect(backend.containers.size).toBe(ROOM);
    const [first, ...later] = summaries;
    expect(first?.launched).toHaveLength(ROOM);
    // Each launch without room is reserved and holds its slot, as it would
    // with room: slots are counted the same either way.
    expect(first?.waitingForRoom).toHaveLength(5 - ROOM);
    expect(store.executions.size).toBe(5);
    for (const summary of later) {
      expect(summary.waitingForRoom).toEqual(first?.waitingForRoom ?? []);
      expect(summary.failedLaunches).toEqual([]);
      expect(summary.launchesBackingOff).toEqual([]);
    }
    expect(store.launchFailures).toEqual([]);
    // Said once per launch when its wait begins, not on every pass.
    expect(roomLogs(records)).toHaveLength(5 - ROOM);
    expect(roomLogs(records)[0]).toMatchObject({
      level: "warn",
      fields: { reason: `${ROOM} worker networks, at the limit of ${ROOM}` },
    });
  });

  test("goes on once a launch before it has ended and its network is gone", async () => {
    const { backend, run, store } = crowded(3);
    const first = await run();
    const [waiting] = first.waitingForRoom;
    if (!waiting) throw new Error("nothing waits");
    const [done] = first.launched;
    if (!done) throw new Error("nothing launched");

    // Its worker bound, ran, and is gone: the claimed exit the slot and the
    // network come back from.
    const row = store.executions.get(done.executionId);
    if (!row) throw new Error("no row");
    row.claimed = true;
    const container = backend.containers.get(`${done.executionId}#1`);
    if (!container) throw new Error("no container");
    container.exited = true;
    const after = await run();

    expect(store.confirmedGone).toContain(done.executionId);
    // The waiting launch is ahead of any launch reserved since.
    expect(after.waitingForRoom).not.toContainEqual(waiting);
    expect(after.reensured).toContainEqual(waiting);
    expect(backend.containers.has(`${waiting.executionId}#1`)).toBe(true);
    expect(backend.containers.size).toBeLessThanOrEqual(ROOM);
    expect(store.launchFailures).toEqual([]);
  });

  test("asks no idle worker to stop; it waits for one to end", async () => {
    const h = harness();
    h.backend.roomLimit = 1;
    const idle = h.store.seedActive({
      claimed: true,
      executionId: "exec-idle",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("exec-idle#1", {
      exited: false,
      generation: 1,
      operationId: idle.operationId ?? "op",
      sessionId: idle.sessionId,
    });
    h.store.idleSince.set(idle.sessionId, 1_000);
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(summary.waitingForRoom).toHaveLength(1);
    expect(summary.idleWorkersStopped).toEqual([]);
    expect(idle.drainRequestedAt).toBeUndefined();
    expect(h.backend.terminateCalls).toEqual([]);
  });

  /** One launch waits for room behind `ROOM` launched ones. */
  async function oneWaiting() {
    const h = crowded(ROOM + 1);
    const first = await h.run();
    const [ref] = first.waitingForRoom;
    if (!ref) throw new Error("nothing waits");
    const row = h.store.executions.get(ref.executionId);
    if (!row) throw new Error("no row");
    return { ...h, first, ref, row };
  }

  test("keeps waiting long past fifteen minutes, from when room was first refused, holding its slot: any launch would wait for the same room", async () => {
    const { records, ref, row, run, store } = await oneWaiting();
    const since = row.capacityWaitSince;
    expect(since).not.toBeNull();

    for (const waited of [15 * 60_000, 24 * 60 * 60_000]) {
      store.elapse(waited);
      const summary = await run();
      expect(summary.waitingForRoom).toEqual([ref]);
      expect(summary.failedLaunches).toEqual([]);
      expect(summary.launchesBackingOff).toEqual([]);
      expect(row.capacityWaitSince).toEqual(since);
      expect(row.desiredState).toBe("running");
      expect(row.slotReleased).toBe(false);
    }
    expect(store.launchFailures).toEqual([]);
    expect(store.quarantined.size).toBe(0);
    expect(row.launchFailureCount).toBe(0);
    expect(records.filter((r) => r.level === "error")).toEqual([]);
    expect(roomLogs(records)).toHaveLength(1);
    expect(roomLogs(records)[0]?.fields).toMatchObject({
      waiting_since: since?.toISOString(),
    });
  });

  test("launches as usual once room comes back, however long it waited, and its wait ends", async () => {
    const { backend, first, records, ref, row, run, store } =
      await oneWaiting();
    store.elapse(24 * 60 * 60_000);
    const [done] = first.launched;
    if (!done) throw new Error("nothing launched");
    const doneRow = store.executions.get(done.executionId);
    if (!doneRow) throw new Error("no row");
    doneRow.claimed = true;
    const container = backend.containers.get(`${done.executionId}#1`);
    if (!container) throw new Error("no container");
    container.exited = true;

    const built = await run();
    expect(built.reensured).toContainEqual(ref);
    expect(backend.containers.has(`${ref.executionId}#1`)).toBe(true);

    await run();
    expect(row.capacityWaitSince).toBeNull();
    expect(
      records.some(
        (r) => r.message === "Execution waited for capacity and found it",
      ),
    ).toBe(true);
    expect(row.desiredState).toBe("running");
    expect(store.launchFailures).toEqual([]);
  });

  test("holds no credential open while it waits: there is none until something is built", async () => {
    const { row, run, store } = await oneWaiting();
    store.elapse(24 * 60 * 60_000);
    await run();

    expect(row.nonce).toBeNull();
    expect(row.nonceExpiresAt).toBeNull();
  });

  test("with no room on the host for anyone, seven passes in a row fail nothing, and the pass after room comes back launches it", async () => {
    const h = harness(10);
    // The daemon has no network address left: every build is refused.
    h.backend.roomLimit = 0;
    const [sessionId] = h.store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");

    for (let pass = 0; pass < 7; pass += 1) {
      h.store.elapse(11 * 60_000);
      const summary = await h.run();
      expect(summary.waitingForRoom).toHaveLength(1);
      expect(summary.failedLaunches).toEqual([]);
      expect(summary.launchesQuarantined).toEqual([]);
    }
    const [row] = h.store.executions.values();
    if (!row) throw new Error("no row");
    expect(h.backend.ensureCalls).toHaveLength(7);
    expect(row.launchFailureCount).toBe(0);
    expect(row.desiredState).toBe("running");
    expect(row.slotReleased).toBe(false);
    expect(h.store.launchFailures).toEqual([]);
    expect(h.store.quarantined.size).toBe(0);
    expect(roomLogs(h.records)).toHaveLength(1);

    h.backend.roomLimit = undefined;
    const freed = await h.run();

    expect(freed.waitingForRoom).toEqual([]);
    expect(h.backend.containers.has(`${row.executionId}#1`)).toBe(true);
    expect(h.store.launchFailures).toEqual([]);
  });
});

describe("a full slot limit", () => {
  /** A claimed worker on its own session, idle since `idleSince`. */
  function idleWorker(
    h: ReturnType<typeof harness>,
    executionId: string,
    idleSince: number,
  ) {
    const row = h.store.seedActive({
      claimed: true,
      executionId,
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set(`${executionId}#1`, {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    h.store.idleSince.set(row.sessionId, idleSince);
    return { ref: { executionId, generation: 1 }, row };
  }

  const stopLogs = (h: ReturnType<typeof harness>) =>
    h.records.filter(
      (r) =>
        r.message === "Idle worker asked to stop; a session waits for its slot",
    );

  test("asks the workers idle longest to stop, one for each session that would launch", async () => {
    const h = harness(3);
    const newest = idleWorker(h, "idle-a", 3_000);
    const oldest = idleWorker(h, "idle-b", 1_000);
    const middle = idleWorker(h, "idle-c", 2_000);
    h.store.addUnassigned(2);

    const summary = await h.run();

    expect(summary.launched).toEqual([]);
    expect(summary.idleWorkersStopped).toEqual([oldest.ref, middle.ref]);
    expect(newest.row.drainRequestedAt).toBeUndefined();
    // Stopped by its worker, not torn down by the scheduler.
    expect(h.backend.terminateCalls).toEqual([]);
    expect(stopLogs(h).map((r) => r.fields)).toEqual([
      expect.objectContaining({
        execution_id: oldest.ref.executionId,
        reason: "slot_pressure",
        launchable_waiting: 2,
        stopping: 0,
      }),
      expect.objectContaining({
        execution_id: middle.ref.executionId,
        reason: "slot_pressure",
      }),
    ]);
  });

  test("with no slot free a session whose owner already runs slots, first in line, asks an idle worker to stop, and so does the one behind it", async () => {
    const h = harness(2);
    const older = idleWorker(h, "idle-a", 1_000);
    const newer = idleWorker(h, "idle-b", 2_000);
    h.store.addUnassigned(2);
    // The owners of both sessions in line already run slots elsewhere, as
    // many as the per-owner percent setting counts for two slots.
    ownersRunning(h, () => ownerThreshold(2));

    const summary = await h.run();

    expect(summary.launched).toEqual([]);
    expect(summary.idleWorkersStopped).toEqual([older.ref, newer.ref]);
  });

  test("the installation's per-owner percent setting does not change how many idle workers a full line asks to stop", async () => {
    const pass = async (ownerSharePercent?: number) => {
      const h = harness(
        10,
        ownerSharePercent === undefined ? {} : { ownerSharePercent },
      );
      for (let i = 0; i < 10; i += 1) idleWorker(h, `idle-${i}`, 1_000 + i);
      h.store.addUnassigned(1);
      ownersRunning(h, () => 1);
      return (await h.run()).idleWorkersStopped.length;
    };
    // Of ten slots the default percent counts one and 20% counts two: the
    // owner running one reaches that count at the default only.
    expect(ownerThreshold(10)).toBe(1);
    expect(ownerThreshold(10, 20)).toBe(2);
    expect(await pass()).toBe(1);
    expect(await pass(20)).toBe(1);
  });

  test("an idle worker's slot goes to the session whose owner runs fewer before the one whose owner runs more ahead of it in line", async () => {
    const h = harness(1);
    const idle = idleWorker(h, "idle-a", 1_000);
    const [past, under] = h.store.addUnassigned(2);
    ownersRunning(h, (sessionId) =>
      sessionId === past ? ownerThreshold(1) : 0,
    );

    expect((await h.run()).idleWorkersStopped).toEqual([idle.ref]);
    const container = h.backend.containers.get(nameOf(idle.ref));
    if (!container) throw new Error("no container");
    container.exited = true;
    const next = await h.run();

    expect(launchedSessions(h, next.launched)).toEqual([under]);
  });

  test("long work in line with every slot taken asks an idle worker to stop, as short work does", async () => {
    const h = harness(1);
    const idle = idleWorker(h, "idle-a", 1_000);
    const [waiting] = h.store.addUnassigned(1);
    // The one slot is long work's already, and long work waits for it.
    h.store.longSessions.add(idle.row.sessionId);
    h.store.longSessions.add(waiting as string);

    expect((await h.run()).idleWorkersStopped).toEqual([idle.ref]);
  });

  test("four free slots, three long sessions ahead of a short one in line: one read of the line launches the short session first and then all three long ones", async () => {
    const h = harness(4);
    const [long1, long2, long3, short1] = h.store.addUnassigned(4) as [
      string,
      string,
      string,
      string,
    ];
    for (const id of [long1, long2, long3]) h.store.longSessions.add(id);
    const reads: number[] = [];
    const inspect = h.store.inspectDemand.bind(h.store);
    h.store.inspectDemand = async (input) => {
      if (input.limit > 0) reads.push(input.limit);
      if (reads.length > 5) throw new Error("the line is read again and again");
      return inspect(input);
    };
    const reserved: string[] = [];
    const reserve = h.store.reserveLaunch.bind(h.store);
    h.store.reserveLaunch = async (input) => {
      reserved.push(input.sessionId);
      return reserve(input);
    };

    const summary = await h.run();

    // Long work takes three of the four slots: nothing holds it to fewer.
    expect(summary.launched).toHaveLength(4);
    expect(reads).toHaveLength(1);
    expect(reserved).toEqual([short1, long1, long2, long3]);
  });

  test("a session carrying a yielded long turn back launches after the short session behind it in line", async () => {
    const h = harness(4);
    const [back, short1] = h.store.addUnassigned(2) as [string, string];
    const inspect = h.store.inspectDemand.bind(h.store);
    h.store.inspectDemand = async (input) => {
      const demand = await inspect(input);
      return {
        ...demand,
        waiting: demand.waiting.map((w) =>
          w.sessionId === back ? { ...w, long: true, carriesYield: true } : w,
        ),
      };
    };
    const reserved: string[] = [];
    const reserve = h.store.reserveLaunch.bind(h.store);
    h.store.reserveLaunch = async (input) => {
      reserved.push(input.sessionId);
      return reserve(input);
    };

    await h.run();

    expect(reserved).toEqual([short1, back]);
  });

  test("thirty sessions waiting ask thirty idle workers to stop in one pass, the ones idle longest, and leave the thirty-first", async () => {
    const h = harness(31);
    const workers = Array.from({ length: 31 }, (_, i) =>
      idleWorker(h, `idle-${String(i).padStart(2, "0")}`, 1_000 + i),
    );
    h.store.addUnassigned(30);

    const first = await h.run();
    expect(first.idleWorkersStopped).toEqual(
      workers.slice(0, 30).map((w) => w.ref),
    );
    expect(workers[30]?.row.drainRequestedAt).toBeUndefined();
    // All thirty are on their way: the next pass asks for no more.
    expect((await h.run()).idleWorkersStopped).toEqual([]);
  });

  test("never asks a worker with a turn open, nor one whose checkpoint leaves a turn uncovered; the next idle one goes instead", async () => {
    const h = harness(3);
    const busy = idleWorker(h, "idle-busy", 1_000);
    h.store.busySessions.add(busy.row.sessionId);
    const uncovered = idleWorker(h, "idle-uncovered", 2_000);
    h.store.uncoveredSessions.add(uncovered.row.sessionId);
    const idle = idleWorker(h, "idle-covered", 3_000);
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(summary.idleWorkersStopped).toEqual([idle.ref]);
    expect(busy.row.drainRequestedAt).toBeUndefined();
    expect(uncovered.row.drainRequestedAt).toBeUndefined();
    expect(
      h.records.find(
        (r) => r.message === "Idle worker not asked to stop; the next one is",
      )?.fields,
    ).toEqual(
      expect.objectContaining({
        execution_id: uncovered.ref.executionId,
        refused: "uncovered",
      }),
    );
  });

  test("workers already on their way out count against the demand, so later passes ask no more", async () => {
    const h = harness(3);
    const first = idleWorker(h, "idle-1", 1_000);
    idleWorker(h, "idle-2", 2_000);
    idleWorker(h, "idle-3", 3_000);
    h.store.addUnassigned(2);
    expect((await h.run()).idleWorkersStopped).toHaveLength(2);

    // Asked, not gone yet: the room is on its way.
    expect((await h.run()).idleWorkersStopped).toEqual([]);

    // One went: its slot is filled, and the other one going covers the last.
    const container = h.backend.containers.get(nameOf(first.ref));
    if (!container) throw new Error("no container");
    container.exited = true;
    const next = await h.run();
    expect(h.store.confirmedGone).toContain(first.ref.executionId);
    expect(next.launched).toHaveLength(1);
    expect(next.idleWorkersStopped).toEqual([]);
  });

  test("a free slot is filled, not made", async () => {
    const h = harness(3);
    idleWorker(h, "idle-1", 1_000);
    idleWorker(h, "idle-2", 2_000);
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(summary.launched).toHaveLength(1);
    expect(summary.idleWorkersStopped).toEqual([]);
  });

  test("no session waiting, or a slot limit of zero, asks no worker to stop", async () => {
    const quiet = harness(2);
    idleWorker(quiet, "idle-1", 1_000);
    idleWorker(quiet, "idle-2", 2_000);
    expect((await quiet.run()).idleWorkersStopped).toEqual([]);

    const none = harness(0);
    const left = idleWorker(none, "idle-left", 1_000);
    none.store.addUnassigned(1);
    expect((await none.run()).idleWorkersStopped).toEqual([]);
    expect(left.row.drainRequestedAt).toBeUndefined();
  });

  test("a session no image could launch asks no worker to stop and is not held while no slot is free", async () => {
    const current: ImageRuntime = {
      engine: "claude",
      sdkVersion: "0.3.280",
      cliVersion: "2.1.280",
      profileDigestScheme: 1,
    };
    const h = harness(1, {
      imageRuntime: current,
      engineOfKind: (kind) =>
        ({ claude_agent_sdk: "claude", codex_app_server: "codex" })[kind],
    });
    const idle = idleWorker(h, "idle-1", 1_000);
    const [sealedOld, codex] = h.store.addUnassigned(2);
    h.store.pointers.set(sealedOld as string, {
      pointer: {
        kind: "recorded",
        runtime: { ...current, sdkVersion: "0.3.270" },
      },
      checkpointRevision: 3,
    });
    h.store.runtimeKinds.set(codex as string, "codex_app_server");

    const summary = await h.run();

    expect(summary.idleWorkersStopped).toEqual([]);
    expect(idle.row.drainRequestedAt).toBeUndefined();
    expect(summary.heldIncompatible).toEqual([]);
    expect(summary.waitingForEngine).toEqual([]);
    expect(h.store.held.size).toBe(0);
  });

  type Step = "input" | "pass" | "exit" | "claim" | "busy" | "idle";

  test("model check: across inputs, passes, exits, claims and turns, each pass asks only idle workers, no more than the demand, none while a slot is free, and every input launches in the end", async () => {
    await assertProperty(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        // Long enough that more sessions wait than there are slots.
        fc.array(
          fc.constantFrom<Step>(
            "input",
            "pass",
            "exit",
            "claim",
            "busy",
            "idle",
          ),
          { minLength: 10, maxLength: 60, size: "max" },
        ),
        async (slotLimit, steps) => {
          const h = harness(slotLimit);
          const rows = () => [...h.store.executions.values()];
          const live = () => rows().filter((r) => !r.slotReleased);
          const inputs: string[] = [];
          let clock = 0;
          // The worker takes its session's input: the signal is used up.
          const claim = (row: Launch) => {
            row.claimed = true;
            h.store.unassigned.delete(row.sessionId);
            h.store.idleSince.set(row.sessionId, ++clock);
          };
          const exit = (row: Launch) => {
            const container = h.backend.containers.get(nameOf(row));
            if (container) container.exited = true;
          };
          const pass = async () => {
            const busyBefore = new Set(h.store.busySessions);
            const asked = (await h.run()).idleWorkersStopped;
            const after = live();
            for (const ref of asked) {
              const row = h.store.executions.get(ref.executionId);
              expect(row && busyBefore.has(row.sessionId)).toBe(false);
            }
            if (after.length < slotLimit) expect(asked).toEqual([]);
            if (asked.length > 0) {
              const stopping = after.filter(
                (r) =>
                  r.drainRequestedAt !== undefined &&
                  !h.store.busySessions.has(r.sessionId) &&
                  !asked.some((a) => a.executionId === r.executionId),
              ).length;
              const waiting = [...h.store.unassigned].filter(
                (id) => !after.some((r) => r.sessionId === id),
              ).length;
              expect(asked.length + stopping).toBeLessThanOrEqual(waiting);
            }
          };
          for (const step of steps) {
            if (step === "input") inputs.push(...h.store.addUnassigned(1));
            else if (step === "pass") await pass();
            else if (step === "claim") {
              const row = live().find((r) => !r.claimed);
              if (row) claim(row);
            } else if (step === "exit") {
              const row = live().find((r) => r.drainRequestedAt !== undefined);
              if (row) exit(row);
            } else if (step === "busy") {
              // A worker asked to go is handed no turn.
              const row = live().find(
                (r) =>
                  r.claimed &&
                  r.drainRequestedAt === undefined &&
                  !h.store.busySessions.has(r.sessionId),
              );
              if (row) h.store.busySessions.add(row.sessionId);
            } else {
              const [sessionId] = h.store.busySessions;
              if (sessionId !== undefined) {
                h.store.busySessions.delete(sessionId);
                h.store.idleSince.set(sessionId, ++clock);
              }
            }
          }
          h.store.busySessions.clear();
          for (let i = 0; i < 4 * (inputs.length + slotLimit) + 4; i += 1) {
            await pass();
            for (const row of live()) {
              if (row.drainRequestedAt !== undefined) exit(row);
              else if (!row.claimed) claim(row);
            }
          }
          for (const sessionId of inputs) {
            expect(rows().some((r) => r.sessionId === sessionId)).toBe(true);
          }
        },
      ),
      { runs: 100 },
    );
  });
});

describe("turns asked to yield", () => {
  const YIELD = { enabled: true, holdSec: SEAT_RULES.slotHoldSec };
  /** Long work's turn time: a turn is asked once it ran past it. */
  const AFTER_S = SEAT_RULES.longTurnSec;
  const LONG_S = AFTER_S * 2;

  /** A claimed worker whose turn has run `ranS` seconds. */
  function runningTurn(
    h: ReturnType<typeof harness>,
    executionId: string,
    ranS: number,
  ): SlotTurn {
    const row = h.store.seedActive({
      claimed: true,
      executionId,
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set(`${executionId}#1`, {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    h.store.busySessions.add(row.sessionId);
    const turn: SlotTurn = {
      executionId,
      generation: 1,
      sessionId: parseSessionId(row.sessionId),
      turnRowId: h.store.slotTurns.length + 1,
      owner: queueOwnerKeySchema.parse(`session:${row.sessionId}`),
      source: queueSourceKeySchema.parse("chat"),
      ranMs: ranS * 1_000,
      asked: false,
      requestedAt: new Date(Date.now() - ranS * 1_000),
      yieldedRecently: false,
    };
    h.store.slotTurns.push(turn);
    return turn;
  }

  const refsOf = (turns: SlotTurn[]) =>
    turns.map(({ executionId, generation }) => ({ executionId, generation }));

  test("a pass with every slot taken asks a turn that ran past the yield time to stop for a session that waits, and asks it once", async () => {
    const h = harness(2, { turnYield: async () => YIELD });
    const long = runningTurn(h, "busy-long", AFTER_S + 1);
    runningTurn(h, "busy-short", AFTER_S);
    h.store.addUnassigned(1);

    const first = await h.run();

    expect(first.yieldsRequested).toEqual(refsOf([long]));
    expect(first.launched).toEqual([]);
    expect(long.asked).toBe(true);
    expect(
      h.records.filter((r) => r.message.startsWith("Turn asked to yield")),
    ).toHaveLength(1);
    // Asked already, and still wanted: the next pass leaves it as it is.
    const second = await h.run();
    expect(second.yieldsRequested).toEqual([]);
    expect(second.yieldsWithdrawn).toEqual([]);
    expect(long.asked).toBe(true);
  });

  test("a pass asks no turn while an idle worker can give its slot instead, and counts the slot it asked back", async () => {
    const h = harness(2, { turnYield: async () => YIELD });
    const long = runningTurn(h, "busy-long", LONG_S);
    const idle = h.store.seedActive({
      claimed: true,
      executionId: "idle-1",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("idle-1#1", {
      exited: false,
      generation: 1,
      operationId: idle.operationId ?? "op",
      sessionId: idle.sessionId,
    });
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(summary.idleWorkersStopped).toHaveLength(1);
    expect(summary.yieldsRequested).toEqual([]);
    expect(long.asked).toBe(false);
  });

  test("a session whose owner already runs slots asks an idle worker to stop and no turn to yield: the slot coming back is counted once", async () => {
    const h = harness(3, { turnYield: async () => YIELD });
    const long = runningTurn(h, "busy-long", LONG_S);
    // The long turn's owner runs one more slot, so it runs more than the
    // owner waiting.
    runningTurn(h, "busy-short", AFTER_S - 1).owner = long.owner;
    const idle = h.store.seedActive({
      claimed: true,
      executionId: "idle-1",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("idle-1#1", {
      exited: false,
      generation: 1,
      operationId: idle.operationId ?? "op",
      sessionId: idle.sessionId,
    });
    h.store.addUnassigned(1);
    ownersRunning(h, () => ownerThreshold(3), [
      { owner: long.owner, running: 2, releasedAt: null, lastSource: null },
    ]);

    const summary = await h.run();

    expect(summary.idleWorkersStopped).toHaveLength(1);
    expect(summary.yieldsRequested).toEqual([]);
    expect(long.asked).toBe(false);
  });

  test("no turn is asked for a session no image would launch", async () => {
    const h = harness(1, {
      turnYield: async () => YIELD,
      imageRuntime: {
        engine: "claude",
        sdkVersion: "0.3.280",
        cliVersion: "2.1.280",
        profileDigestScheme: 1,
      },
      engineOfKind: (kind) =>
        ({ claude_agent_sdk: "claude", codex_app_server: "codex" })[kind],
    });
    const long = runningTurn(h, "busy-long", LONG_S);
    const [waiting] = h.store.addUnassigned(1);
    // No configured image runs its engine.
    h.store.runtimeKinds.set(waiting as string, "codex_app_server");

    const summary = await h.run();

    expect(summary.yieldsRequested).toEqual([]);
    expect(long.asked).toBe(false);
  });

  test("a turn asked before is let off once nobody waits for its slot", async () => {
    const h = harness(1, { turnYield: async () => YIELD });
    const long = runningTurn(h, "busy-long", LONG_S);
    const [waiting] = h.store.addUnassigned(1);
    expect((await h.run()).yieldsRequested).toEqual(refsOf([long]));

    h.store.unassigned.delete(waiting as string);
    const summary = await h.run();

    expect(summary.yieldsWithdrawn).toEqual(refsOf([long]));
    expect(long.asked).toBe(false);
    expect(
      h.records.filter((r) => r.message.startsWith("Turn let off its yield")),
    ).toHaveLength(1);
  });

  test("switched off, a pass asks no turn and lets off the ones asked", async () => {
    const settings = { ...YIELD };
    const h = harness(1, { turnYield: async () => settings });
    const long = runningTurn(h, "busy-long", LONG_S);
    h.store.addUnassigned(1);
    expect((await h.run()).yieldsRequested).toEqual(refsOf([long]));

    settings.enabled = false;
    const summary = await h.run();

    expect(summary.yieldsRequested).toEqual([]);
    expect(summary.yieldsWithdrawn).toEqual(refsOf([long]));
  });

  test("a turn is listed from the later of long work's turn time and the hold time", async () => {
    const h = harness(1, {
      longWork: async () => ({ longTurnSec: 60 }),
      turnYield: async () => ({ enabled: true, holdSec: 120 }),
    });
    runningTurn(h, "busy", 90);
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(h.store.yieldAfterSecs).toEqual([120]);
    expect(summary.yieldsRequested).toEqual([]);
  });

  test("an operator who sets long work's turn time to ten minutes moves the yield time with it: a turn of six minutes is not asked, one past ten is", async () => {
    const h = harness(1, {
      longWork: async () => ({ longTurnSec: 600 }),
      turnYield: async () => YIELD,
    });
    const six = runningTurn(h, "busy-six", 360);
    h.store.addUnassigned(1);

    const first = await h.run();

    expect(h.store.yieldAfterSecs).toEqual([600]);
    expect(first.yieldsRequested).toEqual([]);
    expect(six.asked).toBe(false);
    six.ranMs = 600_001;
    expect((await h.run()).yieldsRequested).toEqual(refsOf([six]));
  });

  test("a turn the store will not ask is logged and the pass goes on", async () => {
    const h = harness(1, { turnYield: async () => YIELD });
    const long = runningTurn(h, "busy-long", LONG_S);
    h.store.yieldOutcomes.set(long.sessionId, "awaiting_input");
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(summary.yieldsRequested).toEqual([]);
    expect(
      h.records.filter((r) => r.message === "Turn not asked to yield"),
    ).toHaveLength(1);
  });

  test("a yield setting that cannot be read skips the asking and leaves the launches and what was asked", async () => {
    let unreadable = false;
    const h = harness(2, {
      turnYield: async () => {
        if (unreadable) {
          throw new InstallationConfigUnavailableError("turn_yield_enabled");
        }
        return YIELD;
      },
    });
    const long = runningTurn(h, "busy-long", LONG_S);
    h.store.addUnassigned(2);
    // One slot is free: the first waiting session launches, the second waits.
    const first = await h.run();
    expect(first.launched).toHaveLength(1);
    expect(first.yieldsRequested).toEqual(refsOf([long]));

    unreadable = true;
    const second = await h.run();

    expect(second.yieldsRequested).toEqual([]);
    expect(second.yieldsWithdrawn).toEqual([]);
    expect(first.settingsUnread).toBe(false);
    expect(second.settingsUnread).toBe(true);
    expect(long.asked).toBe(true);
    expect(
      h.records.filter(
        (r) => r.message === "Turn yields skipped: the setting cannot be read",
      ),
    ).toHaveLength(1);
  });

  test("twenty short sessions waiting with every slot taken ask twenty turns to yield in one pass", async () => {
    const h = harness(20, { turnYield: async () => YIELD });
    const turns = Array.from({ length: 20 }, (_, n) =>
      runningTurn(h, `busy-${String(n).padStart(2, "0")}`, LONG_S + n),
    );
    h.store.addUnassigned(20);

    const first = await h.run();

    expect(first.launched).toEqual([]);
    expect(first.yieldsRequested).toHaveLength(20);
    expect(turns.filter((turn) => turn.asked)).toHaveLength(20);
    // All twenty are asked and still wanted: the next pass asks no more.
    expect((await h.run()).yieldsRequested).toEqual([]);
  });

  test("with no turn that ran the yield time, the line is not read again", async () => {
    const h = harness(1, { turnYield: async () => YIELD });
    runningTurn(h, "busy", AFTER_S - 1);
    h.store.addUnassigned(1);
    let reads = 0;
    const inspect = h.store.inspectDemand.bind(h.store);
    h.store.inspectDemand = async (input) => {
      if (input.limit > 0) reads += 1;
      return inspect(input);
    };

    await h.run();

    // The pass's own read of the line, and none for yields.
    expect(reads).toBe(1);
  });
});

describe("turns that hold a slot while they wait on a person", () => {
  /** A claimed worker whose turn asked a person at `askedAt`. */
  function waitingTurn(
    h: ReturnType<typeof harness>,
    executionId: string,
    askedAt: number,
  ): PersonWait {
    const row = h.store.seedActive({
      claimed: true,
      executionId,
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set(`${executionId}#1`, {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    // Its turn is open: the worker is not idle.
    h.store.busySessions.add(row.sessionId);
    const wait = {
      executionId,
      generation: 1,
      sessionId: row.sessionId,
      askedAt: new Date(askedAt),
    };
    const later = [...h.store.personWaiting.later, wait].sort(
      (a, b) => a.askedAt.getTime() - b.askedAt.getTime(),
    );
    h.store.personWaiting = { ...h.store.personWaiting, later };
    return wait;
  }

  const refOf = ({ executionId, generation }: PersonWait) => ({
    executionId,
    generation,
  });
  const parkLogs = (h: ReturnType<typeof harness>) =>
    h.records.filter((r) =>
      r.message.startsWith("Turn waiting on a person parks now"),
    );

  test("with every slot taken, the turns that waited longest park now, one for each session that would launch", async () => {
    const h = harness(3);
    const newest = waitingTurn(h, "wait-a", 3_000);
    const oldest = waitingTurn(h, "wait-b", 1_000);
    const middle = waitingTurn(h, "wait-c", 2_000);
    h.store.addUnassigned(2);

    const summary = await h.run();

    expect(summary.launched).toEqual([]);
    expect(summary.parksHastened).toEqual([refOf(oldest), refOf(middle)]);
    expect(h.store.parksHastened).toEqual([oldest.sessionId, middle.sessionId]);
    expect(h.store.personWaiting.later).toEqual([newest]);
    // Parked by its worker, not torn down by the scheduler.
    expect(h.backend.terminateCalls).toEqual([]);
    expect(parkLogs(h).map((r) => r.fields)).toEqual([
      expect.objectContaining({
        execution_id: oldest.executionId,
        reason: "slot_pressure",
        launchable_waiting: 2,
        parking: 0,
      }),
      expect.objectContaining({ execution_id: middle.executionId }),
    ]);
    // Their room is on its way: the next pass asks for no more.
    expect((await h.run()).parksHastened).toEqual([]);
  });

  test("thirty sessions waiting, ten idle workers and twenty-five turns on a person: one pass stops the ten and brings twenty parks forward, those asked longest ago", async () => {
    const h = harness(35);
    const idle = Array.from({ length: 10 }, (_, i) => {
      const executionId = `idle-${String(i).padStart(2, "0")}`;
      const row = h.store.seedActive({
        claimed: true,
        executionId,
        image: "sha256:worker:test",
        observedState: "running",
      });
      h.backend.containers.set(`${executionId}#1`, {
        exited: false,
        generation: 1,
        operationId: row.operationId ?? "op",
        sessionId: row.sessionId,
      });
      h.store.idleSince.set(row.sessionId, 1_000 + i);
      return { executionId, generation: 1 };
    });
    const waits = Array.from({ length: 25 }, (_, i) =>
      waitingTurn(h, `wait-${String(i).padStart(2, "0")}`, 10_000 + i),
    );
    h.store.addUnassigned(30);

    const summary = await h.run();

    expect(summary.launched).toEqual([]);
    expect(summary.idleWorkersStopped).toEqual(idle);
    expect(summary.parksHastened).toEqual(waits.slice(0, 20).map(refOf));
    expect(h.store.personWaiting.later).toEqual(waits.slice(20));
  });

  test("a free slot or nobody in line brings no park forward", async () => {
    const quiet = harness(1);
    waitingTurn(quiet, "wait-a", 1_000);
    expect((await quiet.run()).parksHastened).toEqual([]);

    const roomy = harness(2);
    waitingTurn(roomy, "wait-a", 1_000);
    roomy.store.addUnassigned(1);
    const summary = await roomy.run();
    expect(summary.launched).toHaveLength(1);
    expect(summary.parksHastened).toEqual([]);
    expect(roomy.store.parksHastened).toEqual([]);
  });

  test("room already on its way is counted first: an idle worker asked this pass, a park already open", async () => {
    const withIdle = harness(2);
    const wait = waitingTurn(withIdle, "wait-a", 1_000);
    const idle = withIdle.store.seedActive({
      claimed: true,
      executionId: "idle-1",
      image: "sha256:worker:test",
      observedState: "running",
    });
    withIdle.backend.containers.set("idle-1#1", {
      exited: false,
      generation: 1,
      operationId: idle.operationId ?? "op",
      sessionId: idle.sessionId,
    });
    withIdle.store.addUnassigned(1);
    const first = await withIdle.run();
    expect(first.idleWorkersStopped).toHaveLength(1);
    expect(first.parksHastened).toEqual([]);
    // A second session in line gets the waiting turn's slot too.
    withIdle.store.addUnassigned(1);
    expect((await withIdle.run()).parksHastened).toEqual([refOf(wait)]);

    const parking = harness(2);
    waitingTurn(parking, "wait-a", 1_000);
    const other = waitingTurn(parking, "wait-b", 2_000);
    // The first one's park is open already.
    parking.store.personWaiting = { parking: 1, later: [other] };
    parking.store.addUnassigned(1);
    expect((await parking.run()).parksHastened).toEqual([]);
    parking.store.addUnassigned(1);
    expect((await parking.run()).parksHastened).toEqual([refOf(other)]);
  });

  test("a park time that does not move (its worker put the park off) is passed over for the next turn's", async () => {
    const h = harness(2);
    const putOff = waitingTurn(h, "wait-a", 1_000);
    const next = waitingTurn(h, "wait-b", 2_000);
    h.store.parkUnmoved.add(putOff.sessionId);
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(summary.parksHastened).toEqual([refOf(next)]);
    expect(h.store.parksHastened).toEqual([next.sessionId]);
  });

  test("with no slot free a session whose owner already runs slots brings a park forward too", async () => {
    const h = harness(1);
    const wait = waitingTurn(h, "wait-a", 1_000);
    h.store.addUnassigned(1);
    ownersRunning(h, () => ownerThreshold(1));

    expect((await h.run()).parksHastened).toEqual([refOf(wait)]);
  });

  test("a parking turn's slot goes to the session whose owner runs fewer before the one whose owner runs more ahead of it in line", async () => {
    const h = harness(1);
    const wait = waitingTurn(h, "wait-a", 1_000);
    const [past, under] = h.store.addUnassigned(2);
    ownersRunning(h, (sessionId) =>
      sessionId === past ? ownerThreshold(1) : 0,
    );

    expect((await h.run()).parksHastened).toEqual([refOf(wait)]);
    // The turn parked and its worker went.
    h.store.personWaiting = { parking: 0, later: [] };
    const container = h.backend.containers.get(nameOf(refOf(wait)));
    if (!container) throw new Error("no container");
    container.exited = true;
    const next = await h.run();

    expect(launchedSessions(h, next.launched)).toEqual([under]);
  });

  test("a session whose last launch just gave its slot back for want of a node brings no park forward", async () => {
    const h = harness(1);
    const wait = waitingTurn(h, "wait-a", 1_000);
    h.store.addUnassigned(1);
    const inspect = h.store.inspectDemand.bind(h.store);
    h.store.inspectDemand = async (input) => {
      const demand = await inspect(input);
      return {
        ...demand,
        waiting: demand.waiting.map((session) => ({
          ...session,
          returnedForRoom: true,
        })),
      };
    };

    expect((await h.run()).parksHastened).toEqual([]);
    // Nor with a warm seat up that it does not take.
    h.store.warm = 1;
    h.store.giveWarm = async () => null;
    expect((await h.run()).parksHastened).toEqual([]);
    // Once that time has passed it is counted as anyone is.
    h.store.inspectDemand = inspect;
    expect((await h.run()).parksHastened).toEqual([refOf(wait)]);
  });

  test("a session carrying a yielded turn back with both slots taken, one by long work, asks for a held slot as any waiting session does: the idle worker is stopped, and it launches once that slot is free", async () => {
    const h = harness(2);
    const wait = waitingTurn(h, "wait-a", 1_000);
    h.store.longSessions.add(wait.sessionId);
    const idle = h.store.seedActive({
      claimed: true,
      executionId: "idle-a",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("idle-a#1", {
      exited: false,
      generation: 1,
      operationId: idle.operationId ?? "op",
      sessionId: idle.sessionId,
    });
    h.store.idleSince.set(idle.sessionId, 1_000);
    const [back] = h.store.addUnassigned(1) as [string];
    const inspect = h.store.inspectDemand.bind(h.store);
    h.store.inspectDemand = async (input) => {
      const demand = await inspect(input);
      return {
        ...demand,
        waiting: demand.waiting.map((w) =>
          w.sessionId === back ? { ...w, long: true, carriesYield: true } : w,
        ),
      };
    };

    const full = await h.run();

    expect(full.launched).toEqual([]);
    expect(full.idleWorkersStopped.map((ref) => ref.executionId)).toEqual([
      "idle-a",
    ]);
    expect(full.parksHastened).toEqual([]);
    expect(idle.drainRequestedAt).toBeDefined();
    const container = h.backend.containers.get("idle-a#1");
    if (!container) throw new Error("no container");
    container.exited = true;
    const free = await h.run();

    expect(launchedSessions(h, free.launched)).toEqual([back]);
  });

  test("no running turn is asked to yield for a slot a parking turn is giving back", async () => {
    const turnYield = { enabled: true, holdSec: SEAT_RULES.slotHoldSec };
    const h = harness(2, { turnYield: async () => turnYield });
    const wait = waitingTurn(h, "wait-a", 1_000);
    const busy = h.store.seedActive({
      claimed: true,
      executionId: "busy-long",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("busy-long#1", {
      exited: false,
      generation: 1,
      operationId: busy.operationId ?? "op",
      sessionId: busy.sessionId,
    });
    h.store.busySessions.add(busy.sessionId);
    const long: SlotTurn = {
      executionId: "busy-long",
      generation: 1,
      sessionId: parseSessionId(busy.sessionId),
      turnRowId: 1,
      owner: queueOwnerKeySchema.parse(`session:${busy.sessionId}`),
      source: queueSourceKeySchema.parse("chat"),
      ranMs: SEAT_RULES.longTurnSec * 2_000,
      asked: false,
      requestedAt: new Date(0),
      yieldedRecently: false,
    };
    h.store.slotTurns.push(long);
    h.store.addUnassigned(1);

    const summary = await h.run();

    expect(summary.parksHastened).toEqual([refOf(wait)]);
    expect(summary.yieldsRequested).toEqual([]);
    expect(long.asked).toBe(false);
    // A second session in line has no cheaper slot left: the long turn is asked.
    h.store.addUnassigned(1);
    expect((await h.run()).yieldsRequested).toHaveLength(1);
  });

  test("parks brought forward, with the slots already on their way back, never pass the sessions that would launch", async () => {
    await assertProperty(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 8 }),
        async (slots, alreadyParking, inLine) => {
          const h = harness(slots);
          for (let i = 0; i < slots; i += 1) waitingTurn(h, `wait-${i}`, i);
          const parking = Math.min(alreadyParking, slots);
          h.store.personWaiting = {
            parking,
            later: h.store.personWaiting.later.slice(parking),
          };
          h.store.addUnassigned(inLine);

          const hastened = (await h.run()).parksHastened.length;

          expect(hastened).toBe(
            Math.max(0, Math.min(inLine - parking, slots - parking)),
          );
        },
      ),
    );
  });
});

describe("idle workers whose session left background work running", () => {
  /** The idle time workers are started with. */
  const IDLE_SEC = 120;
  const IDLE = { workerIdleSec: async () => IDLE_SEC };
  const MINUTE = 60_000;

  /** A claimed worker left with background work `idleForMs` ago. */
  function backgroundWorker(
    h: ReturnType<typeof harness>,
    executionId: string,
    idleForMs: number,
  ) {
    const row = h.store.seedActive({
      claimed: true,
      executionId,
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set(`${executionId}#1`, {
      exited: false,
      generation: 1,
      operationId: row.operationId ?? "op",
      sessionId: row.sessionId,
    });
    h.store.leftBackground(row.sessionId, idleForMs);
    return { ref: { executionId, generation: 1 }, row };
  }

  /** A session in line that a person waits on. */
  function personWaiting(h: ReturnType<typeof harness>): string {
    const [sessionId] = h.store.addUnassigned(1);
    if (!sessionId) throw new Error("no session");
    h.store.personSessions.add(sessionId);
    return sessionId;
  }

  const askLogs = (h: ReturnType<typeof harness>) =>
    h.records.filter(
      (r) =>
        r.message ===
        "Background work asked to stop; a turn waits for the seat",
    );

  test("with every slot a background worker's, no idle worker and no turn to park, the pass reads the line itself and asks the worker idle longest for the one person", async () => {
    const h = harness(2, IDLE);
    const five = backgroundWorker(h, "bg-five", 5 * MINUTE);
    const ten = backgroundWorker(h, "bg-ten", 10 * MINUTE);
    const waiting = personWaiting(h);

    const first = await h.run();

    expect(first.launched).toEqual([]);
    expect(first.idleWorkersStopped).toEqual([]);
    expect(first.seatHandoversAsked).toEqual([ten.ref]);
    expect(h.store.handovers.has(five.ref.executionId)).toBe(false);
    // Asked of its worker, not torn down by the scheduler.
    expect(h.backend.terminateCalls).toEqual([]);
    expect(askLogs(h).map((r) => r.fields)).toEqual([
      expect.objectContaining({
        execution_id: "bg-ten",
        session_id: ten.row.sessionId,
        person_waiting: 1,
        returning: 0,
      }),
    ]);
    // Asked and still wanted: the next pass asks no second worker for them.
    const second = await h.run();
    expect(second.seatHandoversAsked).toEqual([]);
    expect(second.seatHandoversWithdrawn).toEqual([]);

    // Its worker stopped, captured and went: the slot is the person's.
    const container = h.backend.containers.get("bg-ten#1");
    if (!container) throw new Error("no container");
    container.exited = true;
    h.store.handedOver = 1;
    const third = await h.run();
    expect(launchedSessions(h, third.launched)).toEqual([waiting]);
    expect(third.seatHandoversAsked).toEqual([]);
  });

  test("asks nothing for sessions nobody waits on, however many stand in line, and reads the line no further for a person", async () => {
    const h = harness(2, IDLE);
    backgroundWorker(h, "bg-a", 10 * MINUTE);
    backgroundWorker(h, "bg-b", 5 * MINUTE);
    h.store.addUnassigned(30);

    const summary = await h.run();

    expect(summary.seatHandoversAsked).toEqual([]);
    expect(h.store.handoverAsks).toEqual([]);
    expect(askLogs(h)).toEqual([]);
    expect(h.store.personFirstReads.filter((n) => n > 0)).toEqual([]);
    // A person in line: the same pass reads it for them.
    personWaiting(h);
    await h.run();
    expect(h.store.personFirstReads.filter((n) => n > 0)).toEqual([2]);
  });

  test("an idle worker with no background work is asked to go first, and no background work is stopped", async () => {
    const h = harness(2, IDLE);
    const background = backgroundWorker(h, "bg", 10 * MINUTE);
    const idle = h.store.seedActive({
      claimed: true,
      executionId: "idle",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("idle#1", {
      exited: false,
      generation: 1,
      operationId: idle.operationId ?? "op",
      sessionId: idle.sessionId,
    });
    personWaiting(h);

    const first = await h.run();

    expect(first.idleWorkersStopped).toEqual([
      { executionId: "idle", generation: 1 },
    ]);
    expect(first.seatHandoversAsked).toEqual([]);
    // A second person has no cheaper slot left: the background worker is asked.
    personWaiting(h);
    expect((await h.run()).seatHandoversAsked).toEqual([background.ref]);
  });

  test("a turn that only waits on a person parks first, and no background work is stopped", async () => {
    const h = harness(2, IDLE);
    const background = backgroundWorker(h, "bg", 10 * MINUTE);
    const asking = h.store.seedActive({
      claimed: true,
      executionId: "asking",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("asking#1", {
      exited: false,
      generation: 1,
      operationId: asking.operationId ?? "op",
      sessionId: asking.sessionId,
    });
    h.store.busySessions.add(asking.sessionId);
    h.store.personWaiting = {
      parking: 0,
      later: [
        {
          executionId: "asking",
          generation: 1,
          sessionId: asking.sessionId,
          askedAt: new Date(1_000),
        },
      ],
    };
    personWaiting(h);

    const first = await h.run();

    expect(first.parksHastened).toEqual([
      { executionId: "asking", generation: 1 },
    ]);
    expect(first.seatHandoversAsked).toEqual([]);
    personWaiting(h);
    expect((await h.run()).seatHandoversAsked).toEqual([background.ref]);
  });

  test("with a slot free the person launches there and nothing is asked; with no slots nothing is asked either", async () => {
    const h = harness(3, IDLE);
    backgroundWorker(h, "bg-a", 10 * MINUTE);
    backgroundWorker(h, "bg-b", 5 * MINUTE);
    const waiting = personWaiting(h);

    const summary = await h.run();

    expect(launchedSessions(h, summary.launched)).toEqual([waiting]);
    expect(summary.seatHandoversAsked).toEqual([]);
    expect(h.store.handoverAsks).toEqual([]);

    const none = harness(0, IDLE);
    backgroundWorker(none, "bg", 10 * MINUTE);
    personWaiting(none);
    expect((await none.run()).seatHandoversAsked).toEqual([]);
    expect(none.store.handoverAsks).toEqual([]);
  });

  test("a worker the store refuses (input came, or its work ended, since it was listed) is passed over and the next one asked", async () => {
    const h = harness(3, IDLE);
    const oldest = backgroundWorker(h, "bg-oldest", 15 * MINUTE);
    const middle = backgroundWorker(h, "bg-middle", 10 * MINUTE);
    const newest = backgroundWorker(h, "bg-newest", 5 * MINUTE);
    h.store.handoverOutcomes.set("bg-oldest", "not_waiting");
    personWaiting(h);

    const summary = await h.run();

    expect(summary.seatHandoversAsked).toEqual([middle.ref]);
    expect(h.store.handoverAsks).toEqual(["bg-oldest", "bg-middle"]);
    expect(h.store.handovers.has(oldest.ref.executionId)).toBe(false);
    expect(h.store.handovers.has(newest.ref.executionId)).toBe(false);
    expect(
      h.records.find(
        (r) =>
          r.message ===
          "Background work not asked to stop; the next worker's is",
      )?.fields,
    ).toEqual(
      expect.objectContaining({
        execution_id: "bg-oldest",
        refused: "not_waiting",
      }),
    );
  });

  test("a worker idle for less than the idle time, one with a turn open or queued, and one that stayed are not asked", async () => {
    const h = harness(3, IDLE);
    backgroundWorker(h, "bg-young", IDLE_SEC * 1_000 - 1_000);
    const busy = backgroundWorker(h, "bg-busy", 10 * MINUTE);
    h.store.busySessions.add(busy.row.sessionId);
    const stayed = backgroundWorker(h, "bg-stayed", 10 * MINUTE);
    h.store.stayedSessions.add(stayed.row.sessionId);
    personWaiting(h);

    expect((await h.run()).seatHandoversAsked).toEqual([]);
    expect(h.store.handoverAsks).toEqual([]);
  });

  test("the store is asked with the idle time the pass read, and without one nothing is asked", async () => {
    const h = harness(1, IDLE);
    const worker = backgroundWorker(h, "bg", 10 * MINUTE);
    personWaiting(h);
    const asked: number[] = [];
    const request = h.store.requestSeatHandover.bind(h.store);
    h.store.requestSeatHandover = async (ref, idleSec?: number) => {
      asked.push(idleSec ?? -1);
      return request(ref);
    };

    expect((await h.run()).seatHandoversAsked).toEqual([worker.ref]);
    expect(asked).toEqual([IDLE_SEC]);

    const unset = harness(1);
    backgroundWorker(unset, "bg", 10 * MINUTE);
    personWaiting(unset);
    expect((await unset.run()).seatHandoversAsked).toEqual([]);
    expect(unset.store.handoverAsks).toEqual([]);
  });

  test("two people ask two workers in one pass, and one ask standing leaves one more to ask", async () => {
    const h = harness(3, IDLE);
    const a = backgroundWorker(h, "bg-a", 15 * MINUTE);
    const b = backgroundWorker(h, "bg-b", 10 * MINUTE);
    const c = backgroundWorker(h, "bg-c", 5 * MINUTE);
    personWaiting(h);

    expect((await h.run()).seatHandoversAsked).toEqual([a.ref]);
    personWaiting(h);
    expect((await h.run()).seatHandoversAsked).toEqual([b.ref]);
    expect(h.store.handovers.has(c.ref.executionId)).toBe(false);

    const both = harness(3, IDLE);
    const x = backgroundWorker(both, "bg-x", 15 * MINUTE);
    const y = backgroundWorker(both, "bg-y", 10 * MINUTE);
    backgroundWorker(both, "bg-z", 5 * MINUTE);
    personWaiting(both);
    personWaiting(both);
    expect((await both.run()).seatHandoversAsked).toEqual([x.ref, y.ref]);
  });

  test("an ask no poll told its worker of stops counting once the untold time passed, and the next worker is asked", async () => {
    const h = harness(2, IDLE);
    const silent = backgroundWorker(h, "bg-silent", 15 * MINUTE);
    const next = backgroundWorker(h, "bg-next", 10 * MINUTE);
    personWaiting(h);
    expect((await h.run()).seatHandoversAsked).toEqual([silent.ref]);

    h.store.elapse(SEAT_RULES.handoverUntoldMs);
    expect((await h.run()).seatHandoversAsked).toEqual([]);
    h.store.elapse(1);
    const late = await h.run();

    expect(late.seatHandoversAsked).toEqual([next.ref]);
    // Left as it is: a poll that comes late still tells that worker.
    expect(late.seatHandoversWithdrawn).toEqual([]);
    expect(h.store.handovers.has(silent.ref.executionId)).toBe(true);
  });

  test("a worker told stops counting once the untold time passed with its slot not back: the next worker is asked for the same person, and the first never again in this idle stretch", async () => {
    const h = harness(3, IDLE);
    const slow = backgroundWorker(h, "bg-slow", 15 * MINUTE);
    const next = backgroundWorker(h, "bg-next", 10 * MINUTE);
    const last = backgroundWorker(h, "bg-last", 5 * MINUTE);
    personWaiting(h);
    expect((await h.run()).seatHandoversAsked).toEqual([slow.ref]);
    h.store.handoverTold(slow.ref.executionId);

    h.store.elapse(SEAT_RULES.handoverUntoldMs);
    expect((await h.run()).seatHandoversAsked).toEqual([]);
    h.store.elapse(1);
    const late = await h.run();

    expect(late.seatHandoversAsked).toEqual([next.ref]);
    // Told, its capture is its own to finish: the ask is not taken back.
    expect(late.seatHandoversWithdrawn).toEqual([]);
    expect(h.store.handovers.get(slow.ref.executionId)?.told).toBe(true);
    // One person and one ask counted: no third worker meanwhile.
    expect((await h.run()).seatHandoversAsked).toEqual([]);

    // The second takes as long: the third is asked, not the first again.
    h.store.handoverTold(next.ref.executionId);
    h.store.elapse(SEAT_RULES.handoverUntoldMs + 1);
    expect((await h.run()).seatHandoversAsked).toEqual([last.ref]);
    // The first one's capture failed after all, and it stayed: with the
    // third's time out too, no worker is left to ask, and it is not asked.
    h.store.handovers.delete(slow.ref.executionId);
    h.store.stayedSessions.add(slow.row.sessionId);
    h.store.handoverTold(last.ref.executionId);
    h.store.elapse(SEAT_RULES.handoverUntoldMs + 1);
    expect((await h.run()).seatHandoversAsked).toEqual([]);
    expect(h.store.handoverAsks).toEqual(["bg-slow", "bg-next", "bg-last"]);
  });

  test("an ask not told yet is taken back once the person got another slot; one that was told is left to its worker", async () => {
    const h = harness(2, IDLE);
    const untold = backgroundWorker(h, "bg-untold", 15 * MINUTE);
    const told = backgroundWorker(h, "bg-told", 10 * MINUTE);
    const first = personWaiting(h);
    const second = personWaiting(h);
    expect((await h.run()).seatHandoversAsked).toEqual([untold.ref, told.ref]);
    h.store.handoverTold(told.ref.executionId);

    // Both people are gone from the line (their sessions were closed).
    h.store.unassigned.delete(first);
    h.store.unassigned.delete(second);
    const summary = await h.run();

    expect(summary.seatHandoversWithdrawn).toEqual([untold.ref]);
    expect(h.store.handovers.has(untold.ref.executionId)).toBe(false);
    expect(h.store.handovers.get(told.ref.executionId)?.told).toBe(true);
    expect(
      h.records.some(
        (r) =>
          r.message ===
          "Background work no longer asked to stop; no person waits for the seat",
      ),
    ).toBe(true);
  });

  test("with a warm seat the store says it could give for each person, no worker is asked; an ask not told yet is taken back, one told is left to its worker", async () => {
    const none = harness(2, IDLE);
    backgroundWorker(none, "bg-a", 10 * MINUTE);
    personWaiting(none);
    none.store.warm = 1;
    expect((await none.run()).seatHandoversAsked).toEqual([]);
    expect(none.store.handoverAsks).toEqual([]);

    const h = harness(2, IDLE);
    const untold = backgroundWorker(h, "bg-untold", 15 * MINUTE);
    const told = backgroundWorker(h, "bg-told", 10 * MINUTE);
    personWaiting(h);
    personWaiting(h);
    expect((await h.run()).seatHandoversAsked).toEqual([untold.ref, told.ref]);
    h.store.handoverTold(told.ref.executionId);

    h.store.warm = 2;
    const summary = await h.run();

    expect(summary.seatHandoversAsked).toEqual([]);
    expect(summary.seatHandoversWithdrawn).toEqual([untold.ref]);
    expect(h.store.handovers.has(untold.ref.executionId)).toBe(false);
    expect(h.store.handovers.get(told.ref.executionId)?.told).toBe(true);
  });

  test("two warm seats the store says it could give serve two people, and no worker is asked", async () => {
    const h = harness(2, IDLE);
    backgroundWorker(h, "bg-a", 15 * MINUTE);
    backgroundWorker(h, "bg-b", 10 * MINUTE);
    personWaiting(h);
    personWaiting(h);
    h.store.warm = 2;

    expect((await h.run()).seatHandoversAsked).toEqual([]);
    expect(h.store.handoverAsks).toEqual([]);
  });

  test("no worker is asked for a person's session no image would launch", async () => {
    const h = harness(1, {
      ...IDLE,
      imageRuntime: {
        engine: "claude",
        sdkVersion: "0.3.280",
        cliVersion: "2.1.280",
        profileDigestScheme: 1,
      },
      engineOfKind: (kind) =>
        ({ claude_agent_sdk: "claude", codex_app_server: "codex" })[kind],
    });
    backgroundWorker(h, "bg", 10 * MINUTE);
    const waiting = personWaiting(h);
    // No configured image runs its engine.
    h.store.runtimeKinds.set(waiting, "codex_app_server");

    expect((await h.run()).seatHandoversAsked).toEqual([]);
    expect(h.store.handoverAsks).toEqual([]);
  });

  test("a slot a handover gave back goes to a person first, ahead of a session before them in line; with no person waiting it goes by the line", async () => {
    const h = harness(1, IDLE);
    const [agent] = h.store.addUnassigned(1);
    const person = personWaiting(h);
    h.store.handedOver = 1;
    // Less than `personSeatOpensAfterMs`: the agent's session takes no
    // person's seat yet.
    for (const id of [agent, person]) if (id) h.store.waitedFor.set(id, MINUTE);

    expect(launchedSessions(h, (await h.run()).launched)).toEqual([person]);

    // The same line with no handover's slot: the one in line first.
    const plain = harness(1, IDLE);
    const [ahead] = plain.store.addUnassigned(1);
    personWaiting(plain);
    expect(launchedSessions(plain, (await plain.run()).launched)).toEqual([
      ahead,
    ]);

    // Nobody a person waits on: the slot is not kept empty.
    const nobody = harness(1, IDLE);
    const [only] = nobody.store.addUnassigned(1);
    nobody.store.handedOver = 1;
    expect(launchedSessions(nobody, (await nobody.run()).launched)).toEqual([
      only,
    ]);
    expect(agent).toBeDefined();
  });

  test("a slot a handover gave back is a person's after the seats the line's yields keep, as many as the store counted in the whole line", async () => {
    // The session that just yielded stands past what the read holds: only
    // the store's count tells of it.
    const setUp = (entrusted: number | undefined) => {
      const h = harness(2, IDLE);
      const first = personWaiting(h);
      const [key] = h.store.addUnassigned(1);
      const second = personWaiting(h);
      h.store.handedOver = 1;
      h.store.entrusted = entrusted;
      for (const id of [first, key, second]) {
        if (id) h.store.waitedFor.set(id, MINUTE);
      }
      return { h, first, key, second };
    };

    // The first seat is the yield's, a short session's by the line; the
    // handover's seat after it is the next person's.
    const counted = setUp(1);
    expect(
      launchedSessions(counted.h, (await counted.h.run()).launched),
    ).toEqual([counted.first, counted.second]);

    // No yield in the whole line: the handover's seat is the first, and the
    // second goes by the line.
    const none = setUp(0);
    expect(launchedSessions(none.h, (await none.h.run()).launched)).toEqual([
      none.first,
      none.key,
    ]);
  });

  describe("warm seats", () => {
    /** The first session in line held a slot before and goes on with its work. */
    function goesOn(h: ReturnType<typeof harness>, sessionId: string) {
      const inspect = h.store.inspectDemand.bind(h.store);
      h.store.inspectDemand = async (input) => {
        const demand = await inspect(input);
        return {
          ...demand,
          waiting: demand.waiting.map((w) =>
            w.sessionId === sessionId ? { ...w, releasedAt: w.since } : w,
          ),
        };
      };
    }

    test("a warm seat goes to a session a person waits on, ahead of one going on with its work before them in line; with no person waiting it goes by the line", async () => {
      const setUp = (warm: number | undefined) => {
        const h = harness(1, IDLE);
        const [ahead] = h.store.addUnassigned(1) as [string];
        goesOn(h, ahead);
        const person = personWaiting(h);
        h.store.warm = warm;
        // Less than `personSeatOpensAfterMs`: the session going on takes no
        // person's seat yet.
        for (const id of [ahead, person]) h.store.waitedFor.set(id, MINUTE);
        return { h, ahead, person };
      };

      const warm = setUp(1);
      const summary = await warm.h.run();
      expect(launchedSessions(warm.h, summary.warmGiven)).toEqual([
        warm.person,
      ]);
      expect(summary.launched).toEqual([]);

      // The same line with no warm seat, said or not: the one in line first.
      for (const none of [setUp(0), setUp(undefined)]) {
        expect(launchedSessions(none.h, (await none.h.run()).launched)).toEqual(
          [none.ahead],
        );
      }

      // Nobody a person waits on: the warm seat is not kept empty.
      const nobody = harness(1, IDLE);
      const [only] = nobody.store.addUnassigned(1);
      nobody.store.warm = 1;
      expect(launchedSessions(nobody, (await nobody.run()).warmGiven)).toEqual([
        only,
      ]);
    });

    test("a person's session no warm worker can be given to still has a background worker asked for it", async () => {
      const h = harness(1, IDLE);
      const { ref } = backgroundWorker(h, "bg", 10 * MINUTE);
      personWaiting(h);
      h.store.warm = 1;
      h.store.giveWarm = async () => null;

      expect((await h.run()).seatHandoversAsked).toEqual([ref]);
    });

    /** Each of `sessionIds` would go on from its own volume as that is. */
    function keepVolumes(h: ReturnType<typeof harness>, sessionIds: string[]) {
      const give = h.store.giveWarm.bind(h.store);
      h.store.giveWarm = async (input) =>
        sessionIds.includes(input.sessionId) && !input.leaveVolume
          ? null
          : give(input);
    }

    test("a session that would go on from its own volume takes a free slot, and with none a warm seat only once nobody behind it takes it", async () => {
      const free = harness(1, IDLE);
      const [keeps] = free.store.addUnassigned(1) as [string];
      keepVolumes(free, [keeps]);
      free.store.warm = 1;
      const own = await free.run();
      expect(launchedSessions(free, own.launched)).toEqual([keeps]);
      expect(own.warmGiven).toEqual([]);

      for (const warm of [1, 2]) {
        const full = harness(1, IDLE);
        backgroundWorker(full, "bg", MINUTE);
        const [ahead, behind] = full.store.addUnassigned(2) as [string, string];
        keepVolumes(full, [ahead]);
        full.store.warm = warm;
        const summary = await full.run();
        expect(launchedSessions(full, summary.warmGiven)).toEqual(
          [behind, ahead].slice(0, warm),
        );
        expect(summary.launched).toEqual([]);
      }
    });

    test("no idle worker is stopped for a session that left its volume for a warm seat", async () => {
      const setUp = (warm: number, waiting = 1) => {
        const h = harness(1);
        const row = h.store.seedActive({
          claimed: true,
          executionId: "idle-a",
          image: "sha256:worker:test",
          observedState: "running",
        });
        h.backend.containers.set("idle-a#1", {
          exited: false,
          generation: 1,
          operationId: row.operationId ?? "op",
          sessionId: row.sessionId,
        });
        h.store.idleSince.set(row.sessionId, 1_000);
        const line = h.store.addUnassigned(waiting);
        keepVolumes(h, line);
        h.store.warm = warm;
        return { h, line };
      };
      expect((await setUp(1).h.run()).idleWorkersStopped).toEqual([]);
      expect((await setUp(0).h.run()).idleWorkersStopped).toHaveLength(1);

      // The one given it was not counted, as it just gave its slot back for
      // room: the one ahead of it, which takes no warm seat, still is.
      const { h, line } = setUp(1, 2);
      const [unfit, returned] = line;
      const give = h.store.giveWarm.bind(h.store);
      h.store.giveWarm = async (input) =>
        input.sessionId === unfit ? null : give(input);
      const inspect = h.store.inspectDemand.bind(h.store);
      h.store.inspectDemand = async (input) => {
        const demand = await inspect(input);
        return {
          ...demand,
          waiting: demand.waiting.map((session) =>
            session.sessionId === returned
              ? { ...session, returnedForRoom: true }
              : session,
          ),
        };
      };
      const summary = await h.run();
      expect(launchedSessions(h, summary.warmGiven)).toEqual([returned]);
      expect(summary.idleWorkersStopped).toHaveLength(1);
    });

    test("warm seats are a person's beside a handover's slot, after the seats the line's yields keep", async () => {
      const setUp = (warm: number) => {
        const h = harness(3, IDLE);
        const first = personWaiting(h);
        const [key] = h.store.addUnassigned(1) as [string];
        const second = personWaiting(h);
        const third = personWaiting(h);
        h.store.entrusted = 1;
        h.store.handedOver = 1;
        h.store.warm = warm;
        for (const id of [first, key, second, third]) {
          h.store.waitedFor.set(id, MINUTE);
        }
        return { h, first, key, second, third };
      };

      // The yield's seat goes by the line, the handover's to the next
      // person, and the warm one to the person after them.
      const one = setUp(1);
      const { warmGiven, launched } = await one.h.run();
      expect(launchedSessions(one.h, [...warmGiven, ...launched])).toEqual([
        one.first,
        one.second,
        one.third,
      ]);

      // No warm seat: the third seat goes by the line, to the key's session
      // and not the third person's.
      const none = setUp(0);
      expect(launchedSessions(none.h, (await none.h.run()).launched)).toEqual([
        none.first,
        none.second,
        none.key,
      ]);
    });

    test("with no warm seat a pass launches what planLaunches gives without one, and reads the line as it does today", async () => {
      await assertProperty(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 5 }),
          fc.array(fc.boolean(), { minLength: 0, maxLength: 8 }),
          fc.integer({ min: 0, max: 2 }),
          async (slots, people, handedOver) => {
            const run = async (warm: number | undefined) => {
              const h = harness(slots, IDLE);
              const ids = people.map((person) => {
                if (person) return personWaiting(h);
                const [id] = h.store.addUnassigned(1) as [string];
                return id;
              });
              for (const id of ids) h.store.waitedFor.set(id, MINUTE);
              h.store.handedOver = handedOver;
              h.store.warm = warm;
              // Only planned sessions are in the line the pass reads.
              await writeLaunchPlans({
                store: h.store,
                installed: h.installed,
                logger: h.logger,
              });
              const { waiting, owners } = await h.store.inspectDemand({
                limit: slots,
              });
              h.store.personFirstReads.length = 0;
              const launched = launchedSessions(h, (await h.run()).launched);
              // Session ids are each harness's own: compared by place in line.
              const place = (id: string | undefined) => ids.indexOf(id ?? "");
              return {
                launched: launched.map(place),
                planned: planLaunches({
                  seats: slots,
                  slotLimit: slots,
                  owners,
                  waiting,
                  personFirst: handedOver,
                }).launches.map((launch) => place(launch.sessionId)),
                reads: [...h.store.personFirstReads],
              };
            };

            const unsaid = await run(undefined);
            expect(unsaid.launched).toEqual(unsaid.planned);
            expect(await run(0)).toEqual(unsaid);
          },
        ),
      );
    });

    test("with no warm seat the line is read on past a session passed over as it is today, asking for no person first", async () => {
      for (const warm of [undefined, 0]) {
        const h = harness(2, IDLE);
        const [first] = h.store.addUnassigned(3) as [string, string, string];
        h.store.warm = warm;
        // The first in line is raced for: its slot goes on to the next, so
        // the line is read again for the one seat left.
        const reserve = h.store.reserveLaunch.bind(h.store);
        h.store.reserveLaunch = async (input) =>
          input.sessionId === first ? null : reserve(input);
        const reads: Array<{ limit: number; personFirst: number }> = [];
        const inspect = h.store.inspectDemand.bind(h.store);
        h.store.inspectDemand = async (input) => {
          // A read of no line (`limit` 0) only counts what is waiting.
          if (input.limit > 0) {
            reads.push({
              limit: input.limit,
              personFirst: input.personFirst ?? 0,
            });
          }
          return inspect(input);
        };
        await h.run();
        expect(reads).toEqual([
          { limit: 2, personFirst: 0 },
          { limit: 1, personFirst: 0 },
        ]);
      }
    });
  });

  test("a handover under way counts as a slot coming back: no turn is asked to yield for the same session, and no idle worker to go", async () => {
    const YIELD = { enabled: true, holdSec: SEAT_RULES.slotHoldSec };
    const setUp = (handover: boolean) => {
      const h = harness(3, { ...IDLE, turnYield: async () => YIELD });
      const background = backgroundWorker(h, "bg", 10 * MINUTE);
      if (handover) h.store.handoverTold(background.ref.executionId);
      const idle = h.store.seedActive({
        claimed: true,
        executionId: "idle",
        image: "sha256:worker:test",
        observedState: "running",
      });
      const busy = h.store.seedActive({
        claimed: true,
        executionId: "busy",
        image: "sha256:worker:test",
        observedState: "running",
      });
      for (const row of [idle, busy]) {
        h.backend.containers.set(`${row.executionId}#1`, {
          exited: false,
          generation: 1,
          operationId: row.operationId ?? "op",
          sessionId: row.sessionId,
        });
      }
      h.store.busySessions.add(busy.sessionId);
      const ranS = SEAT_RULES.longTurnSec * 2;
      h.store.slotTurns.push({
        executionId: "busy",
        generation: 1,
        sessionId: parseSessionId(busy.sessionId),
        turnRowId: 1,
        owner: queueOwnerKeySchema.parse(`session:${busy.sessionId}`),
        source: queueSourceKeySchema.parse("chat"),
        ranMs: ranS * 1_000,
        asked: false,
        requestedAt: new Date(Date.now() - ranS * 1_000),
        yieldedRecently: false,
      });
      return h;
    };

    // One session waits (nobody's person): the idle worker is asked to go.
    const without = setUp(false);
    without.store.addUnassigned(1);
    expect((await without.run()).idleWorkersStopped).toHaveLength(1);

    // With the handover's slot already coming, it is that session's.
    const coming = setUp(true);
    coming.store.addUnassigned(1);
    const summary = await coming.run();
    expect(summary.idleWorkersStopped).toEqual([]);
    expect(summary.yieldsRequested).toEqual([]);
    // A second session has no slot coming: the idle worker goes for it.
    coming.store.addUnassigned(1);
    expect((await coming.run()).idleWorkersStopped).toHaveLength(1);
  });

  test("with no background worker and no ask standing, the line is not read again", async () => {
    const h = harness(1, IDLE);
    const busy = h.store.seedActive({
      claimed: true,
      executionId: "busy",
      image: "sha256:worker:test",
      observedState: "running",
    });
    h.backend.containers.set("busy#1", {
      exited: false,
      generation: 1,
      operationId: busy.operationId ?? "op",
      sessionId: busy.sessionId,
    });
    h.store.busySessions.add(busy.sessionId);
    personWaiting(h);
    const limits: number[] = [];
    const inspect = h.store.inspectDemand.bind(h.store);
    h.store.inspectDemand = async (input) => {
      if (input.limit > 0) limits.push(input.limit);
      return inspect(input);
    };

    await h.run();

    // The pass's own read of the line, and none for handovers.
    expect(limits).toEqual([1]);
  });

  test("the line is read as far as every person a worker could be asked for", async () => {
    const h = harness(2, IDLE);
    backgroundWorker(h, "bg-a", 10 * MINUTE);
    backgroundWorker(h, "bg-b", 5 * MINUTE);
    personWaiting(h);
    const reads: Array<{ limit: number; personFirst: number | undefined }> = [];
    const inspect = h.store.inspectDemand.bind(h.store);
    h.store.inspectDemand = async (input) => {
      if (input.limit > 0) {
        reads.push({ limit: input.limit, personFirst: input.personFirst });
      }
      return inspect(input);
    };

    await h.run();

    expect(reads).toEqual([
      { limit: 2, personFirst: undefined },
      { limit: 2, personFirst: 2 },
    ]);
  });

  test("asks never pass the people waiting nor the workers that may be asked, whatever else stands in line", async () => {
    await assertProperty(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        async (slots, people, others) => {
          const h = harness(slots, IDLE);
          for (let i = 0; i < slots; i += 1) {
            backgroundWorker(h, `bg-${i}`, (10 + i) * MINUTE);
          }
          h.store.addUnassigned(others);
          for (let i = 0; i < people; i += 1) personWaiting(h);

          const asked = (await h.run()).seatHandoversAsked.length;

          expect(asked).toBe(Math.min(people, slots));
        },
      ),
    );
  });
});

describe("launch plans", () => {
  const planOf = (sessionId: string, installed = INSTALLED) =>
    planRowOf(
      { sessionId, workspaceId: null, agentId: null, agentLevel: null },
      installed,
    );
  const runtimeOf = (store: MemoryStore, sessionId: string) =>
    [...store.executions.values()].find((e) => e.sessionId === sessionId)
      ?.runtime;
  const launchedFor = (store: MemoryStore, launched: readonly ExecutionRef[]) =>
    launched.map((ref) => store.executions.get(ref.executionId)?.sessionId);

  test("every launch is reserved by its plan: no reservation names a runtime of its own", async () => {
    const { installed, run, store } = harness();
    store.addUnassigned(3);
    const inputs: ReserveLaunchInput[] = [];
    const reserve = store.reserveLaunch.bind(store);
    store.reserveLaunch = async (input) => {
      inputs.push(input);
      return reserve(input);
    };

    const summary = await run();

    expect(summary.launched).toHaveLength(3);
    expect(inputs).toHaveLength(3);
    for (const input of inputs) {
      expect(input.launchPlan).toEqual({ installed });
      expect(input.runtime).toBeUndefined();
    }
  });

  test("a session with no plan is not launched, and the sessions behind it are", async () => {
    const { run, store } = harness();
    const [unplanned, planned] = store.addUnassigned(2) as [string, string];
    store.planningOff = true;
    store.plans.set(planned, planOf(planned));

    const summary = await run();

    expect(launchedFor(store, summary.launched)).toEqual([planned]);
    expect(store.unassigned.has(unplanned)).toBe(true);
    expect(summary.failedLaunches).toEqual([]);
    expect(passFailed(summary)).toBe(false);
  });

  test("a held session fails nothing and waits in line; the sessions behind it launch, and it launches once the installation has the runtime", async () => {
    const { installed, records, run, store } = harness(10, {
      installedIsolation: { standard: false, highest: false },
    });
    const [held, behind] = store.addUnassigned(2) as [string, string];
    store.agentLevels.set(held, "highest");

    const first = await run();

    expect(
      records
        .filter((r) => r.message === "Scheduling pass completed")
        .map((r) => r.fields),
    ).toMatchObject([
      {
        launch_plans_held_count: 1,
        launch_plans_written_count: 2,
        plan_failed: false,
      },
    ]);
    expect(first.launchPlansHeld).toEqual([held]);
    expect(launchedFor(store, first.launched)).toEqual([behind]);
    expect(first.failedLaunches).toEqual([]);
    expect(passFailed(first)).toBe(false);
    expect(store.unassigned.has(held)).toBe(true);
    expect(runtimeOf(store, held)).toBeUndefined();

    // Held on, the next pass writes nothing and says nothing more.
    const kept = await run();
    expect(kept.launchPlansWritten).toEqual([]);
    expect(kept.launchPlansHeld).toEqual([]);
    expect(kept.launched).toEqual([]);

    installed.highest = true;
    const second = await run();

    expect(launchedFor(store, second.launched)).toEqual([held]);
    expect(runtimeOf(store, held)).toBe("highest");
  });

  test("a highest agent where only the standard runtime is installed launches in it, and its plan keeps the level it asked and says why", async () => {
    const { run, store } = harness();
    const [id] = store.addUnassigned(1) as [string];
    store.agentLevels.set(id, "highest");

    const summary = await run();

    expect(launchedFor(store, summary.launched)).toEqual([id]);
    expect(summary.launchPlansHeld).toEqual([]);
    expect(runtimeOf(store, id)).toBe("standard");
    expect(store.planLog).toMatchObject([
      {
        sessionId: id,
        outcome: "launch",
        level: "highest",
        runtime: "standard",
        deviation: "highest_unavailable",
        decidedBy: "installation",
      },
    ]);
  });

  describe("a hold an earlier rule wrote, with no input changed since", () => {
    const earlierHold = (
      sessionId: string,
      installed: InstalledIsolation,
    ): LaunchPlanRecord => ({
      sessionId,
      workspaceId: null,
      agentId: null,
      agentLevel: "highest",
      installed,
      outcome: "hold",
      level: "highest",
      runtime: null,
      deviation: "highest_unavailable",
      decidedBy: "installation",
    });

    test("is planned again where the standard runtime is installed, and the session launches in it", async () => {
      const { run, store } = harness();
      const [id] = store.addUnassigned(1) as [string];
      store.agentLevels.set(id, "highest");
      store.plans.set(id, earlierHold(id, INSTALLED));

      const summary = await run();

      expect(launchedFor(store, summary.launched)).toEqual([id]);
      expect(runtimeOf(store, id)).toBe("standard");
      expect(store.planLog).toMatchObject([
        { outcome: "launch", runtime: "standard" },
      ]);
    });

    test("is left alone where neither runtime is installed: nothing is written and the session waits", async () => {
      const none = { standard: false, highest: false };
      const { run, store } = harness(10, { installedIsolation: none });
      const [id] = store.addUnassigned(1) as [string];
      store.agentLevels.set(id, "highest");
      store.plans.set(id, earlierHold(id, none));

      const summary = await run();

      expect(summary.launchPlansWritten).toEqual([]);
      expect(summary.launched).toEqual([]);
      expect(store.planLog).toEqual([]);
      expect(store.unassigned.has(id)).toBe(true);
    });
  });

  test("an agent's level picks the runtime, and a standard one on an installation without it launches the default and says why", async () => {
    const { run, store } = harness(10, {
      installedIsolation: { standard: false, highest: true },
    });
    const [reduced, highest, standard] = store.addUnassigned(3) as [
      string,
      string,
      string,
    ];
    store.agentLevels.set(reduced, "reduced");
    store.agentLevels.set(highest, "highest");
    store.agentLevels.set(standard, "standard");

    await run();

    expect(runtimeOf(store, reduced)).toBe("default");
    expect(runtimeOf(store, highest)).toBe("highest");
    expect(runtimeOf(store, standard)).toBe("default");
    expect(
      store.planLog.find((plan) => plan.sessionId === standard),
    ).toMatchObject({
      level: "standard",
      deviation: "standard_unavailable",
      decidedBy: "installation",
    });
  });

  test("planning that throws leaves the pass launching what has a plan, and fails the pass", async () => {
    const { records, run, store } = harness();
    const [planned] = store.addUnassigned(1) as [string];
    store.plans.set(planned, planOf(planned));
    store.planListFails = true;
    store.addUnassigned(1);

    const summary = await run();

    expect(launchedFor(store, summary.launched)).toEqual([planned]);
    expect(summary.planFailed).toBe(true);
    expect(passFailed(summary)).toBe(true);
    expect(
      records.filter((r) => r.message === "Launch plans not written"),
    ).toMatchObject([{ level: "error" }]);
    expect(
      records
        .filter((r) => r.message === "Scheduling pass completed")
        .map((r) => r.fields),
    ).toMatchObject([{ plan_failed: true }]);
  });

  test("a plan that cannot be written for one session fails the pass and the other sessions launch", async () => {
    const { run, store } = harness();
    const [bad, good] = store.addUnassigned(2) as [string, string];
    store.planWriteFails.add(bad);

    const summary = await run();

    expect(launchedFor(store, summary.launched)).toEqual([good]);
    expect(summary.planFailed).toBe(true);
    expect(passFailed(summary)).toBe(true);
  });

  test("a pass that finds the lock held still plans, and says it skipped", async () => {
    const { run, store } = harness();
    const [id] = store.addUnassigned(1) as [string];
    store.locked = true;

    const summary = await run();

    expect(summary.skipped).toBe(true);
    expect(summary.launchPlansWritten).toEqual([id]);
    expect(store.plans.get(id)?.outcome).toBe("launch");
  });

  // Q-d, Q-b, Q-e: whatever order levels, installations, passes and
  // cancellations come in, a launch runs in the runtime the level and the
  // installation of its pass choose; a held session is never launched, and a
  // cancelled one is never planned for.
  test("a launch always runs in what its pass's levels and installation choose", async () => {
    const level = fc.constantFrom<SecurityLevel | null>(
      null,
      "reduced",
      "standard",
      "highest",
    );
    const step = fc.oneof(
      fc.record({
        kind: fc.constant("level" as const),
        session: fc.integer({ min: 0, max: 2 }),
        level,
      }),
      fc.record({
        kind: fc.constant("installed" as const),
        standard: fc.boolean(),
        highest: fc.boolean(),
      }),
      fc.record({ kind: fc.constant("run" as const) }),
      fc.record({
        kind: fc.constant("cancel" as const),
        session: fc.integer({ min: 0, max: 2 }),
      }),
    );
    await assertProperty(
      fc.asyncProperty(fc.array(step, { maxLength: 24 }), async (steps) => {
        const { installed, run, store } = harness(3);
        const sessions = store.addUnassigned(3);
        const cancelled = new Set<string>();
        for (const next of steps) {
          if (next.kind === "level") {
            const id = sessions[next.session] as string;
            if (next.level === null) store.agentLevels.delete(id);
            else store.agentLevels.set(id, next.level);
          } else if (next.kind === "installed") {
            installed.standard = next.standard;
            installed.highest = next.highest;
          } else if (next.kind === "cancel") {
            const id = sessions[next.session] as string;
            store.unassigned.delete(id);
            cancelled.add(id);
          } else {
            const known = new Set(store.executions.keys());
            const planned = store.planLog.length;
            const summary = await run();
            expect(passFailed(summary)).toBe(false);
            for (const plan of store.planLog.slice(planned)) {
              expect(cancelled.has(plan.sessionId)).toBe(false);
            }
            for (const row of store.executions.values()) {
              if (known.has(row.executionId)) continue;
              const chosen = chooseWorkerIsolation({
                installed,
                agentLevel: store.agentLevels.get(row.sessionId) ?? "standard",
                lowest: "reduced",
              });
              expect(chosen.kind).toBe("launch");
              if (chosen.kind === "launch") {
                expect(row.runtime).toBe(chosen.runtime);
              }
            }
          }
        }
      }),
    );
  });

  type IsolationEvent =
    | "kata in"
    | "kata out"
    | "gvisor in"
    | "gvisor out"
    | "level"
    | "plan"
    | "reserve";
  const ISOLATION_EVENTS: IsolationEvent[] = [
    "kata in",
    "kata out",
    "gvisor in",
    "gvisor out",
    "level",
    "plan",
    "reserve",
  ];
  const everyOrder = (length: number): IsolationEvent[][] =>
    length === 0
      ? [[]]
      : everyOrder(length - 1).flatMap((head) =>
          ISOLATION_EVENTS.map((event) => [...head, event]),
        );

  // The levels `level` steps through; the agent starts at highest.
  const NEXT_LEVEL: Record<SecurityLevel, SecurityLevel> = {
    highest: "reduced",
    reduced: "standard",
    standard: "highest",
  };
  const STRENGTH = { default: 0, standard: 1, highest: 2 } as const;
  const ASKED = { reduced: 0, standard: 1, highest: 2 } as const;

  test.each([
    { start: "a fresh session", leftover: false },
    { start: "a hold an earlier rule left", leftover: true },
  ])(
    "model check: from $start, every order of up to five runtime, level, planning and reservation events keeps a launch no weaker than its plan says, a highest agent off the default runtime, no hold where a runtime is installed, and a repeated pass writing nothing",
    async ({ leftover }) => {
      const quiet: SchedulerLogger = {
        error: () => undefined,
        info: () => undefined,
        warn: () => undefined,
      };
      let launches = 0;
      for (let length = 0; length <= 5; length += 1) {
        for (const events of everyOrder(length)) {
          const h = harness(1, {
            installedIsolation: leftover
              ? { standard: true, highest: false }
              : { standard: false, highest: false },
          });
          const [id] = h.store.addUnassigned(1) as [string];
          let level: SecurityLevel = "highest";
          h.store.agentLevels.set(id, level);
          if (leftover) {
            h.store.plans.set(id, {
              sessionId: id,
              workspaceId: null,
              agentId: null,
              agentLevel: "highest",
              installed: { standard: true, highest: false },
              outcome: "hold",
              level: "highest",
              runtime: null,
              deviation: "highest_unavailable",
              decidedBy: "installation",
            });
          }
          const where = `${leftover ? "leftover" : "fresh"}: ${events.join(", ")}`;
          for (const event of events) {
            if (event === "kata in") h.installed.highest = true;
            else if (event === "kata out") h.installed.highest = false;
            else if (event === "gvisor in") h.installed.standard = true;
            else if (event === "gvisor out") h.installed.standard = false;
            else if (event === "level") {
              level = NEXT_LEVEL[level];
              h.store.agentLevels.set(id, level);
            } else if (event === "plan") {
              const plan = () =>
                writeLaunchPlans({
                  store: h.store,
                  installed: h.installed,
                  logger: quiet,
                });
              await plan();
              const written = h.store.planLog.length;
              // No hold where the installation has a runtime to launch in.
              if (h.installed.standard || h.installed.highest) {
                expect(h.store.plans.get(id)?.outcome, where).not.toBe("hold");
              }
              // Same inputs and rule: another pass writes nothing.
              await plan();
              expect(h.store.planLog.length, where).toBe(written);
            } else {
              h.store.planningOff = true;
              const { launched } = await h.run();
              h.store.planningOff = false;
              const row = launched
                .map((ref) => h.store.executions.get(ref.executionId))
                .find((launch) => launch?.sessionId === id);
              const plan = h.store.planLog.at(-1);
              if (!row) continue;
              launches += 1;
              expect(plan, where).toMatchObject({
                sessionId: id,
                outcome: "launch",
                agentLevel: level,
                installed: h.installed,
              });
              if (STRENGTH[row.runtime ?? "default"] < ASKED[level]) {
                expect(plan?.deviation, where).not.toBeNull();
              }
              if (level === "highest") {
                expect(row.runtime, where).not.toBe("default");
                // A highest runtime is used whenever it is there, and the
                // standard one is only a fallback for its absence.
                expect(row.runtime, where).toBe(
                  h.installed.highest ? "highest" : "standard",
                );
                expect(h.installed.highest || h.installed.standard, where).toBe(
                  true,
                );
              }
            }
          }
        }
      }
      // The orders do reach a launch, or the checks above ran on nothing.
      expect(launches).toBeGreaterThan(0);
    },
    300_000,
  );
});
