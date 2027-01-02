import type {
  CheckpointRef,
  NextInputResponse,
  ReleaseRequest,
  WorkerScope,
} from "@werft-ai/contracts";
import {
  BACKGROUND_TASKS_STOPPED_SUBTYPE,
  SEAT_HANDOVER_REASON,
  SESSION_PAUSE_REASON,
  STOPPED_SUBAGENT,
  TURN_INTERRUPT_REASON,
  WORKER_CHANGE_REASON,
} from "@werft-ai/contracts";
import {
  type AgentRun,
  type CheckpointCaptureKind,
  type CheckpointPreparation,
  isOwnershipLost,
  isRetryable,
  type WorkerCheckpointState,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { CaptureRefusal, WorkerCheckpointPort } from "./checkpoint.ts";
import type { WorkerLogger } from "./console-logger.ts";
import type { EventPublisher } from "./event-publisher.ts";
import { messageOf as describe } from "./message-of.ts";
import {
  restartStartServers,
  startServerProcesses,
  startServersAlone,
  stopStartServers,
} from "./start-servers.ts";
import { settledWithin } from "./waits.ts";
import {
  type Captured,
  CHECKPOINT_PROCESS_GRACE_MS,
  CHECKPOINT_PROCESS_POLL_MS,
  OUTSIDE_TURN_CHECKPOINT,
  type OutsideTurnCheckpoint,
  type OwedCheckpoint,
  owedModeOf,
  type Settlement,
  type Stop,
  type Turn,
  type WorkerHostOptions,
} from "./worker-host-types.ts";

/**
 * What the outside-turn capture reads of the host, the revision it moves on,
 * and the host's waits it runs under.
 */
export type OwedCaptureDeps = {
  readonly abandonedNow: boolean;
  readonly abandonment: AbortController;
  readonly abandonsAt: number | undefined;
  checkpointRevision: number | null;
  readonly checkpoints: WorkerCheckpointPort;
  readonly logger: WorkerLogger;
  readonly mirrorError: string | undefined;
  readonly options: WorkerHostOptions;
  readonly ownerLost: boolean;
  /** The pauses the platform asked for, to park a turn. */
  readonly parksTaken: ReadonlySet<string>;
  readonly pauseControl: string | undefined;
  readonly publisher: EventPublisher | undefined;
  readonly scope: WorkerScope;
  readonly stopped: Promise<void>;
  readonly stopping: Stop | undefined;
  readonly turn: Turn | undefined;
  lose(reason: string, error?: unknown): void;
  sleep(ms: number): Promise<void>;
  stageBudget(stage: string, ms: number): { disarm(): void };
  untilAbandoned<T>(work: Promise<T>): Promise<T | undefined>;
  untilAbandonedBy<T>(
    work: Promise<T>,
    deadline: number,
  ): Promise<T | undefined>;
  withRetry<T>(call: () => Promise<T>, giveUp?: () => boolean): Promise<T>;
};

/** Why the gateway asked an idle worker to stop its background work and go. */
export type StopAskedFor =
  | typeof SEAT_HANDOVER_REASON
  | typeof TURN_INTERRUPT_REASON
  | typeof WORKER_CHANGE_REASON;

type StopReason = StopAskedFor | typeof SESSION_PAUSE_REASON;

/** Why an idle worker goes: what the gateway asked it for, or idleness. */
function idleStopReason(asked: StopAskedFor | null, idleMs: number): string {
  if (asked === WORKER_CHANGE_REASON) {
    return "Background work stopped so a new worker takes the next turn";
  }
  if (asked === TURN_INTERRUPT_REASON) {
    return "Background work stopped by a person";
  }
  return asked === SEAT_HANDOVER_REASON
    ? "Background work stopped to give the slot to a waiting turn"
    : `No input for ${Math.round(idleMs / 1000)}s`;
}

/**
 * The checkpoint the last finalized turn is owed, taken outside a turn: once
 * the run is quiet, while input is held for a failed publish, before an idle
 * exit and before a requested drain exits.
 */
export class OwedCapture {
  owed: OwedCheckpoint | undefined;
  lastFinalizedTurnId: string | undefined;
  /** The engine answered on its own since the last capture took its lease. */
  outputUncaptured = false;
  idleGraceLogged = false;
  /**
   * Set while a requested drain takes the checkpoint the last turn is owed:
   * that drain does not cut the outside-turn capture short, its budget does.
   */
  private drainCapturing = false;
  /** The background_tasks_stopped notice went out for this attempt. */
  private backgroundStopAnnounced = false;
  /** The pause one went out for, as a worker may run on after any number. */
  private pauseStopAnnounced: string | undefined;
  /** One went out with an interrupted turn, and may not be stored yet. */
  private interruptNoticeSent = false;
  /**
   * Commands a stop named before a drain cut it short, in the order they were
   * named; the one notice the drain's pass sends carries them too.
   */
  private cutShortCommands: string[] = [];
  /** The `start` lines of the session's repositories, as last told. */
  startLines: readonly string[] = [];
  /** Start servers stopped here that no turn has been told of yet. */
  private stoppedStarts: string[] = [];
  /** The last capture was given up for an answer the engine began during it. */
  private captureCutInto = false;
  /**
   * Why nothing this run holds can be checkpointed again: its mirror answered
   * the engine for a batch and then lost it to a storage outage. Unlike a
   * mirror error it is not recorded against the session, which goes on from
   * its last checkpoint once this attempt is gone.
   */
  storageLost: string | undefined;
  private tellStorageLost: () => void = () => {};
  private readonly storageGone = new Promise<null>((resolve) => {
    this.tellStorageLost = () => resolve(null);
  });

  constructor(private readonly deps: OwedCaptureDeps) {}

  /** Why this answer to a poll asks the background work to stop, if it does. */
  stopAskedBy(
    next: Pick<
      NextInputResponse,
      "stop_background" | "stop_background_for" | "stopped_by_person"
    >,
  ): StopAskedFor | null {
    if (next.stop_background !== true) return null;
    if (next.stopped_by_person === true) return TURN_INTERRUPT_REASON;
    return next.stop_background_for ?? SEAT_HANDOVER_REASON;
  }

  /** Told once: the mirror tells of its first lost batch only. */
  loseStorage(reason: string): void {
    this.storageLost = reason;
    this.tellStorageLost();
  }

  /** The capture a turn ends with, by how it ended. */
  captureTurn(
    run: AgentRun,
    ended: {
      cut: boolean;
      interrupted: boolean;
      parked: WorkerCheckpointState | null;
    },
  ): Promise<Captured> {
    if (ended.cut) return this.captureCut(run);
    if (ended.parked !== null) {
      return this.captureStopping(run, this.pauseReason, ended.parked);
    }
    return ended.interrupted
      ? this.captureStopping(run, TURN_INTERRUPT_REASON)
      : this.capture(run);
  }

  /** Why work is stopped for the pause there is, or for a park without one. */
  private get pauseReason():
    | typeof SESSION_PAUSE_REASON
    | typeof WORKER_CHANGE_REASON {
    const { parksTaken, pauseControl } = this.deps;
    return pauseControl === undefined || parksTaken.has(pauseControl)
      ? WORKER_CHANGE_REASON
      : SESSION_PAUSE_REASON;
  }

  /**
   * Lets out what the engine said while the turn was closed. A notice of work
   * stopped with the turn is stored before the next input is asked for: the
   * gateway tells that input of it.
   */
  async releaseEvents(): Promise<void> {
    const { publisher } = this.deps;
    publisher?.release();
    if (!this.interruptNoticeSent) return;
    this.interruptNoticeSent = false;
    // A publisher that failed has already failed the worker.
    await this.deps
      .untilAbandoned(publisher?.idle() ?? Promise.resolve())
      .catch(() => {});
  }

  /**
   * The capture of a turn cut for a drain, tried twice: this worker leaves,
   * and the gateway carries no unsaved turn on.
   */
  private async captureCut(run: AgentRun): Promise<Captured> {
    const first = await this.capture(run).catch(() => undefined);
    return first?.ref ? first : this.capture(run);
  }

  /**
   * The capture of a turn someone interrupted, or cut as it waits for an
   * answer and its worker goes. What it left running goes with it: nobody is left to wait for that
   * work, and while it runs there is no checkpoint for the session to go on
   * from.
   */
  private async captureStopping(
    run: AgentRun,
    reason: StopReason,
    workerState?: WorkerCheckpointState,
  ): Promise<Captured> {
    const first = await this.capture(run, workerState);
    if (first.refusal?.reason !== "background_writer") return first;
    const below = await this.descendantsNow();
    if (below === undefined) return first;
    // The drain this turn is cut for waits for its save.
    const outer = this.drainCapturing;
    this.drainCapturing = outer || reason !== TURN_INTERRUPT_REASON;
    try {
      await this.stopBackground(run, below, reason);
    } finally {
      this.drainCapturing = outer;
    }
    return this.capture(run, workerState);
  }

  /**
   * Takes the checkpoint lease with the verdict, so nothing
   * writes between the quiescence check and the pointer CAS. A capture that
   * fails or produces nothing to commit gives the lease back at once.
   */
  async capture(
    run: AgentRun,
    workerState?: WorkerCheckpointState,
    kind?: CheckpointCaptureKind,
  ): Promise<Captured> {
    // A run that takes no checkpoints finalizes without one, not as a
    // capture that failed.
    const { effective } = await run.ready();
    if (!effective.checkpoint || this.storageLost !== undefined) {
      return { lease: null, ref: null };
    }
    const { lease, preparation: runPreparation } =
      await run.leaseCheckpoint("turn_end");
    // Whatever the engine said on its own before the lease is in this capture.
    if (lease !== null) this.outputUncaptured = false;
    const told: { refusal?: CaptureRefusal } = {};
    let ref: CheckpointRef | null;
    try {
      const deadline = performance.now() + CHECKPOINT_PROCESS_GRACE_MS;
      let descendants =
        runPreparation.status === "ready"
          ? ((await this.deps.options.engines?.descendants?.()) ?? [])
          : [];
      // Startup helpers may briefly outlive the terminal frame. Keep the lease
      // while waiting, and refuse any process still present at the deadline.
      while (descendants.length > 0) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) break;
        await this.deps.sleep(Math.min(CHECKPOINT_PROCESS_POLL_MS, remaining));
        descendants = (await this.deps.options.engines?.descendants?.()) ?? [];
      }
      const preparation: CheckpointPreparation =
        descendants.length === 0
          ? runPreparation
          : {
              status: "rejected",
              reason: "background_writer",
              detail: `Engine process tree still has background processes: ${descendants.join(", ")}`,
            };
      if (preparation.status === "rejected") {
        this.deps.logger.warn("worker.checkpoint.rejected", {
          reason: preparation.reason,
          detail: preparation.detail,
        });
      }
      const capturing = this.deps.checkpoints.capture(preparation, {
        scope: { ...this.deps.scope },
        recheck: () => run.prepareCheckpoint("turn_end"),
        ...(workerState === undefined ? {} : { workerState }),
        ...(kind === undefined ? {} : { captureKind: kind }),
        refused: (refusal) => {
          told.refusal = refusal;
        },
        abandoned: this.deps.abandonment.signal,
      });
      // Not waited for once the mirror is lost to a storage outage: what it
      // still uploads commits nothing, and against a store that does not
      // answer its requests would first run out their own bounds.
      capturing.catch(() => {});
      ref = await Promise.race([capturing, this.storageGone]);
      // The lease keeps tools and input out, not the engine's own answer to
      // a task that ended meanwhile (the order of a task leaving the run's
      // list and its notification is not promised). A capture that answer
      // began during may hold the notification without the answer.
      if (ref !== null && lease !== null) {
        const after = await run.prepareCheckpoint("turn_end");
        if (after.status === "rejected" && after.reason === "turn_in_flight") {
          this.captureCutInto = true;
          this.deps.logger.warn("worker.checkpoint.rejected", {
            reason: after.reason,
            detail: "The engine began an answer of its own during the capture",
          });
          await this.deps.checkpoints.finalizeRefused?.(
            "the engine began an answer of its own during the capture",
            { ...this.deps.scope },
          );
          told.refusal = { reason: after.reason, infrastructure: false };
          ref = null;
        }
      }
    } catch (error) {
      lease?.release();
      throw error;
    }
    if (ref === null) lease?.release();
    return {
      lease,
      ref,
      ...(ref !== null || told.refusal === undefined
        ? {}
        : { refusal: told.refusal }),
    };
  }

  /** What the turn just finalized leaves owed, an earlier debt included. */
  owedAfter(
    turnId: string,
    status: Settlement["status"],
    committed: boolean,
    refusal: CaptureRefusal | "failed" | undefined,
  ): OwedCheckpoint | undefined {
    // An unknown outcome goes to a recovery decision, which a checkpoint
    // taken afterwards must not pre-empt.
    if (committed || status === "outcome_unknown") return undefined;
    const earlier = this.owed;
    const mode =
      refusal === undefined
        ? earlier?.mode
        : refusal === "failed"
          ? (earlier?.mode ?? "quiet")
          : owedModeOf(refusal);
    if (mode === undefined) return undefined;
    const holdSpent = earlier?.holdSpent ?? false;
    const held = mode === "hold" && !holdSpent;
    return {
      turnId,
      mode: mode === "hold" && holdSpent ? "deferred" : mode,
      ...(held ? { heldSince: performance.now() } : {}),
      failures: 0,
      holdSpent,
    };
  }

  /** The engine's own answer after the last capture is owed one too. */
  oweForOutput(): void {
    if (!this.outputUncaptured || this.owed !== undefined) return;
    const turnId = this.lastFinalizedTurnId;
    if (turnId === undefined) return;
    this.owed = { turnId, mode: "quiet", failures: 0, holdSpent: false };
  }

  private get outsideTurn(): OutsideTurnCheckpoint {
    return {
      ...OUTSIDE_TURN_CHECKPOINT,
      ...this.deps.options.outsideTurnCheckpoint,
    };
  }

  /**
   * The run's own word on whether it is quiet, asked under a budget: an
   * engine that never answers would keep the next input, or the idle exit,
   * waiting for good. Undefined once the worker has to stop.
   */
  private async quietVerdict(
    run: AgentRun,
    deadline = Number.POSITIVE_INFINITY,
  ): Promise<CheckpointPreparation | undefined> {
    const budget = this.deps.stageBudget(
      "Asking the run whether it is quiet",
      this.deps.options.timeouts.startupTimeoutMs,
    );
    try {
      return await this.deps.untilAbandonedBy(
        run.prepareCheckpoint("turn_end"),
        deadline,
      );
    } finally {
      budget.disarm();
    }
  }

  /**
   * Nothing the run tracks is running, and no process is left under it. A
   * question left unanswered by `deadline` or the drain budget is not quiet.
   */
  private async quiet(
    run: AgentRun,
    deadline = Number.POSITIVE_INFINITY,
  ): Promise<boolean> {
    const verdict = await this.quietVerdict(run, deadline);
    if (verdict?.status !== "ready") return false;
    return (await this.descendantsNow(deadline))?.length === 0;
  }

  /**
   * The processes under the run; undefined when the scan did not answer by
   * `deadline` or the drain budget, which says nothing about the tree.
   */
  private async descendantsNow(
    deadline = Number.POSITIVE_INFINITY,
  ): Promise<number[] | undefined> {
    const scan = this.deps.options.engines?.descendants?.();
    if (scan === undefined) return [];
    return this.deps.untilAbandonedBy(scan, deadline);
  }

  async captureOwedWhenQuiet(
    run: AgentRun,
    kind: CheckpointCaptureKind,
  ): Promise<void> {
    this.oweForOutput();
    const owed = this.owed;
    if (owed === undefined) return;
    // Reached after a poll with no stop in it: the next stop is a new one.
    owed.changeTried = false;
    if (kind === "between_turns" && owed.mode !== "quiet") return;
    if (!(await this.quiet(run))) return;
    await this.captureOwed(run, kind);
  }

  /**
   * A spent budget's exit stops background work, tries the capture the last
   * turn is owed, and logs how that came out as a drain's capture does:
   * `failed` goes down with the turn uncovered, as no turn will run here
   * again to cover it.
   */
  async captureBeforeBudgetExit(run: AgentRun): Promise<void> {
    this.oweForOutput();
    const owed = this.owed;
    if (owed === undefined) return;
    const startedAt = performance.now();
    await this.readyToIdleOut(run, "budget_spent");
    this.deps.logger.info("worker.budget.capture_owed_settled", {
      turn_id: owed.turnId,
      result: this.owed === undefined ? "captured" : "failed",
      metric: "budget_capture_owed_seconds",
      value: (performance.now() - startedAt) / 1000,
    });
  }

  /**
   * Captures the checkpoint the last finalized turn went without and commits
   * it onto that turn, which stays as it ended. The gateway takes it only
   * from the attempt that finalized the turn, under the same lease, and only
   * while no later turn has started, so a commit that lands late either
   * pins a capture that was consistent when it was taken or is refused. That
   * is why the lease is given back here whatever the commit answered.
   */
  async captureOwed(
    run: AgentRun,
    kind: CheckpointCaptureKind,
    /** When the hold this capture is a retry of runs out. */
    holdEndsAt = Number.POSITIVE_INFINITY,
  ): Promise<void> {
    const owed = this.owed;
    if (owed === undefined) return;
    const gateway = this.deps.options.gateway;
    if (gateway.commitCheckpoint === undefined) {
      this.owed = undefined;
      return;
    }
    // Bounded as a turn's own capture is: the heartbeat keeps the lease
    // while this runs, so one that never returns would keep the next input
    // waiting for good.
    const budget = this.deps.stageBudget(
      "Checkpointing outside a turn",
      this.deps.options.timeouts.startupTimeoutMs,
    );
    const capturing = this.capture(run, undefined, kind);
    let captured: Captured | undefined;
    try {
      captured = await this.deps.untilAbandoned(capturing);
    } catch (error) {
      if (isOwnershipLost(error)) {
        this.deps.lose(describe(error), error);
        return;
      }
      this.deps.logger.warn("worker.checkpoint.failed", {
        stage: "capture",
        capture_kind: kind,
        reason: describe(error),
        turn_id: owed.turnId,
      });
      this.owedFailed(owed, { reason: "publish_failed", infrastructure: true });
      return;
    } finally {
      budget.disarm();
    }
    if (captured === undefined) {
      // Given up on: the lease goes back whenever the capture does return.
      capturing.then(
        ({ lease }) => lease?.release(),
        () => {},
      );
      return;
    }
    const lease = captured.lease;
    const ref = captured.ref;
    if (ref === null) {
      // No reason given: nothing here can be captured at all.
      if (captured.refusal === undefined) this.owed = undefined;
      else this.owedFailed(owed, captured.refusal);
      return;
    }
    const deadline = Math.min(
      performance.now() + this.outsideTurn.commitRetryMs,
      holdEndsAt,
    );
    const committing = this.deps.withRetry(
      () =>
        gateway.commitCheckpoint?.({
          ...this.deps.scope,
          turn_id: owed.turnId,
          checkpoint: ref,
        }) ?? Promise.reject(new Error("The gateway commits no checkpoint")),
      () => this.halted || performance.now() >= deadline,
    );
    let answered: true | undefined;
    try {
      // Not past the drain budget: the release after it must still go out
      // before the launcher's SIGKILL. A commit already sent may land or not.
      answered = await this.deps.untilAbandoned(
        committing.then(() => true as const),
      );
    } catch (error) {
      if (isOwnershipLost(error)) return;
      this.deps.logger.warn("worker.checkpoint.failed", {
        stage: "commit",
        capture_kind: kind,
        reason: describe(error),
        revision: ref.revision,
        manifest_ref: ref.manifest_ref,
        turn_id: owed.turnId,
      });
      if (isRetryable(error)) {
        this.owedFailed(owed, {
          reason: "publish_failed",
          infrastructure: true,
        });
        return;
      }
      // What was uploaded is no revision: the next capture starts from the
      // pointer again.
      try {
        const reporting = this.deps.checkpoints.finalizeRefused?.(
          describe(error),
          {
            ...this.deps.scope,
          },
        );
        if (reporting !== undefined) await this.deps.untilAbandoned(reporting);
      } catch (refusal) {
        if (isOwnershipLost(refusal))
          this.deps.lose(describe(refusal), refusal);
      }
      // A server without the route, or a turn that is not this attempt's:
      // no later commit lands either, and the next turn's finalize is what
      // commits.
      if (error instanceof WorkerGatewayRequestError && error.status === 404) {
        if (this.owed === owed) this.owed = undefined;
        return;
      }
      this.owedFailed(owed, {
        reason: "publish_failed",
        infrastructure: false,
      });
      return;
    } finally {
      lease?.release();
    }
    if (answered === undefined) {
      committing.catch(() => {});
      this.deps.logger.warn("worker.checkpoint.failed", {
        stage: "commit",
        capture_kind: kind,
        reason: "The drain budget ran out before the commit was answered",
        revision: ref.revision,
        manifest_ref: ref.manifest_ref,
        turn_id: owed.turnId,
      });
      return;
    }
    this.deps.checkpointRevision = ref.revision;
    if (this.owed === owed) this.owed = undefined;
    this.deps.logger.info("worker.checkpoint.committed", {
      capture_kind: kind,
      turn_id: owed.turnId,
      revision: ref.revision,
    });
  }

  private owedFailed(owed: OwedCheckpoint, refusal: CaptureRefusal): void {
    if (this.owed !== owed) return;
    const mode = owedModeOf(refusal);
    if (mode === undefined) {
      this.owed = undefined;
      return;
    }
    owed.failures += 1;
    owed.refused = refusal.reason;
    if (mode !== "hold") {
      owed.mode = mode;
      return;
    }
    if (owed.holdSpent) {
      owed.mode = "deferred";
    } else {
      owed.mode = "hold";
      owed.heldSince ??= performance.now();
    }
  }

  /**
   * One step of the hold: a backoff, then the capture again. Past the hold's
   * limit the debt is left to the pause and the idle exit, and input is
   * asked for again.
   */
  async retryHeld(run: AgentRun): Promise<void> {
    const owed = this.owed;
    if (owed === undefined) return;
    const { retryBackoffMs, retryHoldMs } = this.outsideTurn;
    owed.heldSince ??= performance.now();
    const holdEndsAt = owed.heldSince + retryHoldMs;
    const step = Math.min(owed.failures, retryBackoffMs.length - 1);
    const retryAt = performance.now() + (retryBackoffMs[step] ?? 0);
    // A retry due at the limit or past it is not made: the hold ends at the
    // limit, with no capture started on the way there. Slept in steps, as a
    // sleep of under a millisecond can return at once.
    const until = Math.min(retryAt, holdEndsAt);
    while (
      this.deps.stopping === undefined &&
      this.deps.pauseControl === undefined &&
      performance.now() < until
    ) {
      await Promise.race([
        this.deps.sleep(Math.max(1, until - performance.now())),
        this.deps.stopped,
      ]);
    }
    if (
      this.deps.stopping !== undefined ||
      this.deps.pauseControl !== undefined
    )
      return;
    // By the clock as well: a timer can fire late.
    if (retryAt >= holdEndsAt || performance.now() >= holdEndsAt) {
      owed.mode = "deferred";
      owed.holdSpent = true;
      this.deps.logger.warn("worker.checkpoint.hold_ended", {
        turn_id: owed.turnId,
        held_ms: Math.round(performance.now() - owed.heldSince),
        failures: owed.failures,
      });
      return;
    }
    await this.captureOwed(run, "between_turns", holdEndsAt);
  }

  /**
   * A stop that ends the work around an outside-turn capture. A requested
   * drain does not while it captures the debt itself: it ends with the drain
   * budget instead, or with a loss or failure that replaces it.
   */
  private get halted(): boolean {
    if (this.deps.stopping === undefined) return false;
    return !(
      this.drainCapturing &&
      this.deps.stopping.kind === "drain" &&
      this.deps.stopping.requested === true &&
      !this.deps.abandonedNow &&
      !this.deps.ownerLost
    );
  }

  /**
   * How long the run may take to go quiet from now: the settle time, and
   * during a drain's capture no more than half of what is left of the drain,
   * so the capture after it keeps the other half.
   */
  private settleWindow(): number {
    const { settleWaitMs } = this.outsideTurn;
    if (!this.drainCapturing || this.deps.abandonsAt === undefined) {
      return settleWaitMs;
    }
    return Math.min(
      settleWaitMs,
      Math.max(0, (this.deps.abandonsAt - performance.now()) / 2),
    );
  }

  /** Waits, for the settle window at most, until the run has gone quiet. */
  private async untilQuiet(run: AgentRun): Promise<void> {
    const deadline = performance.now() + this.settleWindow();
    while (
      !this.halted &&
      performance.now() < deadline &&
      !(await this.quiet(run, deadline))
    ) {
      await this.deps.sleep(CHECKPOINT_PROCESS_POLL_MS);
    }
  }

  /**
   * Whether an idle worker may exit now. Background work is given the grace
   * and then stopped (or waited out, by `afterIdleGrace`), so the capture
   * that follows is of a workspace nothing is writing to. An exit with the
   * last turn still uncovered would leave the session to a recovery
   * decision, so the worker stays on (`uncovered`) and the session's next
   * input carries on here; the debt is tried again on `idleRetryMs`, and once
   * a capture lands, or a turn's own does, it may go. The caller goes without
   * one only when the gateway tells it to (`leave_unsaved`).
   * `overMs` is how far past the idle timeout this is, or what the gateway
   * asked the stop for: the grace is over at once and the stopped commands
   * say so. That is no drain: a capture that fails keeps the worker on too.
   * A person's stop, or a spent budget, stops the work at once whatever the
   * setting; with the budget spent the caller goes whatever the answer.
   */
  async readyToIdleOut(
    run: AgentRun,
    overMs: number | StopAskedFor | "budget_spent",
  ): Promise<"exit" | "uncovered" | "wait"> {
    const asked =
      typeof overMs === "number" || overMs === "budget_spent"
        ? undefined
        : overMs;
    // The last turn is covered: nothing to capture, so nothing to wait for.
    this.oweForOutput();
    if (this.uncoveredTurn() === undefined) return "exit";
    // A start server is no work to wait for.
    const alone = await startServersAlone(run, this.startLines, {
      running: () => this.descendantsNow(),
      outside: (pids, tasks) => this.outsideOf(pids, tasks),
    });
    if (alone) {
      await this.stopStart(run);
      await this.untilQuiet(run);
      if (this.deps.stopping !== undefined) return "exit";
    }
    const config = this.outsideTurn;
    const below = await this.descendantsNow();
    if (below === undefined) return "exit";
    const verdict = await this.quietVerdict(run);
    if (verdict === undefined) return "exit";
    const background =
      below.length > 0 ||
      (verdict.status === "rejected" && verdict.reason === "background_writer");
    if (background) {
      if (
        overMs !== "budget_spent" &&
        asked !== TURN_INTERRUPT_REASON &&
        ((typeof overMs === "number" &&
          overMs < config.idleBackgroundGraceMs) ||
          config.afterIdleGrace === "wait")
      ) {
        if (asked !== undefined) this.stopKept(asked, "not_stopped");
        if (!this.idleGraceLogged) {
          this.idleGraceLogged = true;
          this.deps.logger.info("worker.idle.background_grace", {
            grace_ms: config.idleBackgroundGraceMs,
            after: config.afterIdleGrace,
            processes: below.length,
          });
        }
        return "wait";
      }
      await this.stopBackground(run, below, asked);
      if (this.deps.stopping !== undefined) return "exit";
    }
    this.captureCutInto = false;
    await this.captureOwed(run, "before_idle_exit");
    // A capture the engine's own answer cut into is taken once more, when
    // that answer has ended.
    if (this.captureCutInto && this.deps.stopping === undefined) {
      await this.untilQuiet(run);
      if (this.deps.stopping === undefined) {
        await this.captureOwed(run, "before_idle_exit");
      }
    }
    return this.uncoveredTurn() === undefined ||
      this.deps.stopping !== undefined
      ? "exit"
      : "uncovered";
  }

  /**
   * How a worker idle since `idleSince` goes now, `"stay"` when it tried and
   * is kept, and null when no try is due: nothing asked for one, and the
   * capture it owes failed too lately. A stop told again, but for a seat
   * handover's, brings no try forward: the first one stopped the background
   * work already.
   */
  async idleStop(
    run: AgentRun,
    next: NextInputResponse,
    idleSince: number,
    idleTimeoutMs: number,
  ): Promise<Stop | "stay" | null> {
    const asked = this.stopAskedBy(next);
    const repeats = asked !== null && asked !== SEAT_HANDOVER_REASON;
    const goes = next.leave_unsaved === true;
    const now = performance.now();
    if (!goes && asked === null && now < (this.owed?.idleRetryAt ?? 0)) {
      return null;
    }
    if (
      !goes &&
      repeats &&
      this.owed?.changeTried === true &&
      now < (this.owed.idleRetryAt ?? 0)
    ) {
      await this.untilAskedAgain();
      return "stay";
    }
    const ready = await this.readyToIdleOut(
      run,
      asked ?? now - idleSince - idleTimeoutMs,
    );
    if (ready === "wait") {
      if (repeats) await this.untilAskedAgain();
      return "stay";
    }
    const owed = ready === "uncovered" ? this.uncoveredTurn() : undefined;
    if (owed === undefined) {
      const reason = idleStopReason(asked, performance.now() - idleSince);
      return { kind: "idle", reason };
    }
    if (goes) {
      return {
        kind: "idle",
        cause: "unsaved",
        reason: "Went without its last save, which kept failing",
      };
    }
    this.retryLater(owed);
    owed.changeTried = repeats;
    this.deps.logger.warn("worker.idle.stop_blocked", {
      reason: "uncovered_turn",
      turn_id: owed.turnId,
      failures: owed.failures,
      metric: "idle_stop_blocked_total",
      value: 1,
    });
    if (asked !== null) this.stopKept(asked, "capture_failed", owed);
    return "stay";
  }

  /** A poll with a stop in it is answered at once: not asked again at once. */
  private async untilAskedAgain(): Promise<void> {
    const pause = this.outsideTurn.retryBackoffMs[0] ?? 0;
    await Promise.race([this.deps.sleep(pause), this.deps.stopped]);
  }

  /**
   * Stops the background tasks that keep a turn which waits on a person from
   * being parked for a pause: it would else wait for them, and then for the
   * person.
   */
  async stopToPark(run: AgentRun): Promise<void> {
    if ((run.backgroundTasks?.() ?? []).length === 0) return;
    const below = await this.descendantsNow();
    if (below === undefined) return;
    await this.stopBackground(run, below, SESSION_PAUSE_REASON);
  }

  /**
   * The save a pause or a close is refused for, tried again on the idle
   * exit's times while the refusal stands, with the background work that held
   * out stopped again: storage that comes back ends the hold with no one
   * having to resume the session.
   */
  async retryForPause(run: AgentRun): Promise<void> {
    const owed = this.owed;
    if (owed === undefined || this.deps.stopping !== undefined) return;
    if (owed.idleRetryAt !== undefined) {
      if (performance.now() < owed.idleRetryAt) return;
      await this.captureOwedAtOnce(run, "pause");
    }
    if (this.owed === owed) this.retryLater(owed);
  }

  private retryLater(owed: OwedCheckpoint): void {
    const { idleRetryMs, idleRetrySpread } = this.outsideTurn;
    const failures = owed.idleFailures ?? 0;
    owed.idleFailures = failures + 1;
    const step = idleRetryMs[Math.min(failures, idleRetryMs.length - 1)] ?? 0;
    const spread = 1 + idleRetrySpread * (2 * Math.random() - 1);
    owed.idleRetryAt =
      owed.refused === "workspace_too_large"
        ? Number.POSITIVE_INFINITY
        : performance.now() + step * spread;
  }

  /**
   * Logs a stop the gateway asked for that this worker stayed through, and
   * counts it when it was a seat handover: it is set to stop its background
   * work for no one, or the capture after the stop failed, for the reason the
   * last capture gave when it gave one.
   */
  private stopKept(
    asked: StopAskedFor,
    reason: "capture_failed" | "not_stopped",
    owed?: OwedCheckpoint,
  ): void {
    const why = {
      reason,
      ...(owed === undefined
        ? {}
        : { turn_id: owed.turnId, capture_refused: owed.refused ?? null }),
    };
    if (asked !== SEAT_HANDOVER_REASON) {
      this.deps.logger.info(
        asked === WORKER_CHANGE_REASON
          ? "worker.change.kept"
          : "worker.interrupt.kept",
        why,
      );
      return;
    }
    this.deps.logger.info("worker.handover.kept", {
      ...why,
      metric: "seat_handover_kept_total",
      value: 1,
    });
  }

  /**
   * The finalized turn no committed checkpoint covers yet, if any. A release
   * while there is one leaves the session to a recovery decision rather than
   * to its next input, so a worker that could otherwise go stays on.
   */
  private uncoveredTurn(): OwedCheckpoint | undefined {
    return this.owed;
  }

  /**
   * That turn as the release names it, whatever the worker goes for: the
   * gateway judges whether the session goes on without it.
   */
  leftUnsaved(): ReleaseRequest["unsaved"] {
    const owed = this.uncoveredTurn();
    return (
      owed && {
        turn_id: owed.turnId,
        reason: owed.refused ?? "publish_failed",
      }
    );
  }

  /** Undefined when the watch cannot say, or did not answer in time. */
  private outsideOf(
    pids: number[],
    tasks: string[],
  ): Promise<number[] | undefined> | undefined {
    const outside = this.deps.options.engines?.outsideTasks?.(pids, tasks);
    return outside && this.deps.untilAbandoned(outside);
  }

  private async stopStart(run: AgentRun): Promise<boolean> {
    const stopped = await stopStartServers(run, this.startLines, {
      waitMs: this.outsideTurn.stopSignalWaitMs,
      pollMs: CHECKPOINT_PROCESS_POLL_MS,
      sleep: (ms) => this.deps.sleep(ms),
      halted: () => this.halted,
      running: () => this.descendantsNow(),
    });
    this.stoppedStarts = [...new Set([...this.stoppedStarts, ...stopped])];
    return stopped.length > 0;
  }

  /** The line a turn on this worker opens with after its start servers went. */
  restartLine(): string | undefined {
    return this.stoppedStarts.length === 0
      ? undefined
      : restartStartServers(this.stoppedStarts);
  }

  restartLineSent(): void {
    this.stoppedStarts = [];
  }

  /**
   * Ends the run's descendant processes and says so on the session's stream,
   * by command name only. What they wrote since the last commit is owed a
   * capture, taken once the run has gone quiet.
   */
  private async stopBackground(
    run: AgentRun,
    below: number[],
    reason?: StopReason,
  ): Promise<void> {
    const engines = this.deps.options.engines;
    const config = this.outsideTurn;
    // Told apart while they run, then stopped and left out: the notice names
    // only what the agent loses.
    const theirs = await startServerProcesses(
      run,
      this.startLines,
      below,
      (pids, tasks) => this.outsideOf(pids, tasks),
    );
    if (await this.stopStart(run)) {
      below = below.filter((pid) => !theirs.has(pid));
    }
    const naming = engines?.commands?.(below);
    const commands =
      (naming === undefined ? [] : await this.deps.untilAbandoned(naming)) ??
      [];
    // For a stop someone asked for the thread is told the work was stopped,
    // so the engine must not then answer it as finished. A subagent is stopped
    // whatever the reason: it is no process a signal reaches, and while it
    // runs there is no capture.
    let subagents = 0;
    await settledWithin(
      Promise.allSettled([
        reason === undefined ? undefined : run.stopShellTasks?.(),
        run.stopSubagents?.().then((count) => {
          subagents = count;
        }),
      ]),
      config.stopSignalWaitMs,
    );
    if (subagents > 0) commands.push(STOPPED_SUBAGENT);
    // Named again right before each signal: only what is under the run then.
    // Undefined is a scan that did not answer, so nothing is known to be left.
    // Every read is cut at a signal window: a scan that never answers must
    // not hold the SIGKILL back, or the capture after it.
    const scanBy = () => performance.now() + config.stopSignalWaitMs;
    let left: number[] | undefined =
      engines?.descendants === undefined
        ? below
        : await this.descendantsNow(scanBy());
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (left === undefined && !this.halted) {
        left = await this.descendantsNow(scanBy());
      }
      if (
        left === undefined ||
        left.length === 0 ||
        engines?.signal === undefined ||
        this.halted
      ) {
        break;
      }
      engines.signal(left, signal);
      const deadline = performance.now() + config.stopSignalWaitMs;
      // Each signal is waited out for its window, every scan within it; a
      // stop cuts the wait (a drain's own capture: once its budget is spent).
      while (
        left !== undefined &&
        left.length > 0 &&
        performance.now() < deadline &&
        !this.halted
      ) {
        await this.deps.sleep(CHECKPOINT_PROCESS_POLL_MS);
        if (this.halted) break;
        left = await this.descendantsNow(deadline);
      }
    }
    this.deps.logger.warn("worker.idle.background_stopped", {
      commands,
      processes: below.length,
      left: left?.length ?? null,
      ...(reason === undefined ? {} : { reason }),
    });
    // A stop that cut this short leaves the work to the drain's own pass,
    // which announces it; an attempt announces it once.
    if (this.halted) {
      this.cutShortCommands = [
        ...new Set([...this.cutShortCommands, ...commands]),
      ];
      return;
    }
    // A worker goes once, but may run on after any number of interrupts and
    // pauses.
    const interrupted = reason === TURN_INTERRUPT_REASON;
    const pause =
      reason === SESSION_PAUSE_REASON ? this.deps.pauseControl : undefined;
    const announced =
      pause === undefined
        ? this.backgroundStopAnnounced
        : this.pauseStopAnnounced === pause;
    const { turn } = this.deps;
    const openTurn = turn?.closed === false ? turn.turnId : null;
    if (below.length + subagents > 0 && (interrupted || !announced)) {
      if (interrupted) this.interruptNoticeSent = true;
      else if (pause !== undefined) this.pauseStopAnnounced = pause;
      else this.backgroundStopAnnounced = true;
      const named = [...new Set([...this.cutShortCommands, ...commands])];
      this.cutShortCommands = [];
      const at = interrupted
        ? `:${this.deps.scope.turn_id ?? `after:${this.lastFinalizedTurnId}`}`
        : pause === undefined
          ? ""
          : `:pause:${pause}`;
      this.deps.publisher?.publish(
        [
          {
            id: `background-stopped:${this.deps.scope.attempt_id}${at}`,
            event: "system",
            data: {
              type: "system",
              subtype: BACKGROUND_TASKS_STOPPED_SUBTYPE,
              commands: named,
              ...(reason === undefined ? {} : { reason }),
            },
          },
        ],
        openTurn,
      );
    }
    // A turn still open is saved as it ends.
    if (openTurn !== null) return;
    const turnId = this.lastFinalizedTurnId;
    if (this.owed === undefined && turnId !== undefined) {
      this.owed = { turnId, mode: "quiet", failures: 0, holdSpent: false };
    }
    await this.untilQuiet(run);
  }

  /**
   * A drain asked of an idle attempt — SIGTERM during the background grace,
   * most often — takes the checkpoint the last finalized turn is owed before
   * the shutdown, as an idle exit would, but without the grace: background
   * work is stopped at once. Every wait here ends with the drain budget
   * (`abandoned`), which the configuration fits inside the launcher's stop
   * grace with the shutdown's reserve to spare. A capture that fails or runs
   * out of budget leaves the turn uncovered, as before.
   */
  async captureBeforeDrainExit(run: AgentRun): Promise<void> {
    const stop = this.deps.stopping;
    if (stop?.kind !== "drain" || stop.requested !== true) return;
    if (this.deps.ownerLost || this.deps.abandonedNow) return;
    if (this.deps.turn !== undefined && !this.deps.turn.closed) return;
    if (this.deps.mirrorError !== undefined) return;
    this.drainCapturing = true;
    try {
      await this.captureOwedAtOnce(run, "signal");
    } finally {
      this.drainCapturing = false;
    }
  }

  /**
   * Takes what the last finalized turn is owed with background work stopped
   * at once, no grace; tried once, as the caller goes either way, or tries
   * again by itself (a pause, retryForPause).
   */
  async captureOwedAtOnce(
    run: AgentRun,
    askedBy: "gateway" | "pause" | "signal",
  ): Promise<void> {
    const kind = askedBy === "pause" ? "between_turns" : "before_idle_exit";
    this.oweForOutput();
    const owed = this.owed;
    if (owed === undefined) return;
    const below = await this.descendantsNow();
    if (below === undefined) return;
    this.deps.logger.info("worker.drain.capture_owed", {
      turn_id: owed.turnId,
      processes: below.length,
      asked_by: askedBy,
    });
    const startedAt = performance.now();
    let capturedFrom: number | undefined;
    try {
      if (below.length > 0 || (run.backgroundTasks?.() ?? []).length > 0) {
        await this.stopBackground(
          run,
          below,
          this.deps.pauseControl === undefined ? undefined : this.pauseReason,
        );
      } else {
        await this.untilQuiet(run);
      }
      if (this.halted) return;
      capturedFrom = performance.now();
      this.captureCutInto = false;
      await this.captureOwed(run, kind);
      if (this.captureCutInto && !this.halted) {
        await this.untilQuiet(run);
        if (!this.halted) await this.captureOwed(run, kind);
      }
    } finally {
      // Whether the stop grace is long enough: the capture gets only what
      // the background stop and the settle left of the drain budget.
      const endedAt = performance.now();
      this.deps.logger.info("worker.drain.capture_owed_settled", {
        turn_id: owed.turnId,
        asked_by: askedBy,
        result:
          this.owed === undefined
            ? "captured"
            : this.deps.abandonedNow
              ? "budget_spent"
              : "failed",
        capture_seconds:
          capturedFrom === undefined ? null : (endedAt - capturedFrom) / 1000,
        metric: "drain_capture_owed_seconds",
        value: (endedAt - startedAt) / 1000,
      });
    }
  }
}
