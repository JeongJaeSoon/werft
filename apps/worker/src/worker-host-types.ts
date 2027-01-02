import { createHash } from "node:crypto";
import type {
  BootstrapClaimRequest,
  BootstrapClaimResponse,
  CheckpointRef,
  ClaimPrincipal,
  MemoryAccess,
  MemoryDropped,
  MemoryFilesRequest,
  MemoryHarvestRequest,
  RefusedCall,
  RuntimeConfig,
  SessionRuntime,
  TerminalTurnStatus,
  TranscriptReport,
  TurnContextReport,
  TurnFile,
  WorkerScope,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import {
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
  WAITS_FOR_SESSION_REASON,
} from "@werft-ai/contracts";
import { isErrorCode } from "@werft-ai/contracts/errors";
import {
  type AgentRun,
  type CheckpointLease,
  CodedError,
  type EventCodec,
  type GitEnvironment,
  type ImageRuntime,
  type ParkedApproval,
  type RuntimeEvent,
  type RuntimeStart,
  remoteBaseRefusedReason,
  type TelemetryExport,
  type ToolDecisionObserver,
  type TurnEnded,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { SecretScrubber } from "@werft-ai/system";
import type { BoundaryStopAsk } from "./boundary-stop.ts";
import { WORKER_CAPABILITIES } from "./capabilities.ts";
import type {
  CaptureRefusal,
  RuntimeResumePlan,
  WorkerCheckpointPort,
} from "./checkpoint.ts";
import type { WorkerTimeouts } from "./config.ts";
import type { WorkerLogger } from "./console-logger.ts";
import type { EgressTrustFiles } from "./egress-trust.ts";
import type { EngineExitWatch } from "./engine-processes.ts";
import { type LaunchProof, launchCredential } from "./launch-proof.ts";
import type { MemoryHarvested } from "./memory-folder.ts";
import { messageOf as describe } from "./message-of.ts";
import type { PreparedEnvironments } from "./prepared-environment.ts";
import type { RepositoryGuides } from "./repository-guides.ts";
import { RestoreRefused } from "./restore-plan-parts.ts";
import type { EngineTelemetryRelay } from "./telemetry/engine-relay.ts";
import type { TelemetryFactory } from "./telemetry/session.ts";
import type { TurnSpans } from "./telemetry/turn-spans.ts";
import type { SessionTools } from "./tools/session-tools.ts";
import type { TurnLimit } from "./turn-limits.ts";
import type { TurnPhases } from "./turn-phases.ts";
import type { StallWatch } from "./turn-stall.ts";
import type { WorkspacePreparer } from "./workspace.ts";
import type { WorkspaceObserver } from "./workspace-observer.ts";
import type { WorkspaceQuotaLimits } from "./workspace-quota.ts";

/** Where the claim's object store token and prefix go. */
export type ObjectStoreAccess = {
  useToken(token: string, prefix?: string): void;
};

/** The gateway client plus the one thing a claim changes about it. */
export interface WorkerGatewaySession extends WorkerGatewayClient {
  /** Swaps the launch nonce for the credential bootstrapClaim issued. */
  useCredential(credential: string): void;
  useTraceparent?(current: () => string | undefined): void;
  /**
   * Every call but the heartbeat waits on the promise `unconfirmed` returns
   * before it is sent, and is not sent at all once that rejects (see
   * `Heartbeat.unconfirmed`).
   */
  holdWhile?(unconfirmed: () => Promise<void> | undefined): void;
}

/**
 * `runtimeConfig` is the claim's: the server resolved it from the session's
 * spec. `principal` is the claim's too — the session's owner partition,
 * which the runtime hashes into every checkpoint fingerprint. It
 * is never defaulted here: a worker that made one up would let two
 * partitions on one provider resume each other's checkpoints.
 */
export type RuntimeLaunch = RuntimeResumePlan & {
  /** The workspace's, read only when the run config lets the file in. */
  committedInstructions: () => string | null;
  correlationId: string;
  /** The claim's git settings for the engine (git-trailers.ts gitEnvironmentFor). */
  gitEnvironment?: GitEnvironment;
  sessionEnvironment?: Readonly<Record<string, string>>;
  shellEnvironment?: Readonly<Record<string, string>>;
  /** The claim's egress trace ID for the engine's proxy variables. */
  egressTraceId?: string;
  /** What the engine is to write about itself, and where to. */
  telemetry?: TelemetryExport;
  /** Where the claim's inspected-HTTPS authorities were written. */
  egressTrust?: EgressTrustFiles;
  /**
   * The claim's remaining_budget_usd: this run counts its spend from zero.
   * Absent for a session that is not billed, whose engine runs with no budget.
   */
  maxBudgetUsd?: number;
  /** Where the agent's memory folder was laid out; absent, the engine keeps none. */
  memoryDirectory?: string;
  principal: ClaimPrincipal;
  runtimeConfig: RuntimeConfig;
  toolDecisions?: ToolDecisionObserver;
  repositoryEnvironments?: RuntimeStart["repositoryEnvironments"];
  repositoryGuides?: RuntimeStart["repositoryGuides"];
  takeNotes?: RuntimeStart["takeNotes"];
  allowRules?: RuntimeStart["allowRules"];
  allowRulesLeftOut?: RuntimeStart["allowRulesLeftOut"];
  privateRepositories?: RuntimeStart["privateRepositories"];
  privateRepositoriesLeftOut?: RuntimeStart["privateRepositoriesLeftOut"];
  /** The claim's; absent is a session with a repository. */
  workspace?: WorkspaceDescriptor;
};

export type RuntimeLauncher = {
  start(launch: RuntimeLaunch): AgentRun;
};

export interface RuntimeRegistry {
  /**
   * Throws when this worker cannot run what the session was created with,
   * its own build or one of the earlier builds the claim names.
   */
  launcherFor(
    runtime: SessionRuntime,
    claim?: Pick<BootstrapClaimResponse, "restorable_runtimes">,
  ): RuntimeLauncher;
}

/** A worker never cancels a turn; cancellation is the control plane's call. */
export type WorkerTerminalStatus = Exclude<TerminalTurnStatus, "cancelled">;

export type TurnOutcome = {
  turnId: string;
  status: WorkerTerminalStatus;
  reason: string | null;
};

export type WorkerRunSummary = {
  outcome:
    | "unclaimed"
    | "idle"
    | "drained"
    | "paused"
    | "lease_lost"
    | "failed";
  reason: string;
  turns: TurnOutcome[];
};

export type WorkerHostOptions = {
  checkpoints: WorkerCheckpointPort;
  execution: LaunchProof & { generation: number; id: string };
  gateway: WorkerGatewaySession;
  runtimes: RuntimeRegistry;
  timeouts: WorkerTimeouts;
  workspace: WorkspacePreparer;
  workspaceQuota?: {
    observer: Pick<
      WorkspaceObserver,
      "measureNow" | "watch" | "nudge" | "onClassified"
    >;
    limits: WorkspaceQuotaLimits;
    /** Takes the place of the claim's `workspace_enforce`. */
    enforce?: "fail";
  };
  logger?: WorkerLogger;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Absent for engines that spawn no process, like the fake. */
  engines?: EngineExitWatch;
  /** Overrides of OUTSIDE_TURN_CHECKPOINT, for tests that cannot wait minutes. */
  outsideTurnCheckpoint?: Partial<OutsideTurnCheckpoint>;
  /** The workspace volume to seal on the way out; absent, none is. */
  sealRoot?: string;
  /** Absent when the checkpoint port is a fake that needs no token. */
  objectStoreAccess?: ObjectStoreAccess;
  /**
   * More values for the `SecretScrubber` to keep out of events and logs, on
   * top of the nonce and what the claim brings. The composition root passes
   * none; for tests.
   */
  secrets?: readonly string[];
  /**
   * The codec of the runtime kind a session runs, when its adapter has one;
   * the stall clock reads its neutral fields to tell a tool's progress beat,
   * the event publisher to find the text of an answer too large to send whole.
   */
  eventCodecFor?: (kind: string) => EventCodec | undefined;
  /** Overrides APPROVAL_CHECKPOINT_MS; for tests. */
  approvalCheckpointMs?: number;
  telemetry?: TelemetryFactory;
  /** Where the engine's own data goes on from; absent, it sends none. */
  engineTelemetry?: Pick<EngineTelemetryRelay, "open" | "hold">;
  /** Hands the claim's commit author and trailers to the image's git config and hook. */
  gitTrailers?: (claim: BootstrapClaimResponse) => Promise<void>;
  /** The bytes left where the engine's HOME is. */
  homeRoom?: () => Promise<number>;
  /**
   * Leaves the platform's instructions in the workspace once it is ready,
   * before the engine starts; the answer is what happened, for the log.
   */
  placeInstructions?: (
    claim: BootstrapClaimResponse,
    signal: AbortSignal,
  ) => Promise<string>;
  /**
   * Publishes the claim's extension bundles read-only under the image's HOME
   * before the engine starts. Required whenever a claim carries any; a throw
   * fails the start.
   */
  extensionBundles?: (
    claim: BootstrapClaimResponse,
    signal: AbortSignal,
  ) => Promise<unknown>;
  /** Absent, the engine is told of no repository's own skills. */
  guides?: RepositoryGuides;
  /** Absent, every session starts from scratch. */
  prepared?: Pick<PreparedEnvironments, "start" | "attached">;
  /** Absent, every command runs with the image's own tools. */
  tools?: SessionTools;
  /**
   * The agent's memory folder, on a claim that carries `agent_memory`.
   * `mount` lays it out before the engine starts and answers the directory
   * the engine keeps its memory in; `turnStarts` opens it to a turn that may
   * write it; `harvest` hands in what such a turn changed and leaves the
   * folder as the server took it; `turnEnded` puts it back as it last stood,
   * whatever the turn left, and answers the paths the turn changed that were
   * not handed in; `folderNotice` is a line for a turn's input on an index
   * file too long or files deferred for room, told once `noticeSent` says
   * the input went; `earlierDropped` is what mount answered of files the
   * session's earlier attempts could not tell. Absent, no engine keeps memory.
   */
  memory?: {
    mount(scope: MemoryFilesRequest): Promise<string>;
    earlierDropped(): MemoryDropped | undefined;
    turnStarts(access: MemoryAccess | undefined, writes?: string): void;
    harvest(
      scope: Omit<MemoryHarvestRequest, "files" | "unread">,
    ): Promise<MemoryHarvested>;
    turnEnded(): readonly string[];
    folderNotice(): string | undefined;
    noticeSent(): void;
  };
  /**
   * Lays out the files attached to the session's messages before a turn's
   * input goes, and answers the line that input says of its own.
   */
  turnFiles?: {
    take(
      scope: WorkerScope,
      files: readonly TurnFile[] | undefined,
    ): Promise<string | undefined>;
    /** `take` for a turn's input, once what it says is erased is gone. */
    ofInput(
      scope: WorkerScope,
      input: {
        files?: readonly TurnFile[] | undefined;
        erased_files?: readonly string[] | undefined;
      },
    ): Promise<string | undefined>;
  };
  /**
   * Checks the files a completed turn's agent picked to send against the
   * session's secret values. Never throws; `cancelled` ends it early.
   */
  sentFiles?: (
    scope: WorkerScope,
    scrubber: Pick<SecretScrubber, "refuses">,
    cancelled: () => boolean,
  ) => Promise<void>;
  /** The git settings the claim's engine runs every git under. */
  gitEnvironment?: (
    claim: BootstrapClaimResponse,
  ) => GitEnvironment | undefined;
  /** Writes the claim's inspected-HTTPS authorities for the engine's tools. */
  egressTrust?: (
    claim: BootstrapClaimResponse,
  ) => Promise<EgressTrustFiles | undefined>;
  /**
   * Sends the engine's own fetches of the session's repositories through
   * their route; true when routes were written.
   */
  repositoryRoutes?: (
    workspace: WorkspaceDescriptor,
    token?: string,
  ) => Promise<boolean>;
  closeCredentialRelay?: () => void;
  /**
   * Points the engine's package managers at the claim's packages route;
   * returns the variables it takes besides the files.
   */
  packageManagers?: (
    token: string,
    /** Go module paths fetched through the repository route (`GOPRIVATE`). */
    privateModules?: readonly string[],
    /** Whether the session holds a GitHub Packages npm token's stand-in. */
    githubNpm?: boolean,
  ) => Promise<Readonly<Record<string, string>>>;
  /** Puts what those managers download on the prepared workspace's volume. */
  packageDirectories?: () => Promise<void>;
  /** Leaves them removable by any version's worker, once the engine is gone. */
  releasePackageDirectories?: () => Promise<void>;
  /** What this image runs, sent with the claim so a misconfigured image is refused. */
  imageRuntime?: ImageRuntime;
  /** Hands in the image's package list the claim asked for; never throws. */
  imagePackages?: (claim: BootstrapClaimResponse) => Promise<void>;
};

/**
 * `failed` winds down like a drain; only the reported outcome differs.
 * `paused` comes after the release that committed a pause, so the shutdown
 * that follows has nothing left to release.
 */
export type Stop = {
  kind: "drain" | "failed" | "idle" | "lost" | "paused";
  reason: string;
  /** What the gateway answered the heartbeat that lost the lease with. */
  heartbeat?: { status: number; code: string | null };
  /**
   * A drain that saves the last turn before it goes: one asked of this
   * process from outside (`drain`), or for a full HOME. The others it decides
   * itself do not: a mirror error can end a startup as surely as a failure
   * does.
   */
  requested?: true;
  /** What the stop count says of a stop beyond its kind. */
  cause?: "budget_exceeded" | "drain_requested" | "home_full" | "unsaved";
};

/**
 * Logs the `worker_stops_total` count of the stop an attempt ended on, and
 * gives that stop; none is a loop that ran out, which counts as a drain.
 * Once, after the shutdown: `worker.stopping` repeats when a drain loses its
 * lease or its release proves to have been the pause.
 */
export function countStop(logger: WorkerLogger, ended: Stop | undefined): Stop {
  const stop: Stop = ended ?? { kind: "drain", reason: "loop ended" };
  logger.info("worker.stopped", {
    kind: stop.kind,
    cause: stop.cause ?? (stop.requested ? "drain_signal" : stop.kind),
    metric: "worker_stops_total",
    value: 1,
  });
  return stop;
}

/** Logs how a turn ended, a failed one with the error code it was stored with. */
export function logFinalized(
  logger: WorkerLogger,
  turnId: string,
  { status, reason }: Settlement,
  errorCode: string | undefined,
  startedAt: number,
): void {
  logger[status === "failed" ? "warn" : "info"]("worker.turn.finalized", {
    turn_id: turnId,
    status,
    // The control plane's verification of the checkpoint, retries included.
    finalize_ms: Math.round(performance.now() - startedAt),
    ...(isErrorCode(errorCode) && {
      error: new CodedError(
        errorCode,
        `The turn failed: ${reason ?? "no reason given"}`,
      ),
    }),
  });
}

/** Logs how far the interrupt of `turn` has come, and how long it took. */
export function logInterruptStage(
  logger: WorkerLogger,
  sessionId: string,
  turn: Turn,
  stage: string,
  fields: Record<string, unknown>,
): void {
  logger.info("worker.turn.interrupt.stage", {
    ...fields,
    session_id: sessionId,
    turn_id: turn.turnId,
    control_id: turn.controlId ?? null,
    stage,
    elapsed_ms:
      turn.interruptStartedAt === undefined
        ? null
        : Math.round(performance.now() - turn.interruptStartedAt),
  });
}

/** What a heartbeat tells of the transcript mirror, when the port keeps one. */
export function transcriptReportOf(
  checkpoints: WorkerCheckpointPort,
  mirrorError: string | undefined,
): TranscriptReport | undefined {
  const mirror = checkpoints.mirror?.();
  if (mirror === undefined) return undefined;
  return {
    persisted_at: mirror.persistedAt?.toISOString() ?? null,
    mirror_error: mirrorError ?? null,
  };
}

export type Settlement = {
  /** What the model's context held at the end; absent when the engine said nothing. */
  context?: TurnContextReport | null;
  /** What the engine says the turn cost; absent when it said nothing. */
  costUsd?: number;
  reason: string | null;
  result: unknown;
  status: WorkerTerminalStatus;
  /**
   * Decided here rather than reported by the engine: there is no engine
   * terminal a checkpoint could be consistent with, so none is taken.
   */
  synthetic?: true;
  usage: unknown;
};

export type Turn = {
  /** Past its terminal: what the engine emits now belongs to no turn. */
  closed: boolean;
  /** Timed parks this turn declined `not_now`; past the cap it declines for good. */
  parkNotNow?: number;
  /** Its settlement is decided and its stream cut; later ones are ignored. */
  cut: boolean;
  /**
   * A frame named this turn's input: before one does, what the engine
   * emits may still be the previous turn's and belongs to no turn.
   */
  entered: boolean;
  /** An interrupt intent for this turn has been taken. */
  interrupting: boolean;
  /** The intent that interrupted the turn, named by its engine_stopped event. */
  controlId?: string;
  /**
   * The engine ended the turn on a provider refusal and the turn's control is
   * being asked for: an interrupt of it taken now is what ended it.
   */
  askingForStop?: boolean;
  /**
   * How the engine answered the interrupt sent for this turn, if one was.
   * The SDK ends every abort alike, so only an acknowledged interrupt makes
   * an aborted terminal an interrupted turn.
   */
  interruptReceipt?: "pending" | "acknowledged" | "refused";
  /** Settles once interruptReceipt is no longer pending. */
  interruptAnswered?: Promise<void>;
  /**
   * When the interrupt's grace runs out (performance.now()): it bounds the
   * whole way to the engine's terminal, not each step. The checkpoint capture
   * after it has a budget of its own.
   */
  interruptDeadline?: number;
  /** Monotonic origin for every stage of this interrupt's diagnostic timeline. */
  interruptStartedAt?: number;
  /**
   * The turn is being cut where it waits on a person: what it waited on,
   * kept for the checkpoint, and the park control that asked, if one did.
   */
  parking?: { approvals: ParkedApproval[]; controlId?: string };
  /** The turn is being cut because a request it waited on expired. */
  waitExpired?: true;
  /** The turn was asked to stop before its next tool, or ran long. */
  boundaryStop?: BoundaryStopAsk | undefined;
  /** The input went to the engine: an interrupt can only reach it from here. */
  sent: boolean;
  /** The engine's first answer to the input is in the log. */
  answered?: true;
  /**
   * The input check found the engine holding no such input. While `sent` is
   * still false, nothing of this turn ran anywhere.
   */
  fresh: boolean;
  settled: Promise<Settlement>;
  settle: (settlement: Settlement | Promise<Settlement>) => void;
  /** The deadline fired: whatever terminal comes now is the timeout's. */
  timedOut: boolean;
  /** A limit the worker keeps ended the turn: its terminal fails with this. */
  limit?: TurnLimit;
  /** From the input; none from a control host that predates it. */
  stallAfterSec?: number | undefined;
  /** From the input: calls refused in the parked turn this one carries on. */
  refusedCalls?: readonly RefusedCall[] | undefined;
  stall?: StallWatch;
  timers: ReturnType<typeof setTimeout>[];
  turnId: string;
  uuid: string;
  /** What the control host stored the failed turn with. */
  errorCode?: string | undefined;
  spans: TurnSpans;
  phases: TurnPhases;
};

export const TELEMETRY_SHUTDOWN_MS = 1_500;
export const CLAIM_RETRY_MS = 1_000;
export const claimRequestOf = ({
  execution,
  imageRuntime,
}: Pick<
  WorkerHostOptions,
  "execution" | "imageRuntime"
>): BootstrapClaimRequest => ({
  capabilities: WORKER_CAPABILITIES,
  execution_id: execution.id,
  execution_generation: execution.generation,
  credential: launchCredential(execution),
  ...(imageRuntime === undefined
    ? {}
    : {
        image_runtime: {
          engine: imageRuntime.engine,
          sdk_version: imageRuntime.sdkVersion,
          cli_version: imageRuntime.cliVersion,
          profile_digest_scheme: imageRuntime.profileDigestScheme,
        },
      }),
});
/** Whether a refused claim says the worker was started ahead of its session. */
export const waitsForSession = ({ details }: WorkerGatewayRequestError) =>
  typeof details === "object" &&
  details !== null &&
  "reason_code" in details &&
  details.reason_code === WAITS_FOR_SESSION_REASON;
export const GATEWAY_RETRY_MS = 500;
const GATEWAY_RETRY_MAX_MS = 5_000;
/**
 * The wait before try `tries + 2` of a gateway call. One that got an answer
 * waits longer each time, as what it asks for may be costly and the server
 * says it cannot; one that got none, a server starting again, is tried at the
 * same pace.
 */
export const gatewayRetryMs = (error: unknown, tries: number) =>
  error instanceof WorkerGatewayRequestError
    ? Math.min(GATEWAY_RETRY_MS * 2 ** tries, GATEWAY_RETRY_MAX_MS)
    : GATEWAY_RETRY_MS;
// How long a turn's memory harvest is waited for. The turn is finalized by
// then; past this the folder is put back and the next input is asked for.
export const MEMORY_HARVEST_BUDGET_MS = 30_000;
// A session asks for few; the oldest goes first, and is only asked again.
export const SESSION_ALLOWS_HELD = 100;
/**
 * A session allow the gateway could not check (its store unreadable) is
 * asked about again on the egress hold's schedule, so a short outage does
 * not put the call back to a person; past the cap it is put to them.
 */
export const SESSION_ALLOW_UNDECIDED_BACKOFF_MS = [1_000, 2_000, 4_000];
export const SESSION_ALLOW_UNDECIDED_HOLD_MS = 20_000;

/** What a held allow's check says of one call. */
export type AllowVerdict =
  | { kind: "allowed" }
  | { kind: "ask" }
  | { kind: "limited"; message: string };
export const ASK: AllowVerdict = { kind: "ask" };

/** What is left of a lease, counted from when the request it answered went out. */
export type ClaimedLease = { remainingMs: number; sentAt: number };
export const CHECKPOINT_PROCESS_GRACE_MS = 1_000;
export const CHECKPOINT_PROCESS_POLL_MS = 20;
/**
 * Everything a checkpoint outside a turn's end is timed by, and what an idle
 * exit does with background work still running, in one place so either can
 * change alone.
 */
export const OUTSIDE_TURN_CHECKPOINT = {
  /**
   * How long past the idle timeout background work may still end by itself.
   * Thirty minutes: with the default two minute idle timeout a build or a
   * dev server started at the turn's end still has thirty-two minutes before
   * it is stopped, and the slot is held that long only while such work runs.
   */
  idleBackgroundGraceMs: 30 * 60_000,
  /**
   * What the end of that grace does. `stop` ends the run's descendant
   * processes, captures and exits; `wait` puts the exit off until they end.
   */
  afterIdleGrace: "stop" as "stop" | "wait",
  /** From SIGTERM to SIGKILL, and again from SIGKILL to giving up. */
  stopSignalWaitMs: 10_000,
  /**
   * How long the run gets to go quiet once its background work was stopped:
   * the engine is told its task ended and answers on its own, and the
   * capture waits for that answer.
   */
  settleWaitMs: 60_000,
  /**
   * A publish the gateway or the object store failed is tried again on this
   * schedule, the last step repeating, and no next input is asked for
   * meanwhile.
   */
  retryBackoffMs: [1_000, 2_000, 4_000, 8_000, 15_000] as readonly number[],
  /**
   * No retry starts later than this after the first failure; then the
   * session shows publish_failed and takes its next turn, and the checkpoint
   * is tried again before the idle exit. One turn's debt holds once: a
   * failure after its hold has been left does not start the time over.
   */
  retryHoldMs: 120_000,
  /** How long one commit keeps answering 5xx before it counts as failed. */
  commitRetryMs: 30_000,
  /**
   * From an idle worker's capture that failed to its next, the last step
   * repeating, each spread by `idleRetrySpread` either way: the workers an
   * outage of the store stopped do not all come back to it at once. A
   * workspace over its limit is not read again: nothing changes it while
   * idle, and each try reads all of it.
   */
  idleRetryMs: [
    60_000, 120_000, 240_000, 480_000, 900_000,
  ] as readonly number[],
  idleRetrySpread: 0.1,
};
export type OutsideTurnCheckpoint = typeof OUTSIDE_TURN_CHECKPOINT;

/**
 * The checkpoint the last finalized turn went without. `hold`: the publish
 * infrastructure failed, and input stays queued while it is retried.
 * `quiet`: taken once the run has gone quiet. `deferred`: the capture itself
 * refused, or the hold ran out; tried once more before a pause, and at every
 * idle timeout, whose exit waits for it.
 */
export type OwedCheckpoint = {
  turnId: string;
  mode: "hold" | "quiet" | "deferred";
  /** When this debt first held input back; set once. */
  heldSince?: number;
  failures: number;
  holdSpent: boolean;
  /** Why the last capture that failed was refused. */
  refused?: CaptureRefusal["reason"];
  /** The idle worker's captures of it that failed, and when the next is due. */
  idleFailures?: number;
  idleRetryAt?: number;
  /** The stop of the last poll was no seat handover, and was tried. */
  changeTried?: boolean;
};

/** Undefined for a refusal no later capture of this run can get past. */
export function owedModeOf(
  refusal: CaptureRefusal,
): OwedCheckpoint["mode"] | undefined {
  switch (refusal.reason) {
    case "mirror_error":
    case "transcript_too_large":
    case "transcript_part_too_large":
      return undefined;
    case "publish_failed":
      return refusal.infrastructure ? "hold" : "deferred";
    // Kept on, so the session is not left to a recovery decision; a capture
    // fits again once large files are removed (or a commit of one undone).
    case "workspace_too_large":
      return "deferred";
    default:
      return "quiet";
  }
}
/** How long an interrupted engine gets to produce its terminal frame. */
export const INTERRUPT_GRACE_MS = 5_000;
/** How long a closed engine gets to exit, and a killed one after that. */
export const ENGINE_EXIT_GRACE_MS = 5_000;
/**
 * The most the package directories may hold up the way out. Go's modules are
 * downloaded removable already, so giving up on a huge tree loses little.
 */
export const PACKAGE_RELEASE_MS = 2_000;
/** Kept back from the stop grace for the release call. */
export const RELEASE_RESERVE_MS = 2_000;
/** The default for `timeouts.toolUseFrameWaitMs`. */
export const TOOL_USE_FRAME_WAIT_MS = 10_000;
/**
 * The most an approval-wait checkpoint may take once its lease is held. Past
 * it the request is registered without one, and a crash leaves the turn unknown
 * as before.
 */
export const APPROVAL_CHECKPOINT_MS = 10_000;

export type Captured = {
  lease: CheckpointLease | null;
  ref: CheckpointRef | null;
  /** Why there is no ref, when the port named it. */
  refusal?: CaptureRefusal;
  /** The capture threw or ran past its budget: still owed, quietly. */
  failed?: true;
};

/**
 * A stable UUID for one delivered input. Derived rather than random so the
 * same queue row always reaches the engine under the same identity.
 */
export function inputUuid(
  sessionId: string,
  turnId: string,
  inputId: string,
): string {
  const digest = createHash("sha256")
    .update(`${sessionId}:${turnId}:${inputId}`)
    .digest();
  const bytes = Uint8Array.from(digest.subarray(0, 16));
  // Shaped like a name-based UUID so anything that validates the field accepts
  // it; the namespace is this function, not RFC 4122's.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type RuntimeWarning = Extract<RuntimeEvent, { type: "runtime.warning" }>;

/**
 * The turn an event is stored under, and whether the engine has shown it
 * took the turn's input up. `inputs` are the ones the event's engine message
 * is for: an engine names an input from the moment it queues one, so an
 * event naming none says nothing of its own. An event for another input
 * belongs to no turn, before this one's input is named and after, and so
 * does one past the terminal.
 */
export function frameTurn(
  inputs: readonly string[],
  turn: { closed: boolean; entered: boolean; turnId: string; uuid: string },
): { entered: boolean; turnId: string | null } {
  const entered = turn.entered || (!turn.closed && inputs.includes(turn.uuid));
  const ours =
    !turn.closed &&
    entered &&
    (inputs.length === 0 || inputs.includes(turn.uuid));
  return { entered, turnId: ours ? turn.turnId : null };
}

/**
 * `interruptAcknowledged` is the worker's own fact that the engine took its
 * interrupt for this turn. An aborted terminal without it is some other
 * abort, and a turn that finished before the interrupt landed keeps the
 * outcome it reached.
 */
export function terminalOf(
  ended: TurnEnded,
  interruptAcknowledged: boolean,
): Settlement {
  const interrupted = interruptAcknowledged && ended.abortedByStop;
  const status: WorkerTerminalStatus = interrupted
    ? "interrupted"
    : ended.isError
      ? "failed"
      : "completed";
  return {
    status,
    reason: status === "completed" ? null : failureReason(ended),
    result: ended.engineResult,
    usage: ended.usage ?? null,
    context: ended.context ?? null,
  };
}

/**
 * A result naming no input that ends an answer the engine began on its own
 * (a background task ended between turns) while this turn's input waited:
 * not this turn's end. A turn the worker cut settles on it as before: what
 * the engine does with a queued input after a cut is unmeasured, and the
 * turn must not wait on a result that may never come.
 */
export function answersNoTurnInput(ended: TurnEnded, turn: Turn): boolean {
  return (
    ended.unprompted === true &&
    ended.inputs.length === 0 &&
    !turn.interrupting &&
    !turn.timedOut &&
    turn.limit === undefined
  );
}

/**
 * What a turn that ended on its own settles as once the mirror was lost to a
 * storage outage: nothing of it can be saved, whatever the engine made of
 * it. An interrupted turn and one of unknown outcome stay as they are.
 */
export function unsavedTerminal(
  settlement: Settlement,
): Settlement | undefined {
  if (settlement.status !== "completed" && settlement.status !== "failed") {
    return undefined;
  }
  return {
    ...settlement,
    status: "failed",
    reason: TURN_STORAGE_UNAVAILABLE_REASON,
  };
}

/** What a turn whose input never went out settles as, once something ends it. */
export function unsentTerminal(turn: Turn): Settlement | undefined {
  if (turn.sent || turn.closed || !turn.fresh) return undefined;
  if (!turn.timedOut && !turn.interrupting) return undefined;
  return {
    status: turn.timedOut ? "failed" : "interrupted",
    reason: turn.timedOut
      ? TURN_TIMEOUT_BEFORE_INPUT_REASON
      : TURN_INTERRUPTED_BEFORE_INPUT_REASON,
    result: null,
    usage: null,
  };
}

/** How a turn cut while it waited on a person ends; undefined unless that cut ended it. */
export function waitEnd(
  turn: Turn | undefined,
  reported: Settlement,
): Settlement | undefined {
  if (reported.status !== "interrupted") return undefined;
  if (turn?.parking)
    return { ...reported, reason: TURN_INPUT_WAIT_PARKED_REASON };
  if (turn?.waitExpired)
    return { ...reported, reason: TURN_INPUT_WAIT_EXPIRED_REASON };
}

/** A turn cut at a limit settles with the limit's reason, unless something else ended it. */
export function limitTerminal(
  turn: Turn,
  terminal: Settlement,
  ownerLost: boolean,
): Settlement {
  if (
    turn.limit === undefined ||
    turn.interrupting ||
    turn.timedOut ||
    ownerLost ||
    terminal.status === "outcome_unknown"
  )
    return terminal;
  return { ...terminal, status: "failed", reason: turn.limit };
}

/** Nothing is ending the turn yet, so a limit the worker keeps may cut it. */
export function cuttable(turn: Turn): boolean {
  return (
    !turn.closed &&
    !turn.interrupting &&
    turn.askingForStop !== true &&
    !turn.timedOut &&
    turn.limit === undefined
  );
}

/**
 * Whether a result is this turn's: one naming other inputs belongs to a batch
 * the turn is not part of, and one naming nothing settles nothing on its own.
 */
export function concernsTurn(ended: TurnEnded, turn: Turn): boolean {
  return (
    !answersNoTurnInput(ended, turn) &&
    (ended.inputs.length === 0 || ended.inputs.includes(turn.uuid))
  );
}

export function failureReason(ended: TurnEnded): string {
  // The engine's budget is the session's remaining one, so this is the same
  // limit the gateway enforces between turns, reached inside one.
  if (ended.budgetExceeded) return TURN_BUDGET_EXCEEDED_REASON;
  // The proxy's refusal of a spent session stays the engine's own reason:
  // finalize judges it against the session's spend, which no wording of
  // the refusal can get wrong.
  return ended.failure?.reason ?? "error";
}

export function clearTurnTimers(turn: Turn): void {
  for (const timer of turn.timers.splice(0)) clearTimeout(timer);
  turn.stall?.stop();
}

/**
 * A terminal this worker decided because the engine gave none it can
 * trust; `ended` keeps what the engine did report.
 */
export function unknownOutcome(
  reason: string,
  ended: Pick<Settlement, "costUsd" | "result" | "usage"> = {
    result: null,
    usage: null,
  },
): Settlement {
  return { ...ended, reason, status: "outcome_unknown", synthetic: true };
}

/** What `promise` settles to within `ms`; undefined if it takes longer. */
export async function within<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  // Settled late or not at all, it is no one's to hear.
  promise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), Math.max(0, ms));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The gateway could not check the allow: asked again, never read as one. */
export function undecidedAllow(error: unknown): boolean {
  return (
    error instanceof WorkerGatewayRequestError &&
    error.status === 503 &&
    error.code === "BACKEND_UNAVAILABLE"
  );
}

export function releaseReason(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "INCOMPATIBLE_CHECKPOINT"
  ) {
    return "incompatible_checkpoint";
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "REMOTE_BASE_REFUSED"
  ) {
    return remoteBaseRefusedReason(
      error instanceof RestoreRefused ? error.attachedId : undefined,
    );
  }
  return describe(error);
}
