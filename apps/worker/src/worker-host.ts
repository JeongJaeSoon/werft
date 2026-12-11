import type {
  AttemptState,
  BootstrapClaimResponse,
  CheckpointRef,
  ControlIntent,
  MemoryAccess,
  NextInputResponse,
  ParkDeclinedRequest,
  ReleaseRequest,
  ReleaseResponse,
  TranscriptReport,
  WorkerScope,
} from "@werft-ai/contracts";
import {
  DEFAULT_WORKSPACE_ENFORCE,
  EGRESS_TURN_STOPPED_REASON,
  MAX_TURN_COST_USD,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_STALLED_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
  TURN_TOOL_CALL_LIMIT_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
} from "@werft-ai/contracts";
import { WORKER_MAX_TURN_TOOL_CALLS } from "@werft-ai/contracts/execution";
import {
  type AgentRun,
  type EventCodec,
  isOwnershipLost,
  isRetryable,
  mayBeEgressRefusal,
  routeRuntimeEvent,
  type TurnEnded,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { noteTurnCoAuthor } from "./attribution-repair.ts";
import {
  askAfterPoll,
  LONG_RUN_STOP_REASON,
  stoppedTurnReason,
} from "./boundary-stop.ts";
import { WORKER_CAPABILITIES } from "./capabilities.ts";
import type { WorkerCheckpointPort } from "./checkpoint.ts";
import { LEASE_SAFETY_MARGIN_MS } from "./config.ts";
import { createConsoleLogger, type WorkerLogger } from "./console-logger.ts";
import { EventPublisher } from "./event-publisher.ts";
import { Heartbeat } from "./heartbeat.ts";
import {
  droppedInputLine,
  harvestsTurn,
  releasedDropped,
} from "./memory-folder.ts";
import { messageOf as describe } from "./message-of.ts";
import {
  NOTHING_WAITING,
  parkBlockedNow,
  parkReadinessOf,
} from "./park-readiness.ts";
import { PendingRequestRegistry } from "./pending-requests.ts";
import { permissionPolicyDigest } from "./permission-policy.ts";
import {
  claimSecrets,
  SecretScrubber,
  scrubbingGateway,
  scrubbingLogger,
} from "./secret-scrubber.ts";
import { protectSession, type TelemetrySession } from "./telemetry/session.ts";
import { type CheckpointSpan, NO_TURN_SPANS } from "./telemetry/turn-spans.ts";
import { ToolAuditCollector } from "./tool-audit.ts";
import { LIMIT_CUTS, type TurnLimit } from "./turn-limits.ts";
import { TurnPhases } from "./turn-phases.ts";
import { isActivity, watchStall } from "./turn-stall.ts";
import { settledWithin, until } from "./waits.ts";
import { TurnApprovals } from "./worker-host-approvals.ts";
import { OwedCapture } from "./worker-host-capture.ts";
import { WorkerStartup } from "./worker-host-startup.ts";
import {
  type Captured,
  CLAIM_RETRY_MS,
  type ClaimedLease,
  clearTurnTimers,
  ENGINE_EXIT_GRACE_MS,
  frameTurn,
  GATEWAY_RETRY_MS,
  INTERRUPT_GRACE_MS,
  inputUuid,
  MEMORY_HARVEST_BUDGET_MS,
  PARK_NOT_NOW_MAX,
  RELEASE_RESERVE_MS,
  type RuntimeWarning,
  releaseReason,
  type Settlement,
  type Stop,
  TELEMETRY_SHUTDOWN_MS,
  TOOL_USE_FRAME_WAIT_MS,
  type Turn,
  type TurnOutcome,
  terminalOf,
  unknownOutcome,
  type WorkerHostOptions,
  type WorkerRunSummary,
} from "./worker-host-types.ts";
import { WorkspaceQuota } from "./workspace-quota.ts";
import { INTERRUPT_CAPTURE_MS } from "./yield-preflight.ts";

export type { WorkerLogger };
export {
  frameTurn,
  inputUuid,
  type ObjectStoreAccess,
  OUTSIDE_TURN_CHECKPOINT,
  type OutsideTurnCheckpoint,
  type RuntimeLaunch,
  type RuntimeLauncher,
  type RuntimeRegistry,
  type TurnOutcome,
  type WorkerGatewaySession,
  type WorkerHostOptions,
  type WorkerRunSummary,
  type WorkerTerminalStatus,
} from "./worker-host-types.ts";

/**
 * The worker process: one session, one attempt, however many turns the lease
 * lasts for.
 *
 * `runLoop` claims a session, opens one engine run and feeds it inputs one at
 * a time — turns for a session are serial, so there is at most one outstanding
 * input and a single frame pump can attribute every terminal to the turn that
 * is waiting for it. Ownership is the other axis: the heartbeat runs on its
 * own clock, and the moment it says this attempt no longer owns the session
 * the loop stops writing anything at all.
 */
export class WorkerHost {
  private readonly options: WorkerHostOptions;
  private readonly logger: WorkerLogger;
  private readonly turns: TurnOutcome[] = [];
  private readonly checkpoints: WorkerCheckpointPort;
  private engine: AgentRun | undefined;
  /**
   * The engine's answer to the last interrupt sent. The next input waits for
   * it: an interrupt still in flight when a turn ends on its own would
   * otherwise land on the one after.
   */
  private interruptAnswered: Promise<void> | undefined;
  private attemptState: AttemptState = "starting";
  private heartbeat: Heartbeat | undefined;
  private mirrorError: string | undefined;
  private engineBudgeted = false;
  private workspaceEnforce: "warn" | "fail" | "off" = DEFAULT_WORKSPACE_ENFORCE;
  private get maxTurnToolCalls(): number {
    return this.options.maxTurnToolCalls ?? WORKER_MAX_TURN_TOOL_CALLS.default;
  }
  private pending: PendingRequestRegistry | undefined;
  private eventCodec: EventCodec | undefined;
  private publisher: EventPublisher | undefined;
  private pumping: Promise<void> | undefined;
  private scopeValue: WorkerScope | undefined;
  private claimValue: BootstrapClaimResponse | undefined;
  private turnCoAuthorWritten = false;
  private checkpointRevision: number | null = null;
  private scrubber: SecretScrubber;
  private tracing: TelemetrySession | undefined;
  private stopping: Stop | undefined;
  /** Resolves when the current turn has to be given up unfinished. */
  private readonly abandoned: Promise<void>;
  private announceAbandon: () => void = () => {};
  private abandonedNow = false;
  private readonly abandonment = new AbortController();
  /** When the drain under way gives the turn up, on the monotonic clock its timer runs on. */
  private abandonsAt: number | undefined;
  /** Aborted by any stop: a clone in progress is not worth finishing. */
  private readonly preparation = new AbortController();
  private stoppedAt: number | undefined;
  private readonly stopped: Promise<void>;
  private announceStop: () => void = () => {};
  private released = false;
  /**
   * The pause this attempt was asked for (its control id). Not a stop: the
   * turn in flight runs on with its questions and approvals, and only the
   * release that commits the pause ends the loop.
   */
  private pauseControl: string | undefined;
  /** Said before the next input after a harvest that left lines unmerged. */
  private unmergedLine: string | undefined;
  /** Set when `earlierDropped` is no longer the gateway's to hand out again. */
  private earlierUnsent = false;
  /**
   * Said before the next input: files the last read-write turn changed and
   * could not hand in. A release carries what no turn was told.
   */
  private turnDropped: readonly string[] = [];
  /**
   * The pause whose release may have committed unseen: one is out, or one
   * went unanswered and nothing has said since whether it landed.
   */
  private pauseReleasing: string | undefined;
  private turn: Turn | undefined;
  /** Park controls already carried out or declined; polls repeat them. */
  private readonly parksTaken = new Set<string>();
  /**
   * What the engine reported spending on turns that settled nothing, waiting
   * for the next turn that settles with a cost of its own.
   */
  private unsettledUsd = 0;
  private readonly startup: WorkerStartup;
  private readonly approvals: TurnApprovals;
  private readonly owedCapture: OwedCapture;

  constructor(options: WorkerHostOptions) {
    this.options = options;
    this.checkpoints = options.checkpoints;
    // Until a claim names the rest, the nonce and the host's own secrets.
    this.scrubber = new SecretScrubber([
      options.execution.bootstrapNonce,
      ...(options.secrets ?? []),
    ]);
    this.logger = scrubbingLogger(
      options.logger ?? createConsoleLogger(),
      () => this.scrubber,
    );
    this.abandoned = new Promise<void>((resolve) => {
      this.announceAbandon = () => {
        this.abandonedNow = true;
        this.abandonment.abort();
        resolve();
      };
    });
    this.stopped = new Promise<void>((resolve) => {
      this.announceStop = resolve;
    });
    const host = this;
    this.startup = new WorkerStartup({
      checkpoints: this.checkpoints,
      logger: this.logger,
      options,
      get pending() {
        return host.pending;
      },
      preparation: this.preparation,
      get scope() {
        return host.scope;
      },
      get stopping() {
        return host.stopping;
      },
      untilStopped: (work) => this.untilStopped(work),
      withRetry: (call, giveUp) => this.withRetry(call, giveUp),
    });
    this.approvals = new TurnApprovals({
      abandonment: this.abandonment,
      checkpoints: this.checkpoints,
      logger: this.logger,
      get mirrorError() {
        return host.mirrorError;
      },
      options,
      get ownerLost() {
        return host.ownerLost;
      },
      get pending() {
        return host.pending;
      },
      get scope() {
        return host.scope;
      },
      get stopping() {
        return host.stopping;
      },
      get turn() {
        return host.turn;
      },
      armInterruptGrace: (turn) => this.armInterruptGrace(turn),
      sendInterrupt: (run, turn) => this.sendInterrupt(run, turn),
      sleep: (ms) => this.sleep(ms),
    });
    this.owedCapture = new OwedCapture({
      get abandonedNow() {
        return host.abandonedNow;
      },
      abandonment: this.abandonment,
      get abandonsAt() {
        return host.abandonsAt;
      },
      get checkpointRevision() {
        return host.checkpointRevision;
      },
      set checkpointRevision(revision) {
        host.checkpointRevision = revision;
      },
      checkpoints: this.checkpoints,
      logger: this.logger,
      get mirrorError() {
        return host.mirrorError;
      },
      options,
      get ownerLost() {
        return host.ownerLost;
      },
      get pauseControl() {
        return host.pauseControl;
      },
      get publisher() {
        return host.publisher;
      },
      get scope() {
        return host.scope;
      },
      stopped: this.stopped,
      get stopping() {
        return host.stopping;
      },
      get turn() {
        return host.turn;
      },
      lose: (reason, error) => this.lose(reason, error),
      sleep: (ms) => this.sleep(ms),
      stageBudget: (stage, ms) => this.stageBudget(stage, ms),
      untilAbandoned: (work) => this.untilAbandoned(work),
      untilAbandonedBy: (work, deadline) =>
        this.untilAbandonedBy(work, deadline),
      withRetry: (call, giveUp) => this.withRetry(call, giveUp),
    });
  }

  /** What is left before this attempt gives its lease up; 0 before a claim. */
  get leaseLeftMs(): number {
    return this.heartbeat?.leaseLeftMs ?? 0;
  }

  /**
   * What every outside write waits on before it is sent (the gateway
   * client's calls, the object store's requests): `Heartbeat.unconfirmed`
   * while the lease is held, and a refusal once it is lost, however it was
   * lost. A lost lease writes nothing more.
   */
  get ownershipUnconfirmed(): Promise<void> | undefined {
    if (this.stopping?.kind === "lost") {
      return Promise.reject(
        new WorkerGatewayRequestError(
          0,
          "LEASE_EXPIRED",
          `Not sent: ${this.stopping.reason}`,
          false,
        ),
      );
    }
    return this.heartbeat?.unconfirmed;
  }

  /** The secrets this process holds so far, for loggers built before it. */
  get secrets(): SecretScrubber {
    return this.scrubber;
  }

  /**
   * Asks the loop to wind down at the next safe point; safe from a signal
   * handler. A turn waiting only on a person is parked rather than held to
   * the drain budget and denied.
   */
  drain(reason: string): void {
    const draining = this.stopping === undefined;
    this.stop({ kind: "drain", reason, requested: true });
    if (draining) void this.drainPark();
  }

  async runLoop(): Promise<WorkerRunSummary> {
    const owned = await this.claimAndActivate();
    if ("outcome" in owned) return owned;
    const { claim, lease } = owned;
    // Asked before each step from here to the engine's start. A stop that
    // came meanwhile leaves a session this worker holds and has started
    // nothing more for: the shutdown below gives it back. And until the
    // heartbeat loop starts, nothing renews the activation's lease or
    // notices it running out, so a step that outlasted it ends the worker
    // here instead of starting the next one on a session it may have lost.
    const leaseEndsAt = lease.sentAt + lease.remainingMs;
    const goingOn = (): boolean => {
      if (this.stopping !== undefined) return false;
      if (performance.now() < leaseEndsAt) return true;
      this.lose("The lease ran out before the worker's startup began");
      return false;
    };
    if (goingOn()) {
      // Attribution, not a boundary: commits without it still go through.
      await this.options.gitTrailers?.(claim).catch((error: unknown) =>
        this.logger.warn("worker.git_trailers.not_written", {
          reason: describe(error),
        }),
      );
    }
    if (goingOn()) await this.startup.writeEngineRoutes(claim, goingOn);

    // Everything this process holds that the engine's tools could print.
    this.scrubber = new SecretScrubber([
      ...claimSecrets(claim, this.options.execution.bootstrapNonce),
      ...(this.options.secrets ?? []),
    ]);
    if (claim.telemetry?.enabled === true && this.options.telemetry) {
      const { telemetry } = claim;
      const build = this.options.telemetry;
      this.tracing = protectSession(() =>
        build({
          telemetry,
          claim,
          execution: {
            id: this.options.execution.id,
            generation: this.options.execution.generation,
          },
          masker: { mask: (text) => this.scrubber.scrub(text) },
        }),
      );
      if (this.tracing !== undefined) {
        this.options.gateway.useTraceparent?.(() =>
          this.turn?.spans.traceparent(),
        );
      }
    }
    const scrubbed = scrubbingGateway(this.options.gateway, this.scrubber);
    const publisher = new EventPublisher({
      gateway: scrubbed,
      scope: () => this.scope,
      now: this.options.now ?? (() => new Date()),
      retryBudgetMs: this.options.timeouts.nextInputRetryTimeoutMs,
      onAuditsDropped: (count) =>
        this.logger.warn("worker.tool_audit.dropped", { dropped: count }),
      onFailed: (error) => {
        if (isOwnershipLost(error)) {
          this.lose(describe(error), error);
          return;
        }
        // Nothing the engine does from here is recorded, so nothing waiting
        // on a person may be allowed to run.
        this.pending?.cancelAll(
          "refused",
          "The session's events can no longer be stored",
        );
        this.fail(`Events could not be stored: ${describe(error)}`);
      },
    });
    this.publisher = publisher;
    this.options.workspaceQuota?.observer.onClassified((mode) => {
      if (this.ownerLost || this.stopping !== undefined) return;
      publisher.publish(
        [
          {
            id: "workspace-limit-mode",
            event: "system",
            data: {
              type: "system",
              subtype: "workspace_limit_mode",
              ...mode,
            },
          },
        ],
        null,
      );
    });
    this.pending = new PendingRequestRegistry({
      gateway: scrubbed,
      eventsStored: (toolUseId, askedAt) =>
        publisher.toolUseStored(
          toolUseId,
          this.options.timeouts.toolUseFrameWaitMs ?? TOOL_USE_FRAME_WAIT_MS,
          askedAt,
        ),
      scope: () => this.scope,
      timeoutMs: this.options.timeouts.questionTimeoutMs,
      pollIntervalMs: this.options.timeouts.answerPollIntervalMs,
      onOwnershipLost: (error) => this.lose(describe(error), error),
      onControl: (control, poll) => this.onControl(control, poll),
      onPolled: (control) => {
        const turn = this.turn;
        if (turn === undefined) return;
        turn.boundaryStop = askAfterPoll(
          turn.boundaryStop,
          control,
          turn.turnId,
        );
      },
      onAttachments: (orders) => this.startup.onAttachments(claim, orders),
      onDecided: (decided) => {
        this.turn?.spans.decided(decided);
        this.turn?.phases.waitEnded(decided.localId);
      },
      onSessionAllow: (allow) => this.approvals.holdSessionAllow(allow),
      ...(claim.runtime_config.classifier_approval === true
        ? { policyDigest: permissionPolicyDigest(claim.runtime_config) }
        : {}),
    });
    const toolAudit = new ToolAuditCollector({
      scrubber: () => this.scrubber,
      turnId: () => this.scope.turn_id,
      requestIdOf: (localId) => this.pending?.requestIdOf(localId),
      enqueue: (report, turnId) => publisher.audit(report, turnId),
    });
    this.heartbeat = new Heartbeat({
      gateway: this.options.gateway,
      scope: () => this.scope,
      attemptState: () => this.attemptState,
      intervalMs: this.options.timeouts.heartbeatIntervalMs,
      lease,
      safetyMarginMs:
        this.options.timeouts.leaseSafetyMarginMs ?? LEASE_SAFETY_MARGIN_MS,
      onLost: (reason, error) =>
        this.lose(
          reason,
          error,
          error instanceof WorkerGatewayRequestError && error.status > 0
            ? { status: error.status, code: error.code }
            : undefined,
        ),
      onUnconfirmed: (reason) =>
        this.logger.warn("worker.ownership.unconfirmed", { reason }),
      onConfirmed: (beats) =>
        this.logger.info("worker.ownership.confirmed", {
          not_found_beats: beats,
        }),
      onControlPending: () => this.pending?.poll(true),
      transcript: () => this.transcriptReport(),
    });
    this.options.gateway.holdWhile?.(() => this.ownershipUnconfirmed);

    let run: AgentRun | undefined;
    try {
      const launcher = this.options.runtimes.launcherFor(claim.runtime);
      this.eventCodec = this.options.eventCodecFor?.(claim.runtime.kind);
      // From here on: a clone can take longer than the lease the claim gave.
      this.heartbeat.start();
      const startup = this.stageBudget(
        "Starting the session",
        this.options.timeouts.startupTimeoutMs,
      );
      let ready = false;
      try {
        // Not entered once stopped or past the lease: preparing the
        // workspace starts git.
        const plan = goingOn() ? await this.startup.startUp(claim) : undefined;
        if (plan !== undefined && this.stopping === undefined) {
          await this.startup.publishExtensions(claim);
        }
        if (plan !== undefined && this.stopping === undefined) {
          await this.startup.mountMemory(claim);
        }
        if (plan !== undefined) this.startup.startAttachments();
        if (plan !== undefined && this.stopping === undefined) {
          // A convenience file: the engine's prompt carries the same text.
          // Raced with a stop like the other stages, so slow I/O cannot hold
          // the shutdown back.
          const placing = this.options.placeInstructions;
          if (placing !== undefined) {
            await this.untilStopped(
              placing(claim, this.preparation.signal)
                .then((placement) =>
                  this.logger.info("worker.instruction_files.placed", {
                    placement,
                  }),
                )
                .catch((error: unknown) =>
                  this.logger.warn("worker.instruction_files.not_placed", {
                    reason: describe(error),
                  }),
                ),
            );
          }
        }
        // Again: a stop can land while the files are being placed.
        if (plan !== undefined && this.stopping === undefined) {
          this.engineBudgeted = claim.remaining_budget_usd !== null;
          const gitEnvironment = this.options.gitEnvironment?.(claim);
          const engineStartedAt = Date.now();
          run = launcher.start({
            ...plan,
            committedInstructions:
              plan.mode === "resume" && plan.committedInstructions !== undefined
                ? plan.committedInstructions
                : () => this.options.workspace.committedInstructions(),
            correlationId: `${claim.session_id}:${claim.attempt_id}`,
            ...(gitEnvironment === undefined ? {} : { gitEnvironment }),
            ...(claim.egress_report === undefined
              ? {}
              : { egressReportToken: claim.egress_report.token }),
            ...(claim.remaining_budget_usd === null
              ? {}
              : { maxBudgetUsd: claim.remaining_budget_usd }),
            ...(this.startup.memoryDirectory === undefined
              ? {}
              : { memoryDirectory: this.startup.memoryDirectory }),
            principal: claim.principal,
            runtimeConfig: claim.runtime_config,
            toolDecisions: toolAudit,
            workspace: claim.workspace,
          });
          this.engine = run;
          this.attemptState = "running";
          this.pumping = this.pump(run);
          ready = await this.startup.reportReady(run, plan, claim);
          this.tracing?.emitter.noteEngineStart(engineStartedAt, Date.now());
        }
      } finally {
        startup.disarm();
      }
      if (run !== undefined && ready) {
        await this.turnLoop(run);
        await this.owedCapture.captureBeforeDrainExit(run);
      }
    } catch (error) {
      // A worker that failed but still owns the session gives it back, so
      // recovery does not have to wait for the lease to lapse. A loss wins
      // over a stop already under way: no durable write may follow it.
      if (isOwnershipLost(error)) this.lose(describe(error), error);
      else this.stop({ kind: "failed", reason: releaseReason(error) });
      this.logger.error("worker.failed", { reason: describe(error) });
      await this.shutdown(run);
      return {
        outcome: this.stopping?.kind === "lost" ? "lease_lost" : "failed",
        reason: describe(error),
        turns: this.turns,
      };
    }
    await this.shutdown(run);
    // Read after the shutdown: the lease can still be lost while it runs.
    const stop = this.stopping ?? { kind: "drain", reason: "loop ended" };
    return {
      outcome:
        stop.kind === "lost"
          ? "lease_lost"
          : stop.kind === "idle"
            ? "idle"
            : stop.kind === "failed"
              ? "failed"
              : stop.kind === "paused"
                ? "paused"
                : "drained",
      reason: stop.reason,
      turns: this.turns,
    };
  }

  /** Read through getters: the field changes across awaits, which narrowing cannot see. */
  private get ownerLost(): boolean {
    return this.stopping?.kind === "lost";
  }

  private get stopKind(): Stop["kind"] | undefined {
    return this.stopping?.kind;
  }

  private get scope(): WorkerScope {
    if (this.scopeValue === undefined) {
      throw new Error("The worker has no claimed session");
    }
    return this.scopeValue;
  }

  private sleep(ms: number): Promise<void> {
    return (this.options.sleep ?? ((wait: number) => Bun.sleep(wait)))(ms);
  }

  private stop(stop: Stop): void {
    if (this.stopping !== undefined) return;
    this.stopping = stop;
    this.preparation.abort();
    if (stop.kind !== "lost") {
      this.attemptState = "draining";
      // The launcher's SIGKILL clock starts with its SIGTERM, not a lease loss.
      this.stoppedAt ??= performance.now();
    }
    this.announceStop();
    this.logger.info("worker.stopping", {
      kind: stop.kind,
      reason: stop.reason,
    });
    // Tell the gateway now rather than at the next beat: a draining attempt
    // is handed no further input. A paused one has already released.
    if (stop.kind !== "lost" && stop.kind !== "paused") {
      this.heartbeat?.beatNow();
    }
    if (stop.kind === "lost") {
      this.announceAbandon();
      return;
    }
    // A drain lets the turn in flight finish and be finalized; only once that
    // budget is spent is it given up for the recovery path to retry.
    this.abandonsAt = performance.now() + this.options.timeouts.drainTimeoutMs;
    const timer = setTimeout(
      () => this.announceAbandon(),
      this.options.timeouts.drainTimeoutMs,
    );
    timer.unref?.();
  }

  /**
   * A failure that must show in the outcome even when a drain is already
   * under way: first-wins `stop` would report the session as cleanly drained
   * while events it owed were never stored.
   */
  private fail(reason: string): void {
    if (this.stopping === undefined) {
      this.stop({ kind: "failed", reason });
      return;
    }
    if (this.stopping.kind === "lost" || this.stopping.kind === "failed") {
      return;
    }
    this.stopping = { kind: "failed", reason };
    this.logger.error("worker.failed", { reason });
  }

  private lose(
    reason: string,
    error?: unknown,
    heartbeat?: Stop["heartbeat"],
  ): void {
    // A poll still in flight when the session was given back comes home to
    // a fence that is gone; that is the release, not a lease loss.
    if (this.released) return;
    if (this.stopping?.kind === "lost") return;
    // Committing the pause revokes this credential and moves the epoch on,
    // so either refusal while the release is unanswered is most likely that
    // commit, its answer lost: UNAUTHORIZED for a request that
    // came after it, STALE_EPOCH for one that authenticated before it and
    // waited on its fence. A double fault — the binding ended by a terminate
    // as the release went out — is reported paused too; the session's state
    // on the server is the record either way.
    if (this.showsPauseCommit(error)) {
      this.presumePaused(`The release went unanswered and then: ${reason}`);
      return;
    }
    this.stopping = undefined;
    this.stop({
      kind: "lost",
      reason,
      ...(heartbeat === undefined ? {} : { heartbeat }),
    });
    // Owner loss means no further durable writes from this attempt, so the
    // queued tail is dropped rather than retried against someone else's lease.
    this.publisher?.abandon(reason);
    this.pending?.cancelAll(
      "shutdown",
      "This worker no longer owns the session",
    );
    this.pending?.stop();
  }

  private showsPauseCommit(error: unknown): boolean {
    return (
      this.pauseReleasing !== undefined &&
      error instanceof WorkerGatewayRequestError &&
      (error.code === "UNAUTHORIZED" || error.code === "STALE_EPOCH")
    );
  }

  private presumePaused(reason: string): void {
    this.released = true;
    this.logger.warn("worker.pause.committed", {
      control_id: this.pauseReleasing ?? null,
      reason,
    });
    this.stopping = undefined;
    this.stop({ kind: "paused", reason: "Paused; the execution is released" });
  }

  /**
   * The claim, activated: the gateway has accepted one fenced call made with
   * the claim's credential, which moves the attempt out of `allocated`. From
   * then on the launch nonce opens nothing. The nonce stays readable in this
   * container's environ (PID 1 holds it too) by whatever the engine runs, so
   * nothing is written to disk and no child process starts before this
   * returns a claim.
   *
   * A refusal means a duplicate of the claim request landed late and rotated
   * the credential away: while the attempt is unstarted, claiming once more
   * returns the one that works. A second refusal ends the worker.
   */
  private async claimAndActivate(): Promise<
    { claim: BootstrapClaimResponse; lease: ClaimedLease } | WorkerRunSummary
  > {
    for (let reclaimed = false; ; reclaimed = true) {
      let claimed: Awaited<ReturnType<WorkerHost["claim"]>>;
      try {
        claimed = await this.claim();
      } catch (error) {
        // The first claim fails the way it always has. One made to recover
        // the credential is refused when the session moved on meanwhile.
        if (!reclaimed || !(error instanceof WorkerGatewayRequestError)) {
          throw error;
        }
        return this.unactivated("lease_lost", describe(error));
      }
      if (claimed === null) {
        // Claiming again was given up on a stop: the first claim's session
        // is left to its lease, as any claim this worker cannot use is.
        if (reclaimed) {
          return this.unactivated(
            "drained",
            this.stopping?.reason ?? "Stopped while claiming again",
          );
        }
        return {
          outcome: "unclaimed",
          reason:
            this.stopping?.reason ?? "No session was waiting for this worker",
          turns: [],
        };
      }
      const { claim } = claimed;
      this.claimValue = claim;
      this.workspaceEnforce =
        this.options.workspaceQuota?.enforce ??
        claim.workspace_enforce ??
        DEFAULT_WORKSPACE_ENFORCE;
      this.options.gateway.useCredential(claim.session_credential);
      this.options.objectStoreAccess?.useToken(claim.object_store.access.token);
      this.scopeValue = {
        session_id: claim.session_id,
        turn_id: null,
        attempt_id: claim.attempt_id,
        lease_epoch: claim.lease_epoch,
        execution_generation: claim.execution_generation,
        auth_revision: claim.auth_revision,
      };
      this.approvals.grants = [...(claim.grants ?? [])];
      // Only a server that sent `classifier_approval` parses the digest a
      // registration carries and hands it back on grants.
      this.approvals.policyDigest =
        claim.runtime_config.classifier_approval === true
          ? permissionPolicyDigest(claim.runtime_config)
          : undefined;
      this.checkpointRevision = claim.restore?.revision ?? null;
      this.logger.info("worker.claimed", {
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        restore_revision: claim.restore?.revision ?? null,
      });
      const activation = await this.activate(claimed);
      if (activation.kind === "accepted") {
        return { claim, lease: activation.lease };
      }
      if (
        activation.kind === "refused" &&
        !reclaimed &&
        this.stopping === undefined
      ) {
        this.logger.warn("worker.activation.reclaiming", {
          reason: activation.reason,
        });
        continue;
      }
      return this.unactivated(
        activation.kind === "abandoned"
          ? "drained"
          : activation.kind === "failed"
            ? "failed"
            : "lease_lost",
        activation.reason,
      );
    }
  }

  /**
   * One `starting` heartbeat under the claim's fence, answered. Unlike the
   * heartbeat loop's beats, which survive a refusal or a silence, this one
   * says which it was: startup goes on only after the gateway said yes.
   * An answer that never came is asked for again with the same credential,
   * never by claiming again: the beat that went unanswered may have landed,
   * and then the claim would be refused.
   *
   * A control the answer reports waiting is left to the heartbeat loop's
   * first beat, as it was before this call existed: read here it would be
   * acted on in the middle of startup.
   */
  private async activate(claimed: {
    claim: BootstrapClaimResponse;
    sentAt: number;
  }): Promise<
    | { kind: "accepted"; lease: ClaimedLease }
    | { kind: "refused" | "lost" | "abandoned" | "failed"; reason: string }
  > {
    const leaseEndsAt = claimed.sentAt + claimed.claim.lease_remaining_ms;
    const leaseOver = {
      kind: "lost",
      reason:
        "The claim's lease ran out before the gateway accepted this worker's first call",
    } as const;
    for (;;) {
      const sentAt = performance.now();
      if (sentAt >= leaseEndsAt) return leaseOver;
      try {
        // Waited for no longer than the lease the claim gave: an answer that
        // comes after it is for a session that may already be someone
        // else's, and must not start anything.
        const answered = this.untilStopGraceSpent(
          this.options.gateway.heartbeat({
            ...this.scope,
            attempt_state: "starting",
          }),
        );
        let leaseTimer: ReturnType<typeof setTimeout> | undefined;
        const expired = new Promise<typeof leaseOver>((resolve) => {
          leaseTimer = setTimeout(
            () => resolve(leaseOver),
            leaseEndsAt - sentAt,
          );
        });
        let answer: Awaited<typeof answered> | typeof leaseOver;
        try {
          answer = await Promise.race([answered, expired]);
        } finally {
          clearTimeout(leaseTimer);
        }
        if (answer !== undefined && "kind" in answer) {
          // Whatever the beat still answers is nobody's to act on.
          answered.catch(() => {});
          return leaseOver;
        }
        if (answer === undefined) {
          return {
            kind: "abandoned",
            reason:
              this.stopping?.reason ??
              "Stopped before the gateway accepted this worker's first call",
          };
        }
        // Read the clock, not the race: on a stalled event loop the answer
        // is handled before the timer that was due earlier.
        if (performance.now() >= leaseEndsAt) return leaseOver;
        // The lease an answer grants runs from when its request went out.
        if (sentAt + answer.lease_remaining_ms <= performance.now()) {
          return {
            kind: "lost",
            reason:
              "The gateway's answer to this worker's first call came after the lease it granted had run out",
          };
        }
        return {
          kind: "accepted",
          lease: { remainingMs: answer.lease_remaining_ms, sentAt },
        };
      } catch (error) {
        if (!(error instanceof WorkerGatewayRequestError)) throw error;
        if (isOwnershipLost(error)) {
          return {
            kind:
              error.code === "UNAUTHORIZED" || error.code === "STALE_EPOCH"
                ? "refused"
                : "lost",
            reason: describe(error),
          };
        }
        if (!isRetryable(error)) {
          return { kind: "failed", reason: describe(error) };
        }
        if (this.stopping !== undefined) {
          return { kind: "abandoned", reason: this.stopping.reason };
        }
        this.logger.warn("worker.activation.retry", {
          reason: describe(error),
        });
        await this.sleep(GATEWAY_RETRY_MS);
      }
    }
  }

  /** How a worker that never got past activation ends: nothing was started. */
  private unactivated(
    outcome: "drained" | "failed" | "lease_lost",
    reason: string,
  ): WorkerRunSummary {
    this.logger.error("worker.activation.not_accepted", { outcome, reason });
    return { outcome, reason, turns: [] };
  }

  /** The claim, with the monotonic instant the request that won it went out. */
  private async claim(): Promise<{
    claim: BootstrapClaimResponse;
    sentAt: number;
  } | null> {
    const deadline = performance.now() + this.options.timeouts.claimTimeoutMs;
    let retriedUnauthorized = false;
    for (;;) {
      if (this.stopping !== undefined) return null;
      const sentAt = performance.now();
      try {
        const claimed = await this.untilStopGraceSpent(
          this.options.gateway.bootstrapClaim({
            capabilities: WORKER_CAPABILITIES,
            execution_id: this.options.execution.id,
            execution_generation: this.options.execution.generation,
            credential: {
              kind: "launch_nonce",
              nonce: this.options.execution.bootstrapNonce,
            },
            ...(this.options.imageRuntime === undefined
              ? {}
              : {
                  image_runtime: {
                    engine: this.options.imageRuntime.engine,
                    sdk_version: this.options.imageRuntime.sdkVersion,
                    cli_version: this.options.imageRuntime.cliVersion,
                    profile_digest_scheme:
                      this.options.imageRuntime.profileDigestScheme,
                  },
                }),
          }),
        );
        if (claimed === undefined) {
          // Past this point the SIGKILL would take the release away anyway;
          // a claim that lands later is recovered when its lease lapses.
          this.logger.warn("worker.claim.abandoned", {
            reason: "The stop grace ran out before the gateway answered",
          });
          return null;
        }
        return { claim: claimed, sentAt };
      } catch (error) {
        if (!(error instanceof WorkerGatewayRequestError)) throw error;
        // Two claims racing leave one holding the revoked token; before this
        // attempt has used a credential, claiming again returns a working one.
        if (error.code === "UNAUTHORIZED" && !retriedUnauthorized) {
          retriedUnauthorized = true;
          continue;
        }
        // The session was waiting, but on an operator rather than a worker:
        // its turns have no checkpoint this worker could restore.
        // Nothing went wrong here, so the worker leaves as one with nothing
        // to claim does.
        if (error.code === "RECOVERY_REQUIRED") {
          this.logger.info("worker.claim.refused", { reason: error.message });
          return null;
        }
        // The session this launch was for was failed on the spot; there is
        // nothing to wait for and nothing for anyone to resolve.
        if (error.code === "CATALOG_MISMATCH") {
          this.logger.warn("worker.claim.catalog_mismatch", {
            reason: error.message,
          });
          return null;
        }
        if (!error.retryable) throw error;
        if (performance.now() >= deadline) {
          // Nothing was waiting for this worker: KEDA-style launchers must see
          // it leave rather than sit on a slot.
          if (error.code === "NOT_FOUND") return null;
          throw error;
        }
        await this.sleep(CLAIM_RETRY_MS);
      }
    }
  }

  private async turnLoop(run: AgentRun): Promise<void> {
    let lastInputAt = performance.now();
    while (this.stopping === undefined) {
      // Before asking for input, not after: a delivered input the engine is
      // never given would be left for recovery as if it might have run.
      if (!(await this.interruptSettled())) return;
      if (this.mirrorError !== undefined) {
        // The next turn would run on a transcript that can no longer be
        // checkpointed; the gateway blocks new turns once the heartbeat
        // records it, and this stops the one that could slip in before.
        this.stop({ kind: "drain", reason: this.mirrorError });
        return;
      }
      this.owedCapture.oweForOutput();
      // Between turns, the one safe boundary a pause waits for.
      if (this.pauseControl !== undefined) {
        // The release is refused while the last turn has no checkpoint.
        await this.owedCapture.captureOwed(run, "between_turns");
        if (this.stopping !== undefined || this.pauseControl === undefined) {
          continue;
        }
        if ((await this.commitPause(this.pauseControl)) !== "withdrawn") {
          return;
        }
        // The pause was cancelled: the same engine carries on, and the time
        // spent held is not idleness.
        lastInputAt = performance.now();
        continue;
      }
      // Not asked for: an input stays queued until the last turn's
      // checkpoint is durable, or the hold has run out.
      if (this.owedCapture.owed?.mode === "hold") {
        await this.owedCapture.retryHeld(run);
        continue;
      }
      // Not raced with a drain: an input the gateway hands over is this
      // attempt's to finish, and one dropped here stays open until the
      // reconciler decides it. The draining heartbeat `stop` sends makes the
      // gateway answer the poll empty, so waiting costs one poll interval.
      const next = await this.untilAbandoned(this.nextInput());
      if (next === undefined || next === null || this.ownerLost) return;
      // Pausing hands out no input; the idle clock must not end the attempt
      // before the pause is committed or refused.
      if (next.input === null && this.pauseControl !== undefined) continue;
      if (next.input === null) {
        // Nothing will come however long this waits: give the slot back now
        // rather than at the idle timeout.
        if (next.reason === "BUDGET_EXCEEDED" || next.draining === true) {
          // A drain asked for the slot captures as a signalled one does.
          await (next.reason === "BUDGET_EXCEEDED"
            ? this.owedCapture.captureOwedWhenQuiet(run, "before_idle_exit")
            : this.owedCapture.captureOwedAtOnce(run, "gateway"));
          if (this.stopping !== undefined) return;
        }
        if (next.reason === "BUDGET_EXCEEDED") {
          this.stop({
            kind: "idle",
            reason:
              "The session has spent its cost or token budget (BUDGET_EXCEEDED)",
          });
          return;
        }
        if (next.draining === true) {
          this.stop({
            kind: "idle",
            reason: "The gateway hands this attempt no more input",
          });
          return;
        }
        const idleFor = performance.now() - lastInputAt;
        if (idleFor >= this.options.timeouts.idleTimeoutMs) {
          const ready = await this.owedCapture.readyToIdleOut(
            run,
            idleFor - this.options.timeouts.idleTimeoutMs,
          );
          if (this.stopping !== undefined) return;
          if (ready === "uncovered") {
            // Tried again one idle timeout on, not on every poll: a capture
            // the workspace refuses costs a full read of it each time.
            lastInputAt = performance.now();
            continue;
          }
          if (ready === "wait") continue;
          this.stop({
            kind: "idle",
            reason: `No input for ${Math.round((performance.now() - lastInputAt) / 1000)}s`,
          });
          return;
        }
        await this.owedCapture.captureOwedWhenQuiet(run, "between_turns");
        continue;
      }
      this.owedCapture.idleGraceLogged = false;
      await this.runTurn(run, next.input);
      // Idle is counted from the end of the last turn, not its start: a turn
      // longer than the idle timeout must not end the worker on the next poll.
      lastInputAt = performance.now();
    }
  }

  private requestPause(control: ControlIntent): void {
    if (this.stopping !== undefined) return;
    if (this.pauseControl === control.control_id) return;
    this.pauseControl = control.control_id;
    this.logger.info("worker.pause.requested", {
      control_id: control.control_id,
      turn_id: this.turn?.closed === false ? this.turn.turnId : null,
    });
  }

  /**
   * The turn is finished and finalized with its checkpoint; asking the
   * coordinator to commit the pause is the release itself. Everything the
   * attempt owes goes out first, since nothing it writes lands afterwards.
   * A refusal for want of a safe checkpoint keeps the lease and the engine:
   * the session stays pausing and shows why, and the release is asked again
   * every heartbeat interval until it commits or something else stops this
   * attempt (terminate fences it, SIGTERM drains it). Once the pause is no
   * longer the open one — a resume cancelled it, or a newer pause
   * replaced it — the answer is REQUEST_STALE and the attempt goes back to
   * its input loop as if it had never been asked.
   */
  private async commitPause(
    controlId: string,
  ): Promise<"committed" | "withdrawn" | "ended"> {
    const flushed = await settledWithin(
      this.publisher?.idle() ?? Promise.resolve(),
      this.options.timeouts.requestTimeoutMs,
    );
    if (!flushed || this.ownerLost) return "ended";
    // Raced with the loss, as the release below is: a lost attempt's engine
    // is killed now, not once these requests give up.
    await this.untilAbandoned(
      this.pending?.flush(this.options.timeouts.requestTimeoutMs) ??
        Promise.resolve(),
    );
    if (this.ownerLost) return "ended";
    // A mirror error latched while flushing is already draining; the
    // shutdown releases only once the gateway has recorded it, which a pause
    // release would skip. One that lands during the release request itself
    // may go unrecorded, and costs nothing: the turn's checkpoint pinned only
    // writes that had already settled, so the failed batch came after it,
    // and a resume starts from that checkpoint rather than this engine.
    if (this.mirrorError !== undefined) return "ended";
    let held = false;
    for (;;) {
      try {
        this.pauseReleasing = controlId;
        let unanswered = false;
        const response = await this.untilAbandoned(
          this.withRetry(() =>
            this.releaseCarrying({
              ...this.scope,
              turn_id: null,
              reason: "pause",
              pause_control_id: controlId,
            })
              // Judged per try, so an answer that lands after the loop has
              // stopped waiting still settles whether the pause committed.
              .then((response) => {
                if (!response.released && !unanswered) {
                  this.pauseReleasing = undefined;
                }
                return response;
              })
              .catch((error: unknown) => {
                if (isRetryable(error)) {
                  unanswered = true;
                } else if (!unanswered || !isOwnershipLost(error)) {
                  // A refusal before any try went unanswered, or one only a
                  // live binding gets: the release did not commit.
                  this.pauseReleasing = undefined;
                }
                throw error;
              }),
          ),
        );
        if (response === undefined) return "ended";
        // Already read as committed from a refusal elsewhere; a retry that
        // answers after that changes nothing.
        if (this.released) return "committed";
        if (!response.released) {
          // Only a superseded epoch answers so, and after a try that went
          // unanswered, that try is most likely what superseded it.
          if (unanswered) {
            this.presumePaused(
              "The release went unanswered and its retry found the epoch moved on",
            );
            return "committed";
          }
          this.lose("The pause release found the binding already superseded");
          return "ended";
        }
        this.released = true;
        this.logger.info("worker.pause.committed", { control_id: controlId });
        this.stop({
          kind: "paused",
          reason: "Paused; the execution is released",
        });
        return "committed";
      } catch (error) {
        if (this.ownerLost || this.released) return "ended";
        // Given up on by a stop with its outcome unknown: the stop decides
        // how this attempt ends, and a later refusal can still show the
        // release committed.
        if (isRetryable(error)) return "ended";
        const code =
          error instanceof WorkerGatewayRequestError ? error.code : null;
        if (code === "REQUEST_STALE") {
          // A newer pause the poll has since delivered is kept.
          if (this.pauseControl === controlId) this.pauseControl = undefined;
          this.logger.info("worker.pause.withdrawn", {
            control_id: controlId,
          });
          return "withdrawn";
        }
        if (code !== "CHECKPOINT_UNAVAILABLE") throw error;
        if (!held) {
          held = true;
          this.logger.warn("worker.pause.blocked", {
            control_id: controlId,
            reason: describe(error),
          });
        }
        await this.untilStopped(
          this.sleep(this.options.timeouts.heartbeatIntervalMs),
        );
        if (this.stopping !== undefined) return "ended";
      }
    }
  }

  /**
   * The server may have handed a turn over on a poll whose answer was lost,
   * so retrying is bounded: past the budget the worker fails and releases,
   * and the gateway closes that turn as unknown once the execution is gone.
   * A poll that answers after the budget is not used — its turn is the same
   * one, already given up.
   */
  private async nextInput(): Promise<NextInputResponse | null> {
    let budget: ReturnType<WorkerHost["stageBudget"]> | undefined;
    let expire: () => void = () => {};
    const expired = new Promise<undefined>((resolve) => {
      expire = () => resolve(undefined);
    });
    const poll = () =>
      this.options.gateway
        .nextInput({
          ...this.scope,
          wait_ms: this.options.timeouts.nextInputWaitMs,
        })
        .catch((error: unknown) => {
          if (budget === undefined && isRetryable(error)) {
            budget = this.stageBudget(
              "Retrying nextInput",
              this.options.timeouts.nextInputRetryTimeoutMs,
            );
            budget.expired.then(expire);
          }
          throw error;
        });
    const polling = this.withRetry(
      poll,
      () => budget?.hasExpired() === true || this.stopping !== undefined,
    );
    polling.catch(() => {});
    try {
      const answer = await Promise.race([polling, expired]);
      if (answer === undefined || budget?.hasExpired() === true) return null;
      return answer;
    } catch (error) {
      // Once winding down, a failed poll only means there is nothing more to
      // run; losing the lease is still a loss.
      if (this.stopping !== undefined && !isOwnershipLost(error)) return null;
      throw error;
    } finally {
      budget?.disarm();
    }
  }

  private async runTurn(
    run: AgentRun,
    input: {
      input_id: string;
      message: string;
      turn_id: string;
      co_author?: { name: string; email: string } | null | undefined;
      trace_context?: string | undefined;
      content_mode?: "full" | "metadata" | undefined;
      memory_access?: MemoryAccess | undefined;
      stall_after_sec?: number | undefined;
    },
  ): Promise<void> {
    // Delivered while the engine was already gone, or to an attempt whose
    // lease is gone: either way nothing may run it here, so it is left open
    // for the reconciler. A drain still runs it: that attempt owns it —
    // unless the mirror lost a batch, as when the gateway answered the poll
    // before the draining beat: no checkpoint could cover what it did.
    if (
      this.stopKind === "failed" ||
      this.stopKind === "lost" ||
      this.mirrorError !== undefined
    ) {
      return;
    }
    const claim = this.claimValue;
    if (
      claim?.git !== undefined &&
      this.options.gitTrailers !== undefined &&
      (input.co_author !== undefined || this.turnCoAuthorWritten)
    ) {
      // An input without the field goes back to the claim's own value, so a
      // turn from an older control host never inherits the previous turn's.
      const coAuthor =
        input.co_author === undefined ? claim.git.co_author : input.co_author;
      try {
        await this.options.gitTrailers({
          ...claim,
          git: { ...claim.git, co_author: coAuthor },
        });
      } catch (error) {
        const reason = describe(error);
        this.logger.warn("worker.git_trailers.turn_not_started", {
          turn_id: input.turn_id,
          reason,
        });
        // Left open, and this attempt stops: the same input would otherwise
        // be handed back on every poll while the lease is kept.
        this.fail(`The trailer files could not be written: ${reason}`);
        return;
      }
      this.turnCoAuthorWritten = input.co_author !== undefined;
      if (input.co_author !== undefined) {
        noteTurnCoAuthor(claim, input.co_author);
      }
    }
    // An input that says nothing of it comes from an older control host: the
    // folder stays closed. A turn without memory whose folder cannot be taken
    // out is not started, as with the trailer files; any other runs anyway.
    if (this.startup.memoryDirectory !== undefined) {
      try {
        this.options.memory?.turnStarts(input.memory_access);
      } catch (error) {
        const off = input.memory_access === "off";
        const at = { turn_id: input.turn_id, reason: describe(error) };
        const event = off ? "not_cleared" : "not_opened";
        this.logger.warn(`worker.memory.${event}`, at);
        if (off) return this.fail(`The memory folder stayed: ${at.reason}`);
      }
    }
    this.scope.turn_id = input.turn_id;
    // The same input must carry the same uuid on every delivery: that is what
    // lets the engine deduplicate a turn it already saw after a crash.
    const uuid = inputUuid(
      this.scope.session_id,
      input.turn_id,
      input.input_id,
    );
    const turn = this.beginTurn(input.turn_id, uuid);
    turn.stallAfterSec = input.stall_after_sec;
    const telemetry = claim?.telemetry;
    if (this.tracing !== undefined && telemetry?.enabled === true) {
      turn.spans = this.tracing.emitter.beginTurn(
        {
          turnId: input.turn_id,
          message: input.message,
          traceContext: input.trace_context,
          checkpointRevision: this.checkpointRevision,
        },
        {
          mode: input.content_mode ?? telemetry.content_mode,
          maxBytes: telemetry.content_max_bytes,
        },
      );
    }
    this.logger.info("worker.turn.started", {
      turn_id: input.turn_id,
      input_id: input.input_id,
    });
    // Watched from before the send: an interrupt that comes while the input
    // is still being checked ends the turn before anything goes out.
    this.pending?.watch(true);
    // Armed before the delivery check, so a check that hangs spends the same
    // budget as an engine that does.
    this.armDeadline(run, turn);
    let unwatch: (() => void) | undefined;
    let settledAs: Settlement | undefined;
    try {
      // Asked before the slow stages, so an interrupt, a pause or the
      // deadline arriving during them already knows nothing was sent.
      const checking = this.checkInput(run, turn);
      checking.catch(() => {});
      unwatch = await this.armQuota(run, turn);
      const unsaid = {
        paths: [
          ...new Set([
            ...(this.startup.earlierDropped?.paths ?? []),
            ...this.turnDropped,
          ]),
        ],
        more: this.startup.earlierDropped?.more ?? 0,
      };
      const lines = [
        this.startup.unrestoredLine,
        this.unmergedLine,
        droppedInputLine(unsaid.paths, unsaid.more),
        this.startup.memoryDirectory === undefined
          ? undefined
          : this.options.memory?.folderNotice(),
      ].filter((line) => line !== undefined);
      await this.deliver(
        run,
        turn,
        [...lines, input.message].join("\n\n"),
        checking,
      );
      if (turn.sent) {
        this.options.memory?.noticeSent();
        this.startup.unrestoredLine = undefined;
        this.unmergedLine = undefined;
        this.startup.earlierDropped = undefined;
        this.earlierUnsent = false;
        this.turnDropped = [];
      } else if (unsaid.paths.length > 0 || unsaid.more > 0) {
        // The turn ends without the engine having seen them, and its
        // finalize drops the server's copy: they stay for the next turn, and
        // for the release when this attempt ends first.
        this.startup.earlierDropped = unsaid;
        this.earlierUnsent = true;
        this.turnDropped = [];
      }
      // The engine's terminal ends the turn; the deadline ends one it never
      // answers, which heartbeats alone would otherwise keep leased forever.
      const settlement = await Promise.race([
        turn.settled,
        this.abandoned.then(() => undefined),
      ]);
      try {
        settledAs = settlement;
        // Owner loss forbids every further durable write, including this one.
        if (settlement === undefined || this.ownerLost) return;
        if (settlement.status === "outcome_unknown") {
          // The session is recovery's to decide now (the gateway holds the
          // input back as recovery_required); stopping first also bounds
          // the finalize below by the drain budget.
          this.stop({
            kind: "drain",
            reason: `Turn ${input.turn_id} needs a recovery decision`,
          });
        }
        await this.finalizeTurn(run, input.turn_id, settlement);
      } finally {
        // Whatever the engine said after the terminal goes out now, as session
        // events, whether or not the turn made it to a finalize.
        this.publisher?.release();
      }
    } finally {
      unwatch?.();
      clearTurnTimers(turn);
      await this.settleMemory(turn.turnId, input.memory_access);
      // After the checkpoint and the finalize, so `werft.checkpoint` is inside
      // the root; sending starts at once and waits for nobody.
      turn.spans.end({
        status: settledAs?.status ?? "outcome_unknown",
        reason: settledAs?.reason ?? null,
        usage: settledAs?.usage,
      });
      this.tracing?.flush();
    }
  }

  /**
   * After the finalize, so that only a turn the control host took as this
   * attempt's hands anything in, and a harvest that fails or hangs changes
   * nothing of the turn's outcome. A turn that may not write the folder,
   * ended some other way, or whose harvest was not answered, leaves the
   * folder as it last stood: what it wrote is not carried into a later
   * turn, which would hand it in as its own.
   */
  private async settleMemory(
    turnId: string,
    access: MemoryAccess | undefined,
  ): Promise<void> {
    const memory = this.options.memory;
    if (this.startup.memoryDirectory === undefined || memory === undefined)
      return;
    const finalized = this.turns.at(-1);
    if (
      access === "read_write" &&
      finalized?.turnId === turnId &&
      harvestsTurn(finalized) &&
      !this.ownerLost
    ) {
      const deadline =
        performance.now() +
        (this.options.timeouts.memoryHarvestMs ?? MEMORY_HARVEST_BUDGET_MS);
      const asking = this.withRetry(
        () => memory.harvest({ ...this.scope, turn_id: turnId }),
        () => this.stopping !== undefined || performance.now() >= deadline,
      );
      try {
        const harvested = await this.untilAbandonedBy(asking, deadline);
        if (harvested !== undefined) {
          const { notice, ...counts } = harvested;
          // Only this attempt's next turn is told: an attempt that ends
          // first hands the merged folder to the one after it, untold.
          this.unmergedLine = notice;
          this.logger.info("worker.memory.harvested", {
            turn_id: turnId,
            ...counts,
            unmerged: notice !== undefined,
          });
          return;
        }
        // Still out: whatever it comes to, the folder no longer waits on it.
        asking.catch(() => {});
        this.logger.warn("worker.memory.not_harvested", {
          turn_id: turnId,
          reason: "No answer within the harvest's budget",
        });
      } catch (error) {
        this.logger.warn("worker.memory.not_harvested", {
          turn_id: turnId,
          reason: describe(error),
        });
      }
    }
    try {
      const dropped = memory.turnEnded();
      // A read-only turn's changes are dropped by design: it is not told.
      if (access === "read_write") this.turnDropped = dropped;
    } catch (error) {
      this.logger.warn("worker.memory.not_restored", {
        turn_id: turnId,
        reason: describe(error),
      });
    }
  }

  /**
   * Sends the input unless the engine session already holds its uuid. Such a
   * send is deduplicated and never answered; regenerating the uuid
   * would make it a new turn and redo whatever the first delivery did. The
   * transcript the run resumed from is what says so, and when it holds the
   * input its outcome is unknown: it was recorded, not proven finished.
   */
  private checkInput(run: AgentRun, turn: Turn): Promise<boolean | undefined> {
    const check = run.holdsInput(turn.uuid).catch((error: unknown) => {
      // Past the deadline the timeout owns the terminal; a check failing
      // now must not unwind the turn before it is finalized.
      if (turn.timedOut || turn.limit !== undefined) return undefined;
      throw error;
    });
    // Raced with the turn too: the deadline has to end a check that hangs.
    return Promise.race([
      this.untilAbandoned(check),
      turn.settled.then(() => undefined),
    ]).then((held) => {
      if (held === false) turn.fresh = true;
      return held;
    });
  }

  /**
   * The end of a turn whose input never went to the engine, when the deadline,
   * an interrupt or a pause has come for it: nothing ran, so the turn ends as
   * it would had the engine answered at once, and the session keeps going.
   */
  private endUnsent(turn: Turn): boolean {
    if (turn.sent || turn.closed || !turn.fresh) return false;
    if (turn.timedOut) {
      this.settleTurn({
        status: "failed",
        reason: TURN_TIMEOUT_BEFORE_INPUT_REASON,
        result: null,
        usage: null,
      });
      return true;
    }
    if (!turn.interrupting) return false;
    this.settleTurn({
      status: "interrupted",
      reason: TURN_INTERRUPTED_BEFORE_INPUT_REASON,
      result: null,
      usage: null,
    });
    return true;
  }

  private async deliver(
    run: AgentRun,
    turn: Turn,
    message: string,
    checking: Promise<boolean | undefined>,
  ) {
    const held = await checking;
    // The check awaited: the deadline, the lease or the engine may be gone.
    if (held === undefined || turn.closed || turn.limit !== undefined) return;
    // Past the deadline nothing is sent, even with the terminal still to
    // come: the interrupt has already been asked for and would miss it.
    if (this.endUnsent(turn) || turn.timedOut) return;
    if (this.stopKind === "failed" || this.stopKind === "lost") return;
    if (held) {
      this.logger.warn("worker.turn.already_consumed", {
        turn_id: turn.turnId,
      });
      this.settleTurn(unknownOutcome("input_already_consumed"));
      return;
    }
    run.send({ message, uuid: turn.uuid });
    turn.sent = true;
    this.armStall(run, turn);
  }

  /**
   * A turn the engine has when its time comes is not ended: it stops before
   * its next tool and a turn of its own carries it on (boundary-stop.ts).
   * One whose input never went out is interrupted, and the worker winds
   * down: an engine that answers within the grace ends the turn `failed`,
   * one that does not leaves it `outcome_unknown` for recovery, because the
   * interrupt proves nothing about what the engine did.
   */
  private armDeadline(run: AgentRun, turn: Turn): void {
    const budget = this.options.timeouts.maxTurnMs;
    const expire = () => {
      // An interrupt already has its own, shorter grace; the deadline taking
      // over would turn its `interrupted` into a timeout failure.
      // Nor one the engine already ended, whose control is being asked.
      if (
        turn.closed ||
        turn.interrupting ||
        turn.askingForStop === true ||
        this.ownerLost
      )
        return;
      // The engine has the turn: nothing is cut and no request of it is
      // cancelled. A tool running now runs to its end, and a turn waiting on
      // a person keeps waiting; the stop is judged before each later tool.
      if (turn.sent)
        return this.approvals.boundaryGate(run).stand(LONG_RUN_STOP_REASON);
      turn.timedOut = true;
      const reason = `Turn ${turn.turnId} ran past its ${budget / 1000}s budget`;
      this.logger.warn("worker.turn.timeout", {
        turn_id: turn.turnId,
        max_turn_ms: budget,
      });
      // Nothing was sent: the engine is idle and healthy, so there is nothing
      // to interrupt or wind down, and a pause waiting on this turn goes on.
      if (this.endUnsent(turn)) {
        this.pending?.cancelAll("interrupt", "The turn ran out of time");
        return;
      }
      this.stop({ kind: "drain", reason });
      this.pending?.cancelAll("interrupt", "The turn ran out of time");
      run.interrupt().catch((error) => {
        this.logger.warn("worker.interrupt.failed", {
          reason: describe(error),
        });
      });
      // Never more than half of what is left of the drain, which may have
      // begun well before the deadline: were the drain to give the turn up
      // first, it would end with no terminal at all.
      const left =
        (this.abandonsAt ?? Number.POSITIVE_INFINITY) - performance.now();
      const grace = Math.min(this.interruptGraceMs(), left / 2);
      const unanswered = `${reason}, and the engine did not answer the interrupt`;
      if (grace <= 0) {
        this.closeUnanswered(turn, unanswered);
        return;
      }
      turn.timers.push(
        setTimeout(() => this.closeUnanswered(turn, unanswered), grace),
      );
    };
    turn.timers.push(setTimeout(expire, budget));
  }

  private async armQuota(
    run: AgentRun,
    turn: Turn,
  ): Promise<(() => void) | undefined> {
    const monitoring = this.options.workspaceQuota;
    if (monitoring === undefined || this.workspaceEnforce === "off") return;
    const baseline =
      this.workspaceEnforce === "fail"
        ? await Promise.race([
            monitoring.observer.measureNow(),
            turn.settled.then(() => undefined),
            this.abandoned.then(() => undefined),
          ])
        : undefined;
    if (turn.closed || this.ownerLost) return;
    const quota = new WorkspaceQuota(monitoring.limits, baseline);
    return monitoring.observer.watch((usage, mode) => {
      if (
        this.turn !== turn ||
        turn.closed ||
        turn.interrupting ||
        turn.askingForStop === true ||
        turn.timedOut ||
        turn.limit !== undefined ||
        this.ownerLost
      )
        return;
      const exceeded =
        this.workspaceEnforce === "fail"
          ? quota.exceeded(usage, mode)
          : (["bytes", "inodes"] as const).some(
              (axis) =>
                mode[axis] !== "hard" && usage[axis] > monitoring.limits[axis],
            );
      if (!exceeded) return;
      this.logger.warn("worker.turn.workspace_quota_exceeded", {
        turn_id: turn.turnId,
        bytes: usage.bytes,
        inodes: usage.inodes,
        enforce: this.workspaceEnforce,
        metric: "workspace_quota_exceeded_total",
        value: 1,
      });
      if (this.workspaceEnforce !== "fail") return;
      this.cutAtLimit(run, turn, TURN_WORKSPACE_QUOTA_EXCEEDED_REASON);
    });
  }

  /**
   * Counts the turn's tool calls by id, so a call the engine names twice is
   * one; the call past the limit cuts the turn.
   */
  private countToolCall(run: AgentRun, turn: Turn, toolCallId: string): void {
    if (
      turn.limit !== undefined ||
      turn.interrupting ||
      turn.timedOut ||
      this.ownerLost
    )
      return;
    turn.toolCalls.add(toolCallId);
    if (turn.toolCalls.size <= this.maxTurnToolCalls) return;
    this.logger.warn("worker.turn.tool_call_limit", {
      turn_id: turn.turnId,
      max_turn_tool_calls: this.maxTurnToolCalls,
      metric: "turn_tool_call_limit_total",
      value: 1,
    });
    this.cutAtLimit(run, turn, TURN_TOOL_CALL_LIMIT_REASON);
  }

  /**
   * Armed once the input reached the engine: before that the turn's time
   * limit alone covers it. Every engine event of the turn starts the clock
   * over (pump); a turn something else already ends is left to that.
   */
  private armStall(run: AgentRun, turn: Turn): void {
    const afterSec = turn.stallAfterSec;
    if (afterSec === undefined) return;
    turn.stall = watchStall({
      afterMs: afterSec * 1000,
      waiting: () => (this.pending?.outstanding ?? 0) > 0,
      onStall: () => {
        if (
          this.turn !== turn ||
          turn.closed ||
          turn.interrupting ||
          turn.askingForStop === true ||
          turn.timedOut ||
          turn.limit !== undefined ||
          this.ownerLost
        )
          return;
        this.logger.warn("worker.turn.stalled", {
          turn_id: turn.turnId,
          stall_after_sec: afterSec,
          metric: "turn_stalled_total",
          value: 1,
        });
        this.cutAtLimit(run, turn, TURN_STALLED_REASON);
      },
    });
  }

  /**
   * Interrupts the turn at a limit the worker keeps; its terminal then fails
   * with the limit's reason (limitTerminal). The session stays: only this
   * turn ends. An engine that does not settle within the grace leaves the
   * turn unknown, as after any interrupt it never answered.
   */
  private cutAtLimit(run: AgentRun, turn: Turn, limit: TurnLimit): void {
    turn.limit = limit;
    turn.interruptDeadline = performance.now() + this.interruptGraceMs();
    this.pending?.cancelAll("interrupt", LIMIT_CUTS[limit].pending);
    this.sendInterrupt(run, turn);
    turn.timers.push(
      setTimeout(() => {
        if (
          this.turn !== turn ||
          turn.closed ||
          turn.interrupting ||
          turn.timedOut ||
          this.ownerLost
        )
          return;
        this.fail(LIMIT_CUTS[limit].unanswered);
        this.settleTurn(unknownOutcome(LIMIT_CUTS[limit].unknown));
      }, this.interruptGraceMs()),
    );
  }

  /** A timed-out turn the engine gave no terminal for: unknown, and the engine is not trusted again. */
  private closeUnanswered(turn: Turn, reason: string): void {
    if (turn.closed) return;
    this.fail(reason);
    this.settleTurn(unknownOutcome("turn_timeout"));
  }

  private async finalizeTurn(
    run: AgentRun,
    turnId: string,
    reported: Settlement,
  ): Promise<void> {
    const interruptTurn =
      this.turn?.turnId === turnId && this.turn.interrupting
        ? this.turn
        : undefined;
    const parking = interruptTurn?.parking;
    const phases = this.turn?.turnId === turnId ? this.turn.phases : undefined;
    phases?.ending();
    this.approvals.endApprovalCheckpoints();
    // Parked only when the cut is what ended it; a turn that got to its
    // own end first keeps that end, and what it held is settled after all.
    const parked = parking !== undefined && reported.status === "interrupted";
    if (parking !== undefined && !parked) this.pending?.unpark();
    // Likewise stopped at a boundary only when that cut is what ended it.
    const ask = interruptTurn?.boundaryStop;
    const stopped = ask?.cut === true && reported.status === "interrupted";
    const settlement: Settlement = parked
      ? { ...reported, reason: TURN_INPUT_WAIT_PARKED_REASON }
      : stopped
        ? { ...reported, reason: stoppedTurnReason(ask.reason) }
        : reported;
    // The event tail has to be durable before the turn is declared over: a
    // finalize that overtakes its own events publishes a closed turn whose
    // stream is still arriving. Both waits end with the drain budget, so a
    // gateway that keeps failing cannot hold the process past it.
    const flushed = await this.untilAbandoned(
      (this.publisher?.idle() ?? Promise.resolve()).then(() => true),
    );
    if (flushed === undefined || this.ownerLost) return;
    // Where settleTurn cut the stream; idle() has made all of it durable.
    const finalSourceSequence = this.publisher?.hold() ?? 0;
    const interrupted = settlement.status === "interrupted";
    let captured: Captured | undefined;
    let checkpointSpan: CheckpointSpan | undefined;
    // What may still commit this turn's checkpoint. The lease is released
    // only once it has answered: untilAbandoned stops waiting for a request,
    // it does not stop the request, and a pointer CAS that lands after
    // writers were let back in would commit a capture they have changed.
    let outstanding: Promise<unknown> | undefined;
    // Set once any finalize attempt fails without an answer that decides it
    // (no answer, a 5xx): that request may still commit, whatever a later
    // retry is told, until one succeeds and the idempotent key settles both.
    let undecided = false;
    let refusedAtFinalize = false;
    let captureStageFinished = false;
    const finishInterruptCapture = (fields: Record<string, unknown>): void => {
      if (interruptTurn === undefined || captureStageFinished) return;
      captureStageFinished = true;
      this.logInterruptStage(interruptTurn, "capture_finished", fields);
    };
    try {
      let checkpoint: CheckpointRef | null = null;
      if (settlement.synthetic !== true) {
        if (interruptTurn !== undefined) {
          this.logInterruptStage(interruptTurn, "capture_started");
        }
        const span = (
          this.turn?.turnId === turnId ? this.turn.spans : NO_TURN_SPANS
        ).beginCheckpoint();
        checkpointSpan = span;
        const rawCapturing = this.owedCapture
          .capture(
            run,
            parked ? { pendingApprovals: parking.approvals } : undefined,
          )
          .catch((error: unknown) => {
            span.fail(describe(error));
            throw error;
          });
        const capturing =
          interruptTurn === undefined
            ? rawCapturing
            : rawCapturing.then(
                (result) => {
                  finishInterruptCapture({
                    checkpoint_available: result.ref !== null,
                    outcome: "completed",
                  });
                  return result;
                },
                (error: unknown) => {
                  finishInterruptCapture({
                    outcome: "failed",
                    reason: describe(error),
                  });
                  throw error;
                },
              );
        outstanding = capturing;
        // The heartbeat keeps the lease while a capture runs, so one that
        // never returns needs a bound of its own. It moves the workspace out
        // as the startup moved it in, and gets the same budget; a knob of its
        // own waits until the two need different bounds.
        const budget = interrupted
          ? undefined
          : this.stageBudget(
              "Checkpointing the turn",
              this.options.timeouts.startupTimeoutMs,
            );
        try {
          captured = await this.untilAbandoned(
            // Someone is waiting on an interrupt's receipt: a capture that
            // fails or hangs gives it an unknown outcome (below) instead of
            // none. Any other turn fails the worker, and its budget above
            // starts the drain that ends the wait.
            interrupted
              ? this.withinCaptureBudget(
                  capturing,
                  turnId,
                  interruptTurn,
                  finishInterruptCapture,
                )
              : capturing,
          );
        } finally {
          budget?.disarm();
        }
        if (captured === undefined) {
          checkpointSpan?.fail("The checkpoint was abandoned");
          finishInterruptCapture({ outcome: "abandoned" });
          capturing.then(
            ({ lease }) => lease?.release(),
            () => {},
          );
          return;
        }
        checkpoint = captured.ref;
      }
      if (this.ownerLost) return;
      // A turn is `interrupted` only when the engine's terminal comes
      // with a checkpoint consistent with it; without one nobody can say what
      // the transcript holds, and the turn goes to recovery instead.
      // A turn that ended before its input went out, whichever way it did.
      const unsent =
        settlement.reason === TURN_INTERRUPTED_BEFORE_INPUT_REASON ||
        settlement.reason === TURN_TIMEOUT_BEFORE_INPUT_REASON;
      const unconfirmed: Settlement = {
        ...settlement,
        status: "outcome_unknown",
        reason: interrupted
          ? "interrupt_checkpoint_unavailable"
          : "turn_timeout",
      };
      // The session goes to recovery with it, as runTurn arranges for an
      // unknown the engine reported itself.
      const unconfirm = (): Settlement => {
        this.stop({
          kind: "drain",
          reason: `Turn ${turnId} needs a recovery decision`,
        });
        return unconfirmed;
      };
      // A turn that ended before its input went out has nothing for a
      // checkpoint to be consistent with: the engine never had it.
      const beforeInput =
        settlement.reason === TURN_INTERRUPTED_BEFORE_INPUT_REASON;
      // Nor does a turn stopped at a boundary whose capture failed: this
      // worker keeps the engine, and carries the turn on in the next one.
      let terminal: Settlement =
        interrupted && checkpoint === null && !beforeInput && !stopped
          ? unconfirm()
          : settlement;
      // Taken once: a retry has to send the very body the first try did.
      const phasesMs = phases?.report();
      const finalize = (outcome: Settlement, ref: CheckpointRef | null) => {
        if (interruptTurn !== undefined) {
          this.logInterruptStage(interruptTurn, "finalize_started", {
            checkpoint_present: ref !== null,
            terminal_status: outcome.status,
          });
        }
        const finalizing = this.withRetry(
          () =>
            this.options.gateway
              .finalize({
                ...this.scope,
                turn_id: turnId,
                finalize_key: `${this.scope.attempt_id}:${turnId}`,
                final_source_sequence: finalSourceSequence,
                terminal: {
                  status: outcome.status,
                  reason: outcome.reason,
                  result: outcome.result ?? null,
                  usage: outcome.usage ?? null,
                  context: outcome.context ?? null,
                  ...(phasesMs === undefined ? {} : { phases_ms: phasesMs }),
                  cost_usd:
                    outcome.costUsd === undefined
                      ? null
                      : Math.min(outcome.costUsd, MAX_TURN_COST_USD),
                },
                checkpoint: ref,
              })
              .catch((error: unknown) => {
                // Only a request carrying the checkpoint can commit it.
                if (ref !== null && isRetryable(error)) undecided = true;
                throw error;
              }),
          () => this.abandonedNow,
        );
        outstanding = finalizing;
        return this.untilAbandoned(finalizing).then(
          (result) => {
            if (interruptTurn !== undefined) {
              this.logInterruptStage(interruptTurn, "finalize_finished", {
                checkpoint_present: ref !== null,
                outcome: result === undefined ? "abandoned" : "succeeded",
                terminal_status: outcome.status,
              });
            }
            return result;
          },
          (error: unknown) => {
            if (interruptTurn !== undefined) {
              this.logInterruptStage(interruptTurn, "finalize_finished", {
                checkpoint_present: ref !== null,
                outcome: "failed",
                reason: describe(error),
                terminal_status: outcome.status,
              });
            }
            throw error;
          },
        );
      };
      let finalized: Awaited<ReturnType<typeof finalize>>;
      const finalizeStarted = performance.now();
      try {
        finalized = await finalize(
          terminal,
          terminal === settlement ? checkpoint : null,
        ).catch((error: unknown) => {
          // A control host from before such turns ended `interrupted`
          // without a checkpoint refuses one, and a current one refuses a
          // turn that wrote events; the turn is then the unknown it always
          // was.
          if (
            terminal !== settlement ||
            checkpoint !== null ||
            !unsent ||
            !(error instanceof WorkerGatewayRequestError) ||
            error.code !== "CHECKPOINT_UNAVAILABLE"
          ) {
            throw error;
          }
          terminal = unconfirm();
          return finalize(terminal, null);
        });
      } catch (error) {
        // The gateway refused the manifest itself (only verification answers
        // CHECKPOINT_UNAVAILABLE to a finalize that carries one), so that
        // request committed nothing and the same key may carry another body.
        if (
          terminal !== settlement ||
          checkpoint === null ||
          !(error instanceof WorkerGatewayRequestError) ||
          error.code !== "CHECKPOINT_UNAVAILABLE"
        ) {
          throw error;
        }
        // Any other turn is recorded without the checkpoint, as it would have
        // been had the publish failed here — but only when no earlier attempt
        // is still out that might commit it under the first body.
        if (undecided) throw error;
        checkpointSpan?.fail(describe(error));
        this.logger.warn("worker.checkpoint.failed", {
          stage: "finalize",
          reason: describe(error),
          revision: checkpoint.revision,
          manifest_ref: checkpoint.manifest_ref,
          turn_id: turnId,
        });
        // Nothing can commit the capture any more; the fallback carries no
        // checkpoint to wait on.
        captured?.lease?.release();
        refusedAtFinalize = true;
        await this.checkpoints.finalizeRefused?.(describe(error), {
          ...this.scope,
        });
        // An interrupted turn is `interrupted` only with its checkpoint.
        terminal =
          (interrupted && !stopped) || unsent ? unconfirm() : settlement;
        finalized = await finalize(terminal, null);
      }
      if (finalized === undefined) return;
      outstanding = undefined;
      if (terminal === settlement && checkpoint !== null) {
        this.checkpointRevision = checkpoint.revision;
      }
      this.owedCapture.lastFinalizedTurnId = turnId;
      this.owedCapture.owed = this.owedCapture.owedAfter(
        turnId,
        terminal.status,
        terminal === settlement && checkpoint !== null && !refusedAtFinalize,
        refusedAtFinalize
          ? { reason: "publish_failed", infrastructure: false }
          : (captured?.refusal ?? (captured?.failed ? "failed" : undefined)),
      );
      this.approvals.dropGrants(turnId);
      this.turns.push({
        turnId,
        status: terminal.status,
        reason: terminal.reason,
      });
      this.logger.info("worker.turn.finalized", {
        turn_id: turnId,
        status: terminal.status,
        // The control plane's verification of the checkpoint, retries included.
        finalize_ms: Math.round(performance.now() - finalizeStarted),
      });
      this.turn = undefined;
      this.scope.turn_id = null;
    } finally {
      checkpointSpan?.end();
      const lease = captured?.lease;
      if (lease != null) {
        if (outstanding === undefined) lease.release();
        else
          outstanding.then(
            () => lease.release(),
            // Only a refusal of a request that was the only one out decides
            // the CAS; otherwise the run ends with the lease still held
            // rather than let a writer in ahead of a commit that may yet land.
            () => {
              if (!undecided) lease.release();
            },
          );
      }
    }
  }
  private beginTurn(turnId: string, uuid: string): Turn {
    let settle: (settlement: Settlement | Promise<Settlement>) => void =
      () => {};
    const settled = new Promise<Settlement>((resolve) => {
      settle = resolve;
    });
    const turn: Turn = {
      closed: false,
      cut: false,
      entered: false,
      interrupting: false,
      sent: false,
      fresh: false,
      settled,
      settle,
      timedOut: false,
      toolCalls: new Set(),
      timers: [],
      turnId,
      uuid,
      spans: NO_TURN_SPANS,
      phases: new TurnPhases(),
    };
    this.turn = turn;
    return turn;
  }

  private settleTurn(settlement: Settlement): void {
    const turn = this.turn;
    if (turn === undefined) return;
    this.closeTurn(turn);
    this.cutTurn(turn, settlement);
  }

  /**
   * The stream is cut here, at the terminal frame, and not wherever it has
   * reached by the time finalize is sent: the engine keeps emitting after
   * its result, and the gateway closes the turn only at the exact end. Only
   * the first settlement counts; a later one is a no-op.
   */
  private cutTurn(turn: Turn, settlement: Settlement): void {
    if (turn.cut) return;
    turn.cut = true;
    this.recordEngineStopped(turn, settlement);
    this.publisher?.hold();
    turn.settle(settlement);
  }

  private closeTurn(turn: Turn): void {
    turn.closed = true;
    clearTurnTimers(turn);
    // Nothing can interrupt a turn that has ended; the next one watches anew.
    this.pending?.watch(false);
  }

  /**
   * The interrupt's effect, recorded ahead of the checkpoint: the
   * engine ended the turn by abort after acknowledging the interrupt, so it
   * does no more work for it. Inside the turn's stream, before the cut, so
   * it is durable before the capture starts; it settles nothing, and the
   * turn is `interrupted` only once finalize carries its checkpoint.
   */
  private recordEngineStopped(turn: Turn, settlement: Settlement): void {
    if (turn.interrupting && settlement.synthetic !== true) {
      this.logInterruptStage(turn, "engine_terminal", {
        outcome: "received",
        terminal_status: settlement.status,
      });
    }
    if (settlement.status !== "interrupted" || settlement.synthetic === true)
      return;
    this.logger.info("worker.turn.engine_stopped", {
      turn_id: turn.turnId,
      control_id: turn.controlId ?? null,
    });
    this.publisher?.publish(
      [
        {
          id: `engine-stopped:${turn.turnId}`,
          event: "status",
          data: {
            phase: "engine_stopped",
            ...(turn.controlId === undefined
              ? {}
              : { control_id: turn.controlId }),
          },
        },
      ],
      turn.turnId,
    );
  }

  /**
   * An interrupt reaches only the turn it names, and only while it runs: one
   * that arrives after its turn ended — the next may already be running — is
   * ignored here, and the gateway settles its receipt from how that turn
   * actually ended. The engine keeps its session; only this turn stops.
   */
  private onControl(
    control: ControlIntent,
    poll: { answered: boolean } = { answered: false },
  ): void {
    if (control.kind === "pause") {
      this.requestPause(control);
      return;
    }
    if (control.kind === "park") {
      void this.onPark(control, poll.answered);
      return;
    }
    const turn = this.turn;
    const run = this.engine;
    if (control.kind === "boundary_stop") {
      const open = turn?.closed === false && run !== undefined;
      if (!open || turn.turnId !== control.target_turn_id) return;
      // It stands over the worker's own ask for a long run, if any (askOver).
      if (this.stopping === undefined)
        this.approvals.boundaryGate(run).stand(control.reason ?? "yield");
      return;
    }
    if (control.kind !== "interrupt") return;
    if (turn === undefined || run === undefined || this.stopKind === "lost") {
      return;
    }
    // A timed-out turn is already being interrupted, on its own terms.
    // So is one cut at a limit: a second interrupt would take its outcome.
    if (
      turn.closed ||
      turn.interrupting ||
      turn.timedOut ||
      turn.limit !== undefined ||
      turn.turnId !== control.target_turn_id
    ) {
      return;
    }
    turn.interrupting = true;
    turn.controlId = control.control_id;
    turn.interruptStartedAt = performance.now();
    this.logInterruptStage(turn, "control_received");
    this.logger.info("worker.turn.interrupting", {
      turn_id: turn.turnId,
      control_id: control.control_id,
    });
    this.publisher?.publish(
      [
        {
          id: `control:${control.control_id}`,
          event: "status",
          data: { phase: "interrupting" },
        },
      ],
      turn.turnId,
    );
    // What the turn was waiting on is void: an answer landing now must not
    // let the engine carry the interrupted turn on.
    this.pending?.cancelAll("interrupt", "The turn was interrupted");
    // Its engine already ended it: there is nothing left to stop or time.
    if (turn.askingForStop === true) return;
    this.armInterruptGrace(turn);
    if (turn.sent) this.sendInterrupt(run, turn);
    else this.endUnsent(turn);
  }

  /**
   * The grace runs from here, not from the send: an input check that hangs
   * must not hold the interrupt open until the turn budget ends.
   */
  private armInterruptGrace(turn: Turn): void {
    const graceMs = this.interruptGraceMs();
    turn.interruptDeadline = performance.now() + graceMs;
    turn.timers.push(
      setTimeout(() => {
        if (turn.closed) return;
        this.logInterruptStage(turn, "engine_terminal", {
          outcome: "timeout",
          sdk_response: turn.interruptReceipt ?? "not_sent",
        });
        // An engine that ignores an interrupt is not handed the next input.
        this.fail(
          `Turn ${turn.turnId} gave no terminal within ${graceMs}ms of its interrupt`,
        );
        this.settleTurn(unknownOutcome("interrupt_unanswered"));
      }, graceMs),
    );
  }

  /**
   * A park the platform asked for because the turn's requests went
   * unanswered. Declined before anything is touched when the poll that
   * brought it also applied an answer, or when no checkpoint could be left
   * to park on; otherwise the turn is cut, finalized parked, and the
   * release commits the control. A drain under way parks on its own.
   */
  private async onPark(
    control: ControlIntent,
    answered: boolean,
  ): Promise<void> {
    if (this.parksTaken.has(control.control_id)) return;
    if (this.stopping !== undefined) return;
    this.parksTaken.add(control.control_id);
    const turn = this.turn;
    const run = this.engine;
    this.logger.info("worker.park.requested", {
      control_id: control.control_id,
      turn_id: turn?.closed === false ? turn.turnId : null,
    });
    if (
      answered ||
      run === undefined ||
      turn === undefined ||
      this.parkBlockedNow(run, turn)?.reason === NOTHING_WAITING
    ) {
      await this.declinePark(control.control_id, "answer_applied");
      return;
    }
    if (this.pending?.parkReady === false) {
      await this.pending.flush(this.options.timeouts.requestTimeoutMs);
    }
    const blocked =
      (await this.parkBlocker(run, turn)) ?? this.parkBlockedNow(run, turn);
    if (this.stopping !== undefined) return;
    if (blocked !== undefined) {
      this.logger.warn("worker.park.unavailable", {
        control_id: control.control_id,
        reason: blocked.reason,
      });
      await this.declinePark(
        control.control_id,
        this.parkDeclineReason(blocked, turn),
      );
      return;
    }
    this.cutForPark(run, turn, control.control_id);
  }

  private parkDeclineReason(
    blocked: { lasting: boolean; reason: string },
    turn: Turn,
  ): ParkDeclinedRequest["reason"] {
    if (blocked.reason === NOTHING_WAITING) return "answer_applied";
    const asked = turn.parkNotNow ?? 0;
    if (
      !blocked.lasting &&
      this.pending?.takesTimedPark === true &&
      asked < PARK_NOT_NOW_MAX
    ) {
      turn.parkNotNow = asked + 1;
      return "not_now";
    }
    return "checkpoint_unavailable";
  }

  private async declinePark(
    controlId: string,
    reason: ParkDeclinedRequest["reason"],
  ): Promise<void> {
    try {
      const { reverted } = await this.withRetry(() =>
        this.options.gateway.parkDeclined({
          ...this.scope,
          pause_control_id: controlId,
          reason,
        }),
      );
      this.logger.info("worker.park.declined", {
        control_id: controlId,
        reason,
        reverted,
      });
    } catch (error) {
      // The park stays the open pause; a pause can still commit it later.
      this.logger.warn("worker.park.decline_failed", {
        control_id: controlId,
        reason: describe(error),
      });
    }
  }

  /**
   * The drain's park: a turn left waiting only on a person is cut there and
   * parked, rather than held to the drain budget and denied. Answers
   * already given are applied first, and a tool one of them let run is
   * waited out before the turn is judged again. Anything that would leave
   * no checkpoint leaves the drain as it was.
   */
  private async drainPark(): Promise<void> {
    for (;;) {
      const run = this.engine;
      const turn = this.turn;
      const pending = this.pending;
      if (
        run === undefined ||
        turn === undefined ||
        pending === undefined ||
        this.stopKind !== "drain" ||
        this.abandonedNow
      ) {
        return;
      }
      await pending.refresh(this.options.timeouts.requestTimeoutMs);
      if (this.stopKind !== "drain" || this.turn !== turn) return;
      const blocked =
        (await this.parkBlocker(run, turn)) ?? this.parkBlockedNow(run, turn);
      if (this.stopKind !== "drain" || this.abandonedNow) return;
      if (blocked === undefined) {
        this.cutForPark(run, turn);
        return;
      }
      if (blocked.lasting) {
        if (blocked.reason !== NOTHING_WAITING) {
          this.logger.warn("worker.park.unavailable", {
            turn_id: turn.turnId,
            reason: blocked.reason,
          });
        }
        return;
      }
      await this.untilAbandoned(
        Promise.race([
          this.sleep(this.options.timeouts.answerPollIntervalMs),
          turn.settled,
        ]),
      );
    }
  }

  private parkBlockedNow(run: AgentRun, turn: Turn) {
    const { pending, mirrorError } = this;
    return parkBlockedNow({ run, turn, pending, mirrorError });
  }

  /** parkBlockedNow, then what the checkpoint port knows about the transcript. */
  private async parkBlocker(
    run: AgentRun,
    turn: Turn,
  ): Promise<{ lasting: boolean; reason: string } | undefined> {
    const now = this.parkBlockedNow(run, turn);
    if (now !== undefined) return now;
    const readiness = parkReadinessOf(run);
    if (!readiness.ok) return undefined;
    // A parked finalize needs its checkpoint, which this run would not take.
    const { effective } = await run.ready();
    if (!effective.checkpoint) {
      return { lasting: true, reason: "The run takes no checkpoints" };
    }
    const reason = await this.checkpoints.parkBlocked?.(readiness.resume);
    // The turn may have ended while this looked.
    return reason === undefined
      ? this.parkBlockedNow(run, turn)
      : { lasting: true, reason };
  }

  /**
   * Every waiting callback is cancelled for the park, which the runtime
   * turns into a refusal that stops the turn, and the turn is interrupted
   * on the interrupt's own terms. Nothing is settled: the requests stay
   * open for the finalize to park.
   */
  private cutForPark(run: AgentRun, turn: Turn, controlId?: string): void {
    const pending = this.pending;
    if (pending === undefined) return;
    const approvals = pending.park();
    turn.parking = {
      approvals,
      ...(controlId === undefined ? {} : { controlId }),
    };
    // The release that follows the finalize is the park's commit.
    if (controlId !== undefined) this.pauseControl = controlId;
    turn.interrupting = true;
    turn.interruptStartedAt = performance.now();
    this.logger.info("worker.turn.parking", {
      turn_id: turn.turnId,
      control_id: controlId ?? null,
      request_ids: approvals.map((approval) => approval.requestId),
    });
    this.armInterruptGrace(turn);
    this.sendInterrupt(run, turn);
  }

  private sendInterrupt(run: AgentRun, turn: Turn): void {
    turn.interruptReceipt = "pending";
    this.logInterruptStage(turn, "sdk_interrupt_called");
    const answered = run.interrupt().then(
      () => {
        turn.interruptReceipt = "acknowledged";
        this.logInterruptStage(
          turn,
          turn.closed
            ? "late_sdk_interrupt_answered"
            : "sdk_interrupt_answered",
          { outcome: "acknowledged" },
        );
      },
      (error) => {
        turn.interruptReceipt = "refused";
        this.logInterruptStage(
          turn,
          turn.closed
            ? "late_sdk_interrupt_answered"
            : "sdk_interrupt_answered",
          {
            outcome: "refused",
            reason: describe(error),
          },
        );
        this.logger.warn("worker.interrupt.failed", {
          reason: describe(error),
        });
      },
    );
    turn.interruptAnswered = answered;
    this.interruptAnswered = answered;
  }

  /**
   * An aborted terminal that overtook its interrupt's receipt. The SDK writes
   * a clean interrupt's receipt first; a turn that crashed while handling it
   * may report first, so the receipt, awaited within what is left of the
   * grace, decides. None by then is an interrupt the engine never answered.
   */
  private onceAnswered(
    turn: Turn,
    decide: (acknowledged: boolean) => Settlement,
  ): Promise<Settlement> {
    const leftMs = Math.max(
      0,
      (turn.interruptDeadline ?? performance.now()) - performance.now(),
    );
    return settledWithin(
      turn.interruptAnswered ?? Promise.resolve(),
      leftMs,
    ).then((answered) => {
      if (answered) return decide(turn.interruptReceipt === "acknowledged");
      this.fail(
        `Turn ${turn.turnId} ended before its interrupt was answered, and no answer came`,
      );
      return unknownOutcome("interrupt_unanswered", decide(false));
    });
  }

  /**
   * A capture for an interrupted turn, bounded by a budget of its own that
   * starts once the engine has stopped: the interrupt's effect is already
   * recorded (engine_stopped), so the capture no longer shares its grace. One
   * that fails or runs late counts as no checkpoint; a lease it takes after
   * that is let go as soon as it arrives, since nothing will commit what it
   * guards. A drain already under way can only cut it shorter
   * (untilAbandoned).
   */
  private withinCaptureBudget(
    capturing: Promise<Captured>,
    turnId: string,
    turn: Turn | undefined,
    finishCapture: (fields: Record<string, unknown>) => void,
  ): Promise<Captured> {
    const none: Captured = { lease: null, ref: null, failed: true };
    const tolerant = capturing.then(
      (captured) => captured,
      (error: unknown): Captured => {
        this.logger.warn("worker.checkpoint.failed", {
          session_id: this.scope.session_id,
          turn_id: turnId,
          control_id: turn?.controlId ?? null,
          reason: describe(error),
        });
        return none;
      },
    );
    const budgetMs =
      this.options.timeouts.interruptCaptureMs ?? INTERRUPT_CAPTURE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Captured>((resolve) => {
      timer = setTimeout(() => {
        finishCapture({ budget_ms: budgetMs, outcome: "timeout" });
        this.logger.warn("worker.checkpoint.late", {
          session_id: this.scope.session_id,
          turn_id: turnId,
          control_id: turn?.controlId ?? null,
          budget_ms: budgetMs,
        });
        tolerant.then(({ lease }) => lease?.release());
        resolve(none);
      }, budgetMs);
    });
    return Promise.race([tolerant, late]).finally(() => clearTimeout(timer));
  }

  private interruptGraceMs(): number {
    return this.options.timeouts.interruptGraceMs ?? INTERRUPT_GRACE_MS;
  }

  private logInterruptStage(
    turn: Turn,
    stage: string,
    fields: Record<string, unknown> = {},
  ): void {
    this.logger.info("worker.turn.interrupt.stage", {
      ...fields,
      session_id: this.scope.session_id,
      turn_id: turn.turnId,
      control_id: turn.controlId ?? null,
      stage,
      elapsed_ms:
        turn.interruptStartedAt === undefined
          ? null
          : Math.round(performance.now() - turn.interruptStartedAt),
    });
  }

  /**
   * Waits, bounded by the interrupt grace, for the engine to have answered
   * the last interrupt. False when it never did: that engine is not handed
   * another input, and the worker winds down.
   */
  private async interruptSettled(): Promise<boolean> {
    const answered = this.interruptAnswered;
    if (answered === undefined) return true;
    const graceMs = this.interruptGraceMs();
    if (await settledWithin(answered, graceMs)) {
      if (this.interruptAnswered === answered)
        this.interruptAnswered = undefined;
      return true;
    }
    this.fail(
      `The engine did not acknowledge an interrupt within ${graceMs}ms`,
    );
    return false;
  }

  private pump(run: AgentRun): Promise<void> {
    return (async () => {
      try {
        // A `tool.called` follows the public event that carries its call.
        let publicIsOurs = true;
        for await (const event of run.events()) {
          const framed =
            event.type === "public" ? this.frameTurn(event.inputs) : undefined;
          if (event.type === "public") publicIsOurs = framed !== null;
          const turn = this.turn;
          // Another input's events belong to no turn, by the rule settlement
          // applies, so they must not reach this turn's spans either.
          const ours =
            event.type === "public"
              ? framed !== null
              : event.type === "tool.called"
                ? publicIsOurs
                : event.type === "turn.ended" && turn !== undefined
                  ? event.turn.inputs.length === 0 ||
                    event.turn.inputs.includes(turn.uuid)
                  : true;
          if (turn?.closed === false && ours) {
            turn.spans.onEvent(event);
            turn.phases.onEvent(event);
            if (isActivity(event, this.eventCodec)) turn.stall?.touch();
          }
          const settling = routeRuntimeEvent(event, {
            public: ({ event: published }) => {
              if (
                framed == null &&
                turn?.closed !== false &&
                published.event === "assistant"
              ) {
                this.owedCapture.outputUncaptured = true;
              }
              this.publisher?.publish([published], framed ?? null);
            },
            "inputs.named": ({ inputs }) => {
              this.frameTurn(inputs);
            },
            "model.activity": () => {},
            "tool.called": ({ toolCallId }) => {
              this.options.workspaceQuota?.observer.nudge();
              this.publisher?.toolCalled(toolCallId);
              if (turn?.closed === false && ours) {
                this.countToolCall(run, turn, toolCallId);
              }
            },
            "tool.admitted": () => {},
            "runtime.warning": (warning) => this.onWarning(warning),
            // Awaited even when nothing is pending: the pump has always
            // yielded once at a turn's end.
            "turn.ended": (ended) => {
              this.options.workspaceQuota?.observer.nudge();
              return this.onTurnEnded(ended.turn) ?? Promise.resolve();
            },
            "approval.requested": ({ request }) =>
              this.approvals.onApprovalRequested(run, request),
            "approval.resolved": ({ localId }) => {
              this.pending?.withdraw(localId);
              const checked = this.approvals.checking.get(localId);
              if (checked !== undefined) checked.withdrawn = true;
            },
          });
          if (settling !== undefined) await settling;
        }
      } catch (error) {
        this.logger.warn("worker.stream.ended", { reason: describe(error) });
      } finally {
        const turn = this.turn;
        if (turn?.timedOut === true) {
          // The interrupt ended the stream rather than the turn: still the
          // timeout's outcome, and the drain it began becomes a failure.
          this.closeUnanswered(
            turn,
            "The engine stream ended after the turn ran out of time",
          );
        }
        // A stream that ended without a terminal leaves the turn's outcome
        // genuinely unknown; guessing either way would be a lie about the
        // transcript.
        this.settleTurn(
          unknownOutcome("The engine stream ended before the turn settled"),
        );
        // An engine that is gone accepts inputs it will never answer, so the
        // loop must not hand it another one. A no-op when shutdown closed it.
        this.stop({ kind: "failed", reason: "The engine stream ended" });
      }
    })();
  }

  private frameTurn(inputs: readonly string[] = []): string | null {
    const turn = this.turn;
    if (turn === undefined) return null;
    const { entered, turnId } = frameTurn(inputs, turn);
    turn.entered = entered;
    return turnId;
  }

  /** Absent while the port binds no mirror, so such a worker beats unchanged. */
  private transcriptReport(): TranscriptReport | undefined {
    const mirror = this.checkpoints.mirror?.();
    if (mirror === undefined) return undefined;
    return {
      persisted_at: mirror.persistedAt?.toISOString() ?? null,
      mirror_error: this.mirrorError ?? null,
    };
  }

  private onWarning(warning: RuntimeWarning): void {
    if (warning.kind !== "transcript_mirror_failed") return;
    // Latched for the run like the ledger's own: the engine has given up on
    // a batch, and no later write brings it back.
    if (this.mirrorError !== undefined) return;
    this.mirrorError = `Transcript mirror dropped a batch: ${
      typeof warning.detail.error === "string"
        ? warning.detail.error
        : "unspecified error"
    }`;
    // Recorded now rather than at the next interval: until the gateway
    // holds it, a checkpoint-less completion is still accepted.
    this.heartbeat?.beatNow();
    // Draining from here, not from the next loop boundary: the beat
    // carries it, so a poll already waiting is answered empty rather than
    // handed a turn that could not be checkpointed. A turn in flight still
    // finishes and is finalized.
    this.stop({ kind: "drain", reason: this.mirrorError });
  }

  /**
   * A promise only while an aborted terminal waits for its interrupt's
   * receipt: the pump awaits it before taking the next frame.
   */
  private onTurnEnded(ended: TurnEnded): Promise<void> | undefined {
    this.unsettledUsd += ended.cost.deltaUsd ?? 0;
    if (ended.cost.countRestarted && this.engineBudgeted) {
      // `/clear` starts the engine's count over, and the budget the claim
      // gave it with it: left running, the next turn could spend the whole
      // remainder again. The turn in flight is finalized; the next one waits
      // for a claim that brings what is really left.
      this.stop({
        kind: "drain",
        reason:
          "The engine started its cost count over, so its budget no longer bounds the session's",
      });
    }
    const turn = this.turn;
    if (turn === undefined) return;
    const attributed = ended.inputs;
    // A result that names other inputs belongs to a batch this turn is not
    // part of; one that names nothing settles nothing on its own.
    if (attributed.length > 0 && !attributed.includes(turn.uuid)) return;
    if (turn.timedOut && attributed.length === 0) {
      // As unproven as no answer at all, and the engine as untrusted.
      this.fail(
        `Turn ${turn.turnId} ran out of time, and the engine answered for no input`,
      );
    }
    // A turn already closed takes nothing: its settlement is a no-op, and the
    // cost stays for the turn that can still carry it.
    const cost = turn.closed ? {} : this.settleCost(ended);
    if (
      attributed.includes(turn.uuid) &&
      !turn.closed &&
      !turn.timedOut &&
      turn.interruptReceipt === "pending" &&
      ended.abortedByStop
    ) {
      // Closed now, cut once the receipt decides: until then the pump takes
      // no further frame (it awaits this), so the cut still lands right
      // after the terminal, with engine_stopped ahead of it if it applies.
      this.closeTurn(turn);
      return this.onceAnswered(turn, (acknowledged) => ({
        ...this.limitTerminal(turn, terminalOf(ended, acknowledged)),
        ...cost,
      })).then((settlement) => this.cutTurn(turn, settlement));
    }
    if (
      attributed.includes(turn.uuid) &&
      !turn.closed &&
      !turn.timedOut &&
      turn.limit === undefined &&
      // A park ends on its own terms: it is no person's stop of the turn.
      turn.parking === undefined &&
      mayBeEgressRefusal(ended)
    ) {
      return this.settleAskingForStop(turn, ended, cost);
    }
    this.settleTurn({
      ...(attributed.includes(turn.uuid)
        ? turn.timedOut
          ? // Whatever the engine says it ended with, the budget ended it.
            {
              ...terminalOf(ended, false),
              status: "failed",
              reason: "turn_timeout",
            }
          : this.limitTerminal(
              turn,
              terminalOf(ended, turn.interruptReceipt === "acknowledged"),
            )
        : {
            status: "outcome_unknown",
            reason: turn.timedOut
              ? "turn_timeout"
              : "The engine reported a result it attributed to no input",
            result: ended.engineResult,
            usage: ended.usage ?? null,
            context: ended.context ?? null,
          }),
      ...cost,
    });
  }

  /**
   * For a turn that may have met an egress refusal (mayBeEgressRefusal), the
   * turn's control is asked for once: an interrupt of it, taken before or
   * after the refusal, ends the turn interrupted. No interrupt, or no answer
   * within the grace, leaves the engine's own terminal.
   */
  private async settleAskingForStop(
    turn: Turn,
    ended: TurnEnded,
    cost: { costUsd?: number },
  ): Promise<void> {
    // An interrupt taken already is the answer the ask would give.
    if (!turn.interrupting) {
      turn.askingForStop = true;
      try {
        await this.pending?.refresh(this.interruptGraceMs());
      } finally {
        turn.askingForStop = false;
      }
    }
    if (this.turn !== turn || turn.closed) return;
    const own = this.limitTerminal(turn, terminalOf(ended, false));
    // Only a person's interrupt of this turn: a park or a limit taken while
    // the ask was out keeps the terminal the engine gave.
    const stopped =
      turn.interrupting &&
      turn.parking === undefined &&
      !turn.timedOut &&
      turn.limit === undefined;
    this.settleTurn({
      ...(stopped
        ? { ...own, status: "interrupted", reason: EGRESS_TURN_STOPPED_REASON }
        : own),
      ...cost,
    });
  }

  private limitTerminal(turn: Turn, terminal: Settlement): Settlement {
    if (
      turn.limit === undefined ||
      turn.interrupting ||
      turn.timedOut ||
      this.ownerLost ||
      terminal.status === "outcome_unknown"
    )
      return terminal;
    return {
      ...terminal,
      status: "failed",
      reason: turn.limit,
    };
  }

  /**
   * A turn whose own terminal carried no cost settles with none at all, not
   * zero, so the API can tell an unknown cost from a zero one. What other
   * terminals reported then waits for the next turn that does report.
   */
  private settleCost(ended: TurnEnded): { costUsd?: number } {
    if (ended.cost.unknown) return {};
    const costUsd = this.unsettledUsd;
    this.unsettledUsd = 0;
    return { costUsd };
  }

  /**
   * Every decision below reads the current stop rather than the one this
   * began with: a heartbeat, a poll or an event write can each learn the
   * lease is gone while shutdown waits on something else.
   */
  private async shutdown(run: AgentRun | undefined): Promise<void> {
    this.pending?.cancelAll(
      "shutdown",
      this.ownerLost
        ? "This worker no longer owns the session"
        : "This worker is shutting down",
    );
    if (run !== undefined && this.turn !== undefined) {
      // Whatever is still open here has already used up its drain budget, or
      // belongs to a lease this attempt no longer holds.
      const settledInTime =
        !this.ownerLost && (await settledWithin(this.turn.settled, 0));
      if (!settledInTime) {
        // Not awaited: a wedged engine may never answer the interrupt, and
        // the terminal frame, bounded below, is what this is waiting for.
        run.interrupt().catch((error) => {
          this.logger.warn("worker.interrupt.failed", {
            reason: describe(error),
          });
        });
        await settledWithin(
          this.turn.settled,
          this.shutdownWait(INTERRUPT_GRACE_MS),
        );
      }
    }
    // No checkpoint is taken here: a turn given up on the way out is not
    // finalized. What the last finalized turn was owed is captured before an
    // idle exit (readyToIdleOut) or a drain (captureOwedAtOnce),
    // while the lease is still plainly held.
    const closing = run?.close().catch((error) => {
      this.logger.warn("worker.close.failed", { reason: describe(error) });
    });
    // Bounded for the same reason: a wedged engine may never end its stream
    // or finish closing, and the exit check below is what deals with that.
    const ending = [this.pumping, closing].filter(
      (step): step is Promise<void> => step !== undefined,
    );
    if (ending.length > 0) {
      await settledWithin(
        Promise.all(ending),
        this.shutdownWait(ENGINE_EXIT_GRACE_MS),
      );
    }
    await this.confirmEngineExit();
    // A restore still replacing the workspace should not outlive the
    // release: the next attempt restores into the same root. The abort
    // reaches it at its next step, and the port starts no file work after
    // it, so this waits out only a step already under way. One still out
    // past that is waiting on the network, not writing; the process exits
    // right after the release, which ends it either way.
    if (
      this.startup.restoring !== undefined &&
      !(await settledWithin(
        this.startup.restoring,
        this.withinGrace(this.options.timeouts.requestTimeoutMs),
      ))
    ) {
      this.logger.warn("worker.restore.unsettled", {
        reason: "the restore had not stopped by the release",
      });
    }
    const releasable = await this.settleBeforeRelease();
    // Beating until here, not only until the engine is gone: the event tail
    // and the pending flush can outlast the lease, and one that lapses
    // meanwhile is fenced by the reconciler with the turn unknown.
    if (this.heartbeat !== undefined) {
      await settledWithin(
        this.heartbeat.stop(),
        this.withinGrace(this.options.timeouts.requestTimeoutMs),
      );
    }
    if (!releasable || this.reportedOwnerLost()) return;
    // The pause commit was the release.
    if (this.released) return;
    this.released = true;
    const request: ReleaseRequest = {
      ...this.scope,
      turn_id: null,
      // The session shows it when a restore keeps failing.
      reason: this.scrubber.scrub(this.stopping?.reason ?? "loop ended"),
    };
    // A startup a signal cut short is not a failed one.
    const releasing = this.releaseCarrying(
      this.stopping?.kind === "drain" && this.stopping.requested
        ? { ...request, stop_kind: "drain" }
        : request,
    )
      .then((response) => {
        this.logger.info("worker.released", { released: response.released });
        // Superseded by the pause release a stop gave up on.
        if (!response.released && this.pauseReleasing !== undefined) {
          this.presumePaused("The final release found the epoch moved on");
        }
      })
      .catch((error) => {
        if (this.showsPauseCommit(error)) {
          this.presumePaused(
            `The final release was refused: ${describe(error)}`,
          );
          return;
        }
        this.logger.warn("worker.release.failed", { reason: describe(error) });
      });
    // The release keeps its reserve; past the grace the SIGKILL ends it anyway.
    const releaseBudget = this.withinGrace(
      this.options.timeouts.requestTimeoutMs,
      0,
    );
    if (!(await settledWithin(releasing, releaseBudget))) {
      this.logger.warn("worker.release.failed", {
        reason: "The stop grace ran out before the gateway answered",
      });
    }
    // After the release, never before: an ingest that has stalled costs the
    // spans still queued, not the session's hand-back.
    await this.tracing?.shutdown(TELEMETRY_SHUTDOWN_MS);
  }

  /**
   * A release that carries what the attempt's read-write turns changed and
   * no turn of it was told, for the session's next attempt. A gateway older
   * than the field refuses the request for it: sent again without it once,
   * the paths go untold.
   */
  private releaseCarrying(request: ReleaseRequest): Promise<ReleaseResponse> {
    const gateway = this.options.gateway;
    const unsent = this.earlierUnsent ? this.startup.earlierDropped : undefined;
    const dropped = releasedDropped(
      [...new Set([...(unsent?.paths ?? []), ...this.turnDropped])],
      unsent?.more,
    );
    if (dropped === undefined) return gateway.release(request);
    return gateway
      .release({ ...request, memory_dropped: dropped })
      .catch((error: unknown) => {
        if (
          error instanceof WorkerGatewayRequestError &&
          error.code === "BAD_REQUEST"
        ) {
          return gateway.release(request);
        }
        throw error;
      });
  }

  /**
   * Everything the attempt still owes the gateway before it lets the session
   * go: false when it may not be let go at all.
   */
  private async settleBeforeRelease(): Promise<boolean> {
    // No durable write survives owner loss: not the event tail, not the
    // in-flight turn, not the release.
    if (this.reportedOwnerLost()) return false;
    if (!(await this.mirrorErrorRecorded())) return false;
    const flushed = await this.untilAbandoned(
      (this.publisher?.idle() ?? Promise.resolve()).then(
        () => true,
        (error) => {
          this.logger.warn("worker.events.undelivered", {
            reason: describe(error),
          });
          return false;
        },
      ),
    );
    if (flushed === undefined) {
      this.publisher?.abandon("The drain budget ran out");
      this.logger.warn("worker.events.undelivered", {
        reason: "The drain budget ran out",
      });
    }
    if (this.reportedOwnerLost()) return false;
    // How each request ended decides its answer's receipt; once released,
    // the gateway can only call the undelivered ones unknown.
    await this.pending?.flush(
      this.withinGrace(this.options.timeouts.requestTimeoutMs),
    );
    // What did not land by now never will; nothing may keep retrying past
    // the release.
    this.pending?.stop();
    return true;
  }

  /**
   * A latched `mirror_error` is recorded before the session is handed back:
   * released without it, the next attempt resumes a checkpoint the gateway
   * still trusts, missing the batch that was lost. One more beat is tried;
   * failing that the lease is left to lapse rather than released as if this
   * attempt had left the session in order.
   */
  private async mirrorErrorRecorded(): Promise<boolean> {
    const heartbeat = this.heartbeat;
    if (this.mirrorError === undefined || heartbeat === undefined) return true;
    if (!heartbeat.mirrorErrorRecorded) {
      await settledWithin(
        heartbeat.beatOnce(),
        this.withinGrace(this.options.timeouts.requestTimeoutMs),
      );
    }
    if (heartbeat.mirrorErrorRecorded) return true;
    this.logger.error("worker.mirror_error.unrecorded", {
      reason: this.mirrorError,
    });
    return false;
  }

  private reportedOwnerLost(): boolean {
    if (this.stopping?.kind !== "lost") return false;
    const { heartbeat, reason } = this.stopping;
    // The scheduler lifts the two heartbeat fields from this line onto its
    // own (`packages/platform/src/scheduler/reconcile.ts`).
    this.logger.warn("worker.ownership.lost", {
      reason,
      ...(heartbeat === undefined
        ? {}
        : {
            heartbeat_status: heartbeat.status,
            ...(heartbeat.code === null
              ? {}
              : { heartbeat_code: heartbeat.code }),
          }),
    });
    return true;
  }

  /**
   * The stream ending says the engine stopped talking, not that its process
   * is gone. Only the observed exit says that, so a straggler past the grace
   * period is killed rather than left running behind this process.
   */
  private async confirmEngineExit(): Promise<void> {
    const engines = this.options.engines;
    if (engines === undefined) return;
    if (await engines.exited(this.shutdownWait(ENGINE_EXIT_GRACE_MS))) {
      this.logger.info("worker.engine.exited", {});
      return;
    }
    const lingering = engines.running;
    this.logger.error("worker.engine.lingering", { pids: lingering });
    engines.kill();
    const killed = await engines.exited(this.withinGrace(ENGINE_EXIT_GRACE_MS));
    this.logger[killed ? "warn" : "error"]("worker.engine.killed", {
      pids: lingering,
      exited: killed,
    });
  }

  /**
   * How long the engine gets to wind down by itself. None once the lease is
   * gone: another attempt may already own the workspace, and whatever the
   * engine does meanwhile is unfenced, so it is killed rather than waited on.
   */
  private shutdownWait(ms: number): number {
    return this.ownerLost ? 0 : this.withinGrace(ms);
  }

  /**
   * A shutdown wait, cut to what the launcher's stop grace still allows so
   * the release at the end is not the part the SIGKILL takes away.
   */
  private withinGrace(ms: number, reserve = RELEASE_RESERVE_MS): number {
    const grace = this.options.timeouts.stopGraceMs;
    if (grace === undefined || this.stoppedAt === undefined) return ms;
    const left = this.stoppedAt + grace - reserve - performance.now();
    return Math.max(0, Math.min(ms, left));
  }

  /**
   * Resolves with the value, or undefined once a stop has come and the
   * request still has not answered within what the grace leaves for it.
   * Waiting on a stop at all is deliberate: a claim that lands is one this
   * worker can still release, rather than one left to lapse.
   */
  private async untilStopGraceSpent<T>(
    work: Promise<T>,
  ): Promise<T | undefined> {
    return until(
      work,
      this.stopped.then(() =>
        settledWithin(
          work,
          this.withinGrace(this.options.timeouts.requestTimeoutMs),
        ),
      ),
    );
  }

  /** Resolves with the value, or undefined once any stop has come. */
  private async untilStopped<T>(work: Promise<T>): Promise<T | undefined> {
    return until(work, this.stopped);
  }

  /**
   * A budget for a stage the turn deadline does not cover. The heartbeat
   * extends the lease on its own clock whatever the stage is doing, so one
   * that never ends would hold the session forever. Expiry fails
   * the worker, unless a stop is already under way: a drain keeps its outcome.
   */
  private stageBudget(stage: string, ms: number) {
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        this.logger.error("worker.stage.timeout", { stage, budget_ms: ms });
        this.stop({
          kind: "failed",
          reason: `${stage} ran past its ${ms / 1000}s budget`,
        });
        resolve();
      }, ms);
    });
    return {
      disarm: () => clearTimeout(timer),
      expired,
      hasExpired: () => timedOut,
    };
  }

  /** Resolves with the value, or undefined once the turn has to be given up. */
  private async untilAbandoned<T>(work: Promise<T>): Promise<T | undefined> {
    return until(work, this.abandoned);
  }

  /** As `untilAbandoned`, and undefined as well once `deadline` passes. */
  private async untilAbandonedBy<T>(
    work: Promise<T>,
    deadline: number,
  ): Promise<T | undefined> {
    if (deadline === Number.POSITIVE_INFINITY) return this.untilAbandoned(work);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
    });
    try {
      return await until(work, Promise.race([this.abandoned, expired]));
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Retries a transient failure until `giveUp` says the result is no longer
   * wanted: by default any stop, but a finalize keeps trying for as long as
   * the drain budget lasts.
   */
  private async withRetry<T>(
    call: () => Promise<T>,
    giveUp: () => boolean = () => this.stopping !== undefined,
  ): Promise<T> {
    for (;;) {
      try {
        return await call();
      } catch (error) {
        if (isOwnershipLost(error)) {
          this.lose(describe(error), error);
          throw error;
        }
        if (!isRetryable(error) || giveUp()) throw error;
        this.logger.warn("worker.gateway.retry", { reason: describe(error) });
        await this.sleep(GATEWAY_RETRY_MS);
        // What gave up during the backoff sends nothing more.
        if (giveUp()) throw error;
      }
    }
  }
}
