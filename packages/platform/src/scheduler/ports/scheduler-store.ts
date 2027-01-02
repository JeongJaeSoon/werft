import type {
  DockerPolicy,
  ExecutionBackend as ExecutionBackendKind,
  IsolationDecidedBy,
  IsolationDeviation,
  LaunchPlanOutcome,
  SecurityLevel,
  WorkerRuntime,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import type { ImageRuntime } from "@werft-ai/runtime-core";
import type { ExecutionIncarnation } from "../../workers/ports/worker-unit-of-work.ts";
import type { AskedHandover, BackgroundWorker } from "../handover.ts";
import type { OwnerFacts, WaitingSession } from "../launch-order.ts";
import type {
  RepositoryEnvironment,
  RepositoryLaunchInput,
} from "../repository-environment.ts";
import type { PointerRuntime } from "../worker-images.ts";
import type { RunningTurn } from "../yield.ts";
import type {
  ExecutionObservation,
  ExecutionRef,
  ExecutionResources,
  InstalledIsolation,
  LaunchCredentialState,
  LaunchIntent,
} from "./execution-backend.ts";
import type { WarmLaunchStore } from "./warm-launch-store.ts";

/**
 * Why a resource that exists is torn down and built again.
 * `credential_mismatch`: it holds a bootstrap credential the registry has
 * rotated past, so it can never bind.
 * `spec_mismatch`: it runs an image or limits other than the ones its launch
 * was reserved with.
 */
export type ReplaceReason =
  | "credential_mismatch"
  | "nonce_expired"
  | "spec_mismatch"
  | "stale_isolation";

/**
 * Upper bounds, in seconds, of the pass-duration histogram. 10 is the line a
 * pass is held to; a change here changes what the stored counts mean.
 */
export const SCHEDULER_PASS_DURATION_BUCKETS = [
  0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 180,
] as const;

export const SCHEDULER_PASS_PHASES = [
  "reconcile",
  "make_room",
  "fill",
  "workspaces",
] as const;

export type SchedulerPassPhase = (typeof SCHEDULER_PASS_PHASES)[number];

/** One pass that ran under the lock, as the metrics count it. */
export type SchedulerPassRecord = {
  durationMs: number;
  /**
   * `more`: it stopped launching at its time with sessions still in line.
   * `failed`: `passFailed`, whichever else it did; the pass loop counts the
   * same passes as failures.
   */
  outcome: "completed" | "more" | "failed";
  launches: number;
  /** Executions step 1 went through. */
  reconciled: number;
  idleStops: number;
  workspacesScanned: number;
  phaseMs: Record<SchedulerPassPhase, number>;
};

export type SchedulerDemand = {
  /** Reserved launch slots: rows that have not given their slot back. */
  activeExecutionCount: number;
  /**
   * Unassigned, admission-active sessions with no open launch, the first
   * `limit` of each owner's source in line.
   */
  waiting: WaitingSession[];
  /** Every owner that waits or holds a slot. */
  owners: OwnerFacts[];
  /** Some owner's source had more sessions waiting than were read. */
  truncated: boolean;
  /**
   * Slots a seat handover gave back within `SEAT_RULES.yieldEntrustMs`:
   * `planLaunches`' `personFirst` seats. Left out, none.
   */
  handedOver?: number;
  /**
   * Those of `handedOver` no session took since. One is a waiting person's
   * even while more run than the slot limit, where no slot is free. Left out,
   * none.
   */
  handedOverLeft?: number;
  /**
   * Warm seats this pass could give: workers started ahead of any session.
   * `planLaunches`' `personFirst` seats too, beside a handover's, and none
   * is kept empty: with nobody a person waits on they go by the line. Left
   * out, none.
   */
  warm?: number;
  /**
   * Every warm launch no session was given, the ones that could not be given
   * now included. Left out, none.
   */
  warmStanding?: number;
  /**
   * The sessions in line that gave their slot up by a yield within
   * `SEAT_RULES.yieldEntrustMs` on the storage clock, counted in the whole
   * line and not only in `waiting`: `planLaunches`' `entrusted` seats. Left
   * out, those of `waiting`.
   */
  entrusted?: number;
};

/** What makes work long: a last turn that ran `turnSec`. */
export type LongWorkTimes = { turnSec: number };

/**
 * What one launch is reserved with: the runtime it runs in, kept with it for
 * every later build, or the open launch plan of its session, read inside the
 * reservation, whose runtime it takes. Never both.
 */
export type ReserveLaunchRuntime =
  | { runtime?: WorkerRuntime; launchPlan?: never }
  | {
      runtime?: never;
      /** The installation the plan must have been made for. */
      launchPlan: { installed: InstalledIsolation };
    };

export type ReserveLaunchInput = ReserveLaunchRuntime & {
  backend: ExecutionBackendKind;
  /** Already pinned by `ExecutionBackend.resolveImage`. */
  image: string;
  /**
   * The combination the scheduler was told `image` runs. The worker's claim
   * is held to it. Absent when no image runtime is configured.
   */
  imageRuntime?: ImageRuntime;
  now: Date;
  resources: ExecutionResources;
  /**
   * The retracted images as configured and as this backend pins them. When
   * the session's previous launch ran one and this launch takes another
   * image, the reservation records `worker_image_replaced`. Absent when
   * nothing is retracted.
   */
  retractedImages?: readonly string[];
  sessionId: string;
  /** Whose share and which of its sources the launch is reserved for. */
  queue: { owner: QueueOwnerKey; source: QueueSourceKey };
  /**
   * Global cap on reserved launch slots, enforced inside the reservation
   * transaction so concurrent scheduler passes cannot both take the last slot.
   */
  slotLimit: number;
  /**
   * With no slot free under `slotLimit`, the session takes one a seat handover
   * gave back and nobody took since (`SchedulerDemand.handedOverLeft`), checked
   * in the same transaction: no more run than before that handover.
   */
  takesHandedOver?: boolean;
};

/**
 * A session waiting for a worker that has no open launch plan, or whose plan
 * was made for other inputs than these.
 */
export type LaunchPlanCandidate = {
  repositoryInput?: {
    policy: DockerPolicy;
    repositories: RepositoryLaunchInput[];
  };
  sessionId: string;
  workspaceId: string | null;
  agentId: string | null;
  /** The agent row's level; null when the session has no agent. */
  agentLevel: SecurityLevel | null;
};

/**
 * What was decided for a candidate. `level` is the level asked for and
 * `runtime` what is launched (null on a hold), so a standard agent on an
 * installation without one reads `standard` and `default`.
 */
export type LaunchPlanRecord = Omit<LaunchPlanCandidate, "repositoryInput"> & {
  environment?: RepositoryEnvironment;
  /** The installation the decision was made for. */
  installed: InstalledIsolation;
  outcome: LaunchPlanOutcome;
  level: SecurityLevel;
  runtime: WorkerRuntime | null;
  deviation: IsolationDeviation | null;
  decidedBy: IsolationDecidedBy;
};

/**
 * `written`: the session has a new open plan. `unchanged`: its open plan
 * already says this. `skipped`: it is not waiting for a worker, or something
 * else holds its row; no plan was written.
 */
export type LaunchPlanWrite = "written" | "unchanged" | "skipped";

/**
 * A pinned image whose worker claimed under another combination than the
 * one its launches assumed: an install defect. The scheduler reserves no
 * launch on it under that assumption again.
 */
export type WorkerImageRefusal = {
  image: string;
  assumed: ImageRuntime;
};

export type HoldIncompatibleInput = {
  sessionId: string;
  /** The pointer revision the image was chosen against. */
  checkpointRevision: number;
  /** `runtime_retired`: only a retracted image restores the checkpoint. */
  reason: "incompatible_checkpoint" | "runtime_retired";
  detail: string;
  now: Date;
};

/**
 * What the registry durably holds, image and limits included: the launch
 * runs what it was reserved with for as long as it lives, and only a new
 * reservation — a new generation — picks up changed host settings. Both are
 * null for a launch reserved before they were stored; the scheduler then
 * falls back to its current settings, the one exception to that rule.
 */
export type StoredLaunchIntent = Omit<
  LaunchIntent,
  | "image"
  | "resources"
  | "launchSpec"
  | "issueBootstrapNonce"
  | "bootstrapCredentialState"
  | "forPerson"
  | "runtime"
> & {
  image: string | null;
  resources: ExecutionResources | null;
  /**
   * The runtime the launch was reserved to run in; null on a launch reserved
   * before it was kept, which runs in the standard one. Absent where a store
   * does not read it.
   */
  runtime?: WorkerRuntime | null;
  /**
   * Whose share the launch was reserved for; null on a launch reserved
   * before it was kept. Absent where a store does not read it.
   */
  queueOwner?: QueueOwnerKey | null;
  /**
   * Its resource was started ahead of the session, under `bootGeneration`.
   * `generation` is the session's, which the rows are written by.
   */
  warm?: boolean;
};

/**
 * A launch that still holds its slot. Rows written before the intent columns
 * existed carry a null `operationId`: they are inspected and reclaimed like
 * any other, but can never be relaunched.
 */
export type ActiveExecution = Omit<StoredLaunchIntent, "operationId"> & {
  backend: ExecutionBackendKind;
  operationId: string | null;
  /** What its stored plan says: where its resource may be (`ResourceRef`). */
  docker: boolean;
  /**
   * `terminated` is the kill outbox: a terminate command or the lease-expiry
   * reconciler asked for this generation to go, and the pass tears it down
   * before anything else. The row keeps its slot until the resource is
   * confirmed gone.
   */
  desiredState: "running" | "terminated";
  observedState: ExecutionObservation["state"];
  /**
   * When `observedState` was recorded, on the scheduler's clock; null until
   * a pass records one. For a kill left `terminating`, when its first stop
   * went out.
   */
  observedAt: Date | null;
  providerRef: string | null;
  /**
   * A worker already traded this launch's nonce for a binding. Its resource
   * is not something to re-create: the session belongs to an attempt, and
   * only confirming the execution gone can give either one back.
   */
  claimed: boolean;
  /**
   * When this launch's bootstrap credential stops being accepted, or null
   * while no container has been created for it. Past it and unclaimed, the
   * resource can never bind: the credential it holds is fixed in its
   * environment, so it has to be replaced rather than waited on.
   */
  nonceExpiresAt: Date | null;
  /**
   * `nonceExpiresAt` judged on the storage clock as the rows were listed.
   * The scheduler's own clock never decides this: a replica running ahead
   * would replace a resource whose credential is still good.
   */
  nonceExpired: boolean;
  /**
   * `launchNonceFingerprint` of the stored hash, or null while none is held.
   * What a resource's `credentialFingerprint` label is compared to.
   */
  nonceFingerprint: string | null;
  /**
   * A replacement the scheduler committed to before tearing the resource
   * down, until the one built from the intent is observed up. It survives a
   * teardown that only half happened and a control host that died between
   * the two halves: the next pass finishes it with the same intent instead
   * of reading the stopped resource as an ordinary exit.
   */
  pendingReplacement: ReplaceReason | null;
  /**
   * How many replacements this launch has ever been asked for. Never reset,
   * so a launch whose fresh resource keeps being judged replaceable runs into
   * the scheduler's limit instead of being rebuilt forever.
   */
  replacementCount: number;
  /**
   * Launch attempts that failed before any worker bound (see
   * `recordLaunchFailure`). Never reset: brief signs of life are not proof
   * of a launch, only a claim is, and a claimed launch is never re-ensured.
   */
  launchFailureCount: number;
  /**
   * Launch attempts whose outcome was recorded, success or failure. What a
   * failure record is fenced on (see `beginLaunchAttempt`).
   */
  launchAttempts: number;
  /** When the next attempt may be made, or null when nothing holds it back. */
  launchRetryAt: Date | null;
  /**
   * When a pass first found this launch's resource waiting for room the
   * provider does not have (`recordCapacityWait`), on the storage clock;
   * null while it is not waiting.
   */
  capacityWaitSince: Date | null;
  /**
   * The session's launch before this one gave its slot back after waiting
   * for room (`returnSlotAfterRoomWait`), less than
   * `ROOM_WAIT_BEFORE_SLOT_RETURN_MS` before this one took its slot.
   */
  afterRoomReturn: boolean;
  /**
   * `launchRetryAt` judged on the storage clock as the rows were listed, like
   * `nonceExpired`: true when no failure holds the next attempt back.
   */
  launchRetryDue: boolean;
};

export type LaunchFailureInput = {
  /** What the provider said, as the operator will read it. */
  error: string;
  /** `launchFailureCount` as the caller judged the launch. */
  expectedCount: number;
  /**
   * `launchAttempts` as the caller judged the launch. An attempt another
   * pass has since recorded — a success above all — makes this one stale.
   */
  expectedAttempts: number;
  /**
   * When given, the launch must still accept exactly this credential, as in
   * `requestReplacement`. An exited resource is judged by the credential it
   * was built with: the record revokes it, so the same resource seen again
   * no longer matches and is never counted twice.
   */
  expectedNonceFingerprint?: string | null;
  /**
   * This failure is the last one: the launch is given up on in the same
   * write instead of being scheduled for another attempt.
   */
  quarantine: boolean;
  /** How long from now, on the storage clock, before the next attempt. */
  retryDelayMs: number;
};

/**
 * `stale`: the launch moved on since it was judged — a worker bound, it gave
 * its slot back, it was asked to go, or another failure was recorded — and
 * nothing was written.
 */
export type LaunchFailureOutcome = "backing_off" | "quarantined" | "stale";

/** A launch's wait for room, as `recordCapacityWait` left it. */
export type CapacityWait = {
  /** When the wait began, on the storage clock. */
  since: Date;
  /** How long it has gone on, on the storage clock. */
  waitedMs: number;
  /** This call began it. */
  began: boolean;
  /** The provider's message the wait held before this call; null when it began. */
  previousMessage: string | null;
};

/** A claimed worker that could give its room up, as `idleWorkers` lists it. */
export type ClaimedWorker = ExecutionRef & {
  sessionId: string;
  image: string | null;
};

/** Claimed workers of one backend that bear on making room. */
export type IdleWorkers = {
  /**
   * Idle, longest first: no turn open or queued on the session, past its
   * startup, no checkpoint failure pending, and no drain asked yet.
   * `requestIdleStop` also requires a checkpoint covering every turn run.
   */
  idle: Array<ClaimedWorker & { idleSince: Date }>;
  /**
   * Asked to drain, or asked to hand their seat over (told, or until then
   * asked, within `SEAT_RULES.handoverUntoldMs`), still holding their slot,
   * and with no turn open: room on its way. One a replacement drains while
   * its turn runs is in neither.
   */
  stopping: ClaimedWorker[];
};

/**
 * What `requestIdleStop` found. `requested`: the request is written.
 * `not_idle`: a turn open or queued, still starting up, or a checkpoint
 * failure pending. `uncovered`: idle, but its checkpoint does not cover
 * every turn it ran. `moved_on`: asked to drain already, its slot given
 * back, no longer meant to run, or bound to no session.
 */
export type IdleStopOutcome =
  | "requested"
  | "not_idle"
  | "uncovered"
  | "moved_on";

/** Claimed workers of one backend that bear on a seat handover. */
export type BackgroundWaits = {
  /**
   * Workers nothing asked to go or to hand over, whose active session, past
   * its startup, owes a checkpoint only for the background work their own
   * attempt left running. Whether each may be asked is `seatHandoversWanted`'s
   * to say, from the facts read here.
   */
  workers: Array<ExecutionRef & BackgroundWorker>;
  /**
   * Handovers asked and not taken back: of workers not on their way out,
   * and of those on it that were told within `SEAT_RULES.handoverUntoldMs`,
   * whose slot comes back a waiting person's.
   */
  asked: Array<ExecutionRef & AskedHandover>;
  /**
   * Slots on their way back as `IdleWorkers.stopping` counts them, less the
   * handovers in `asked`: the ones the line shares out in its own order. A
   * worker that goes later than that after it was told is one of them.
   */
  stopping: number;
};

/**
 * What `requestSeatHandover` found. `requested`: the ask is written.
 * `not_waiting`: a turn open or queued since, its background work done and
 * captured, idle for less than the idle time, or told before in this idle
 * stretch. `moved_on`: asked already, asked to drain, its slot given back,
 * no longer meant to run, or bound to no session.
 */
export type SeatHandoverOutcome = "requested" | "not_waiting" | "moved_on";

/**
 * A turn that runs in a held slot of a worker nothing asked to go, with
 * the launch and the turn row a yield is asked of.
 */
export type SlotTurn = ExecutionRef & RunningTurn & { turnRowId: number };

/**
 * What `requestTurnYield` found. `requested`: the ask is written.
 * `moved_on`: the launch, its worker or the turn is no longer what was
 * listed. `awaiting_input`: the turn waits on a person. `uncovered`: a turn
 * before it has no checkpoint.
 */
export type TurnYieldOutcome =
  | "requested"
  | "moved_on"
  | "awaiting_input"
  | "uncovered";

/** A worker whose turn waits on a person, as `personWaits` lists it. */
export type PersonWait = ExecutionRef & { sessionId: string; askedAt: Date };

/** The turns of one backend that hold a slot while they wait on a person. */
export type PersonWaits = {
  /**
   * Slots on their way back: a park already open, and a turn whose park
   * time comes within the minute a declined park is put off.
   */
  parking: number;
  /** Turns whose park time is further off, the longest waiting first. */
  later: PersonWait[];
};

/** The scheduling pass lock, while this pass holds it. */
export type PassLock = {
  /**
   * Aborted once the connection that holds the lock is gone. PostgreSQL has
   * then already released it, so another pass may be reconciling the same
   * rows from its own snapshot; the pass stops before its next provider or
   * binding change. A connection that dies silently is only noticed when
   * its socket says so, and the moment between a check and the change it
   * guards always remains: the durable fences — `requestReplacement`'s
   * count and credential, `confirmExecutionGone`'s incarnation — are what
   * keep a pass from undoing another's work, not this.
   */
  readonly signal: AbortSignal;
  /** Gives the lock back; on a lost lock, only the connection. */
  release(): Promise<void>;
};

/** How long a resumable session keeps its workspace, by admission state. */
export type WorkspaceTtls = {
  /** Absent: a stopped session's workspace is never reclaimed. */
  stoppedTtlMs?: number;
  /** Absent: a paused session's workspace is never reclaimed. */
  pausedTtlMs?: number;
  /**
   * For an active session no worker serves, from when its last one left.
   * Absent: its workspace is never reclaimed.
   */
  detachedTtlMs?: number;
  /**
   * How many such sessions one `filterRetainedSessions` lets through, picked
   * at random; the others are retained until a later call. Absent: all.
   */
  detachedBatch?: number;
};

export type WorkspaceReclaimClaim =
  | { kind: "retained" }
  | { kind: "unclaimed" }
  | { kind: "claimed"; claimId: string };

export type PendingWorkspaceReclaim = {
  claimId: string;
  sessionId: string;
  workspaceId: string;
};

/**
 * How long one attempt at a workspace may go on asking the provider, from
 * before it asks the store for leave.
 */
export const WORKSPACE_RECLAIM_ATTEMPT_MS = 2 * 60_000;

/**
 * How long an attempt that never said it ended keeps the next one off. Longer
 * than the deadline above and one provider request together, so nothing the
 * first sent is still on its way when the next is let in.
 */
export const WORKSPACE_RECLAIM_HOLD_MS = 5 * 60_000;

/** Where the drain of a claimed launch stands (`requestDrain`). */
export type DrainState = {
  /**
   * Nothing was asked and nothing written (`replacementWaits`): the worker
   * is left to capture and go by itself, and is handed turns as before.
   */
  awaitsCheckpoint: boolean;
  /**
   * The worker is not at a boundary yet: a turn on the session it serves is
   * still open, or it has not asked for its first input (still starting up).
   */
  busy: boolean;
  /**
   * The first request is at least the deadline old, on the storage clock.
   * Never, for a drain with no deadline.
   */
  overdue: boolean;
  /** How long ago the first request was, on the storage clock. */
  requestedForMs: number;
};

/**
 * Durable side of the scheduler. Every method is its own transaction so the
 * provider call always happens after the intent is committed.
 */
export interface SchedulerStore extends WarmLaunchStore {
  /**
   * Serializes whole scheduling passes. Returns the held lock, or null when
   * another pass holds it, so overlapping runs never reconcile the same rows
   * from different snapshots.
   */
  acquirePassLock(): Promise<PassLock | null>;
  /**
   * The facts `planLaunches` orders the line by; the order is not the
   * store's. `excluding` pages past sessions this pass already went through.
   */
  inspectDemand(input: {
    limit: number;
    excluding?: readonly string[];
    /** Left out, `SEAT_RULES`'s. */
    longWork?: LongWorkTimes;
    /**
     * With any, or with any `SchedulerDemand.handedOver` or `warm`, the sessions
     * `planLaunches` gives a person's seat are read past `limit` too: of
     * each owner's source as many as `limit`, never fewer than this, those
     * a person waits on counted apart from those only long in line.
     */
    personFirst?: number;
  }): Promise<SchedulerDemand>;
  /**
   * This minute's queue sample on the store's clock: the sessions in line,
   * the slots held, and `slotLimit`. A minute already sampled keeps its
   * first; samples past their keep are deleted a few at a time.
   */
  recordQueueSample(slotLimit: number): Promise<void>;
  /** Adds one finished pass to the running totals the metrics role reads. */
  recordPass(pass: SchedulerPassRecord): Promise<void>;
  /**
   * Commits the launch intent for a session that is still eligible and a slot
   * is free, or returns null when either no longer holds (raced by a claim,
   * another launch, or another scheduler pass).
   */
  reserveLaunch(input: ReserveLaunchInput): Promise<StoredLaunchIntent | null>;
  /**
   * The session's pointer runtime, the revision it was read at (0: none),
   * and the runtime kind its spec pins (null: none, or not a string).
   */
  pointerRuntimeOf(sessionId: string): Promise<{
    pointer: PointerRuntime;
    checkpointRevision: number;
    runtimeKind: string | null;
  }>;
  /**
   * Whether a reservation now refuses the session for the takeover it awaits
   * and for nothing before it. No worker claims it until a takeover or its
   * release clears the mark, and no reservation is made for it meanwhile.
   */
  awaitsTakeover(sessionId: string): Promise<boolean>;
  workerImageRefusals(): Promise<WorkerImageRefusal[]>;
  /**
   * Up to `limit` sessions in line whose plan is missing or was made for
   * other inputs than `installed` and the agent's level now, longest in line
   * first. A plan that holds is also listed when `installed` has a standard
   * runtime: a hold an earlier rule wrote, which the current rule would not.
   */
  sessionsToPlan(input: {
    installed: InstalledIsolation;
    limit: number;
  }): Promise<LaunchPlanCandidate[]>;
  /**
   * Replaces the session's open launch plan with this one, unless it says the
   * same already, and never for a session that is not waiting for a worker.
   * The old plan is kept, marked as replaced.
   */
  recordLaunchPlan(plan: LaunchPlanRecord): Promise<LaunchPlanWrite>;
  /**
   * Stops a session no launchable image can resume before anything is
   * launched for it: `recovery_required` with the input's reason, as a
   * restore that refused its checkpoint would. `stale` when the session is
   * no longer launchable or its pointer moved past `checkpointRevision`.
   */
  holdIncompatibleBeforeLaunch(
    input: HoldIncompatibleInput,
  ): Promise<"held" | "stale">;
  /**
   * Mints this launch's bootstrap nonce, stores only its hash, and returns
   * the plaintext. Refuses a launch that already bound a worker or gave its
   * slot back, so a credential is never issued for a binding that exists;
   * one asked to go; and one whose last failure still holds the next attempt
   * back, so a pass that lost its lock cannot reopen a launch another pass
   * has just failed or given up on. Given `attempt`, it also refuses once a
   * later attempt has been opened (see `beginLaunchAttempt`): a stale pass
   * must not rotate out the credential a newer attempt's resource holds.
   */
  issueBootstrapNonce(ref: ExecutionRef, attempt?: number): Promise<string>;
  /**
   * Shuts this launch's bootstrap door for good and says whether it was still
   * open: true only when the launch was unclaimed, still held its slot, and
   * its nonce had expired. Deciding and closing in one write is what makes it
   * safe to tear the resource down — a claim that commits either side of it
   * loses or wins outright, never both.
   */
  revokeBootstrapNonce(ref: ExecutionRef): Promise<boolean>;
  /**
   * Records, before anything is torn down, that this launch is to be rebuilt
   * from its stored intent, counts the request, and shuts the launch's
   * bootstrap door in the same write — the resource about to go must not
   * bind a worker between here and the teardown, and the one built next
   * gets a credential of its own. Returns the new count, or null when the
   * launch has bound a worker, given its slot back, been asked to go, or been
   * asked since the rows were read (`expectedCount` no longer matches): there
   * is then nothing to rebuild from this snapshot, and the caller must not
   * tear down. The count check is what stops a pass that lost its lock — a
   * dropped lock connection — from tearing down what a later pass built.
   *
   * `expectedNonceFingerprint`, when given, fences the write on the
   * credential too: the launch must still accept exactly that fingerprint
   * (`launchNonceFingerprint` of its stored hash; null for no credential).
   * `ensureExecution` on another pass rebuilds a resource with a fresh
   * credential without touching the count, so the count alone would let a
   * stale judgement — of any reason — shut the door on that fresh
   * credential. The scheduler always passes it; leaving it out
   * fences on the count alone.
   */
  requestReplacement(
    ref: ExecutionRef,
    reason: ReplaceReason,
    expectedCount: number,
    expectedNonceFingerprint?: string | null,
  ): Promise<number | null>;
  /**
   * Asks the worker a claimed launch bound to drain, before its resource is
   * replaced for a contract it no longer meets: from the first
   * call on, the worker is handed no new turn, so the one it runs is its
   * last. Idempotent — the first request's time is kept and the deadline
   * counts from it, whichever deadline a later call passes; null waits for
   * the turn however long it runs. Answered under the lock a worker's
   * next-input takes, so `busy: false` means no turn can start on it any
   * more. Null when the launch holds no binding, has given its slot back,
   * or was asked to go. With `uncoveredWaitMs`, a worker `replacementWaits`
   * leaves alone is not asked (`awaitsCheckpoint`), judged under the same
   * lock; left out or null, every worker is asked.
   */
  requestDrain(
    ref: ExecutionRef,
    deadlineMs: number | null,
    uncoveredWaitMs?: number | null,
  ): Promise<DrainState | null>;
  /**
   * The replacement landed: the resource built from the intent is up. Clears
   * the pending reason and keeps the count — only while the count is still
   * `expectedCount`, the one the caller's replacement was recorded at, so a
   * replacement another pass asked for since is not cleared by this one's
   * settling. An operator who wants an
   * exhausted launch retried resets the count alone: clearing the reason as
   * well would turn its stopped resource back into an ordinary exit.
   */
  settleReplacement(ref: ExecutionRef, expectedCount: number): Promise<void>;
  /**
   * Counts one failed launch attempt, fenced on `expectedCount` (and on the
   * credential when given), and revokes the launch's bootstrap credential in
   * the same write: whatever that attempt left behind can then never bind,
   * and the next create mints its own. A pending replacement stays recorded,
   * so a launch waiting out its backoff is never read as an exit.
   *
   * With `quarantine`, the launch is given up on in the same transaction: its
   * kill intent is written (the pass carries it out, and confirming the
   * resource gone is what gives the slot back), the input queued for its
   * session so far fails with `LAUNCH_FAILED`, and the session is left
   * `failed` without an admission signal. Input appended afterwards signals
   * it again and gets a fresh launch.
   */
  recordLaunchFailure(
    ref: ExecutionRef,
    input: LaunchFailureInput,
  ): Promise<LaunchFailureOutcome>;
  /**
   * Opens a launch attempt before the provider is asked, and returns the
   * `launchAttempts` its failure must be recorded against; null when the
   * launch moved on since `expectedAttempts` was read, or was asked to go. A pass that lost its
   * lock while its ensure was out at the provider then reports a failure
   * for an attempt a later pass has already superseded, and is refused
   * instead of revoking the credential the later attempt's resource holds —
   * whether that attempt has finished yet or not.
   */
  beginLaunchAttempt(
    ref: ExecutionRef,
    expectedAttempts: number,
  ): Promise<number | null>;
  /**
   * Which credential this launch accepts right now, read without changing
   * anything: the fingerprint of the stored hash while the launch is open,
   * `claimed` once a worker has bound, and no fingerprint while it holds no
   * credential. Rejects a launch that is unknown or gave its slot back, the
   * same way `issueBootstrapNonce` does: its resource is an orphan, not
   * something to replace.
   */
  bootstrapCredentialState(ref: ExecutionRef): Promise<LaunchCredentialState>;
  /**
   * Records that the launch's resource waits for room the provider does not
   * have: begins the wait the first time and keeps when it began, stores the
   * provider's latest message, and holds the bootstrap credential open while
   * the wait goes on — a resource that finds room late must still be able to
   * bind, and replacing it would only wait for the same room again. Null when
   * the launch is claimed, gave its slot back, was asked to go, or holds no
   * credential.
   */
  recordCapacityWait(
    ref: ExecutionRef,
    message: string,
  ): Promise<CapacityWait | null>;
  /**
   * Records that the provider had no room to build the launch at all
   * (`ExecutionRoomError`), on the same wait `recordCapacityWait` keeps, so
   * the session shows it alike. Nothing was built, so there is no
   * credential to hold open and none is extended. Null when the launch is
   * claimed, gave its slot back, or is no longer the running generation.
   */
  recordRoomWait(
    ref: ExecutionRef,
    message: string,
  ): Promise<CapacityWait | null>;
  /**
   * The resource found room, or is no longer waiting for it: ends the wait.
   * Returns how long it lasted, or null when the launch was not waiting.
   */
  clearCapacityWait(ref: ExecutionRef): Promise<number | null>;
  /**
   * Gives the slot of a launch that waited at least `waitedAtLeastMs` for
   * room back: writes its kill intent and shuts its bootstrap door, so the
   * resource is taken down and `confirmExecutionGone` returns the slot and
   * queues the session again. Nothing else changes: its input stays queued,
   * its receipts open, a resume resuming, and no launch failure is counted.
   * False when the launch is claimed, gave its slot back, was asked to go,
   * or has not waited that long.
   */
  returnSlotAfterRoomWait(
    ref: ExecutionRef,
    waitedAtLeastMs: number,
  ): Promise<boolean>;
  /** See `IdleWorkers`; claimed launches that hold a slot on `backend`. */
  idleWorkers(backend: ExecutionBackendKind): Promise<IdleWorkers>;
  /**
   * Asks an idle worker to go so its room goes to a launch that has none:
   * the `requestDrain` record, written only while the worker is idle as
   * `IdleWorkers.idle` means it and its checkpoint covers every turn it
   * ran, judged under the lock a worker's next-input takes. From then it is handed no turn, and its next poll
   * tells it to stop, the way an idle timeout ends it.
   */
  requestIdleStop(ref: ExecutionRef): Promise<IdleStopOutcome>;
  /** See `BackgroundWaits`; claimed launches that hold a slot on `backend`. */
  backgroundWaits(backend: ExecutionBackendKind): Promise<BackgroundWaits>;
  /**
   * Some session in line has a queued turn a person waits on, or a routine's
   * that is no look-around, eligible to launch or not: a pass that finds none
   * reads the line no further for a seat handover.
   */
  seatAskerInLine(): Promise<boolean>;
  /**
   * Asks an idle worker to stop the background work its session left
   * running, capture, and go: its slot is a waiting person's. Not a drain:
   * a worker whose capture fails stays, and its session goes on there.
   * Written only while the worker still waits as `seatHandoversWanted` asks
   * of it, idle for `idleSec`, judged under the lock a worker's next-input
   * takes. Its next poll tells it, unless a turn came first.
   */
  requestSeatHandover(
    ref: ExecutionRef,
    idleSec: number,
  ): Promise<SeatHandoverOutcome>;
  /**
   * Takes back an ask no poll has told its worker of. False when it was
   * told meanwhile, or there was none left to take back.
   */
  withdrawSeatHandover(ref: ExecutionRef): Promise<boolean>;
  /**
   * The running turns of `backend` a yield bears on: those that ran
   * `afterSec` by the database's clock, and those asked already whatever
   * they ran. One whose worker declined is in neither.
   */
  runningTurns(input: {
    backend: ExecutionBackendKind;
    afterSec: number;
  }): Promise<SlotTurn[]>;
  /**
   * Asks the turn to stop before its next tool and go on in a turn of its
   * own, judged again under the launch and session locks. Its worker reads
   * the ask on a poll; nothing is cut here.
   */
  requestTurnYield(turn: SlotTurn): Promise<TurnYieldOutcome>;
  /**
   * Takes back an ask the turn has neither stopped for nor declined. False
   * when there was none left to take back.
   */
  withdrawTurnYield(turn: SlotTurn): Promise<boolean>;
  /**
   * See `PersonWaits`; the claimed launches of `backend` that hold a slot
   * for a turn whose open request has a park time.
   */
  personWaits(backend: ExecutionBackendKind): Promise<PersonWaits>;
  /**
   * Brings the park time of the turn's open requests to now, so the pass
   * that parks due requests parks it. Only a time `PersonWaits.later`
   * means moves: one a worker put off after declining a park (`not_now`)
   * is left to come. False when none moved.
   */
  hastenPark(wait: PersonWait): Promise<boolean>;
  /** Open launches for `backend` only; other backends' rows are theirs. */
  listActiveExecutions(
    backend: ExecutionBackendKind,
  ): Promise<ActiveExecution[]>;
  /**
   * The subset of `refs` that have a matching *open* launch. A launch that
   * already gave its slot back no longer owns its resource, so the resource
   * is reclaimed as an orphan if it still exists.
   */
  filterKnown(
    refs: ExecutionRef[],
    backend: ExecutionBackendKind,
  ): Promise<ExecutionRef[]>;
  recordObservation(
    ref: ExecutionRef,
    observation: ExecutionObservation,
  ): Promise<void>;
  /**
   * `recordObservation` for every launch a listing showed still running, in
   * one write: `observedAt` moves on each row last recorded `running`, and a
   * row that has left that state since is left as it is. A row another
   * transaction holds is not waited on; the next pass records it.
   */
  recordStillRunning(refs: ExecutionRef[], observedAt: Date): Promise<void>;
  /**
   * The open launches of `backend` asked to go (`desiredState` terminated),
   * as the rows stand now: `desiredStateOf` for all of them in one read.
   */
  listKillRequests(backend: ExecutionBackendKind): Promise<ExecutionRef[]>;
  /**
   * Keeps a worker's own word that it gave its lease up
   * (`WORKER_LEASE_LOST_END_REASON`) on the launch's attempts, before the
   * exited resource that said so is removed: the exit's settle reads it from
   * there, whichever pass gets to it and however often it has to be asked.
   */
  recordLeaseGivenUp(ref: ExecutionRef): Promise<void>;
  /**
   * The provider resource is gone for good: the one place a launch slot and
   * its session are handed back. Idempotent, however many passes see it.
   * Refused, changing nothing, while an unclaimed launch has a replacement
   * pending: its resource being gone is the rebuild in progress, not an
   * exit.
   *
   * `incarnation` is the resource the caller saw go. `superseded` means the
   * launch has moved on to another since, and nothing was changed; null
   * speaks for the launch whatever it runs now, which only a kill intent
   * may. `deferred` is the pending replacement above; a launch asked to go
   * is never deferred, since it is killed rather than rebuilt.
   *
   * `endReason` is what the attempts it ends record, when the exit said more
   * than that the execution is gone.
   *
   * `lease_pending`: the worker said it lost its lease while a turn was
   * open, and that lease has not run out. The word is kept and nothing else
   * changed; a call after the lease runs out settles the exit, failing the
   * turn and keeping the session.
   */
  confirmExecutionGone(
    executionId: string,
    now: Date,
    incarnation: ExecutionIncarnation | null,
    endReason?: string,
  ): Promise<"confirmed" | "deferred" | "superseded" | "lease_pending">;
  /**
   * The row's kill intent as it stands now, not as the pass's snapshot had
   * it. A terminate can commit while the pass is out at the provider, and
   * the pass must not re-create a resource that was just asked to go.
   */
  desiredStateOf(
    ref: ExecutionRef,
  ): Promise<ActiveExecution["desiredState"] | null>;
  /**
   * Terminate receipts still `accepted` after `deadlineMs` become `unknown`:
   * the caller is told the kill was not observed in time. The execution row
   * keeps its kill intent, so reconciliation goes on and a later
   * confirmation still settles the receipt. A call flips at most one batch
   * and leaves the rest to the next pass. Returns the receipts flipped.
   */
  markOverdueTerminations(input: {
    now: Date;
    deadlineMs: number;
  }): Promise<number>;

  /**
   * The subset of `sessionIds` whose workspace must be kept: a session row
   * that has not reached a terminal admission state — a paused or
   * recovery-required session is resumed into the same workspace — or one
   * whose launch still holds its slot. An id with no row at all is not
   * retained: nothing can come back to it.
   *
   * Ids the store cannot judge come back retained, so a workspace labelled
   * with something that is not a session id is left alone rather than reaped.
   *
   * A `stopped` session is retained until it has been stopped for
   * `stoppedTtlMs`; past that it is a candidate, and only a
   * `claimWorkspaceReclaim` decides whether its workspace goes. A `paused`
   * session with a checkpoint is the same past `pausedTtlMs` from its
   * `paused_at`. Without `stoppedTtlMs` every stopped session is retained,
   * and without `pausedTtlMs` every paused one. An active session with a
   * checkpoint and no worker is the same past `detachedTtlMs`, at most
   * `detachedBatch` of them a call. However many ids: they travel as one
   * parameter.
   */
  filterRetainedSessions(
    sessionIds: string[],
    options: WorkspaceTtls,
  ): Promise<string[]>;

  /**
   * Decides, under the session's lock, whether this workspace may be removed.
   * `unclaimed`: nothing can come back to the session (closed, or no row), so
   * the removal needs no claim. `claimed`: a stopped session past its TTL, or
   * a paused one past its TTL with a checkpoint its resume would restore, or
   * an active one no worker served for `detachedTtlMs` whose checkpoint
   * covers its last turn and was not refused by a restore;
   * resume, an answer that would resume it and a parked turn's interrupt
   * refuse until `finishWorkspaceReclaim` settles the claim. Anything else —
   * resumed since, stopped or paused too recently, no restorable checkpoint,
   * a launch holding its slot, a claim already pending — is `retained`.
   */
  claimWorkspaceReclaim(
    input: {
      sessionId: string;
      workspaceId: string;
    } & WorkspaceTtls,
  ): Promise<WorkspaceReclaimClaim>;

  /**
   * Leave for another attempt at a pending claim, decided under the locks the
   * first one's was. `claimed` carries a new id, so what the attempt before
   * still has to say about it changes nothing. `retained`: settled or taken
   * since it was listed, closed with the workspace kept, a launch holding its
   * slot, or an attempt that has not ended. No TTL is judged again: the
   * removal began when one had passed, and part of the tree may be gone.
   */
  retryWorkspaceReclaim(input: {
    claimId: string;
    sessionId: string;
  }): Promise<Exclude<WorkspaceReclaimClaim, { kind: "unclaimed" }>>;

  /**
   * Ends an attempt by its claim id: `removed` records the workspace gone,
   * `released` gives the session its workspace back, `unsettled` keeps the
   * claim for the next attempt. A claim id that no longer matches changes
   * nothing.
   */
  finishWorkspaceReclaim(input: {
    claimId: string;
    sessionId: string;
    outcome: "removed" | "released" | "unsettled";
  }): Promise<void>;

  /**
   * Claims a removal never settled — the pass died, or the daemon did not
   * answer. Asked apart from the workspace listing, because a removal that
   * went through leaves nothing to list.
   */
  listPendingWorkspaceReclaims(): Promise<PendingWorkspaceReclaim[]>;
}
