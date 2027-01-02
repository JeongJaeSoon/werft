import type {
  AllowCheckRequest,
  AllowCheckResponse,
  AllowRulesRequest,
  AllowRulesResponse,
  ApiErrorCode,
  AppendEventsRequest,
  AppendEventsResponse,
  AttachedEnvironmentRequest,
  AttachedEnvironmentResponse,
  BootstrapClaimRequest,
  BootstrapClaimResponse,
  CheckpointCommitRequest,
  CheckpointCommitResponse,
  CheckpointRequest,
  CheckpointRequestResponse,
  FinalizeRequest,
  FinalizeResponse,
  HeartbeatRequest,
  HeartbeatResponse,
  HistoryFetchRequest,
  HistoryFetchResponse,
  InvalidateApprovalCheckpointRequest,
  InvalidateApprovalCheckpointResponse,
  MemoryFilesRequest,
  MemoryFilesResponse,
  MemoryHarvestRequest,
  MemoryHarvestResponse,
  NextInputRequest,
  NextInputResponse,
  ParkDeclinedRequest,
  ParkDeclinedResponse,
  PendingControlRequest,
  PendingControlResponse,
  PreparedEnvironmentRequest,
  PreparedEnvironmentResponse,
  PrivateRepositoriesRequest,
  PrivateRepositoriesResponse,
  ProtectedCommitsRequest,
  ProtectedCommitsResponse,
  RegisterPendingRequest,
  RegisterPendingResponse,
  ReleaseRequest,
  ReleaseResponse,
  RepositoryPinsRequest,
  RepositoryPinsResponse,
  RestorePlanRequest,
  RestorePlanResponse,
  SentFilesRequest,
  SentFilesResponse,
  SessionFileAnswer,
  SessionFileRequest,
  StartupReportRequest,
  StartupReportResponse,
  ToldErrorsRequest,
  ToldErrorsResponse,
  WorkerReadyRequest,
  WorkerReadyResponse,
  WorkspaceStampRequest,
  WorkspaceStampResponse,
} from "@werft-ai/contracts";
import { ERROR_DEFINITIONS, isErrorCode } from "@werft-ai/contracts/errors";
import { AppError } from "./app-error.ts";

// The worker's only door to the control plane. The port stays transport-free
// so gRPC can replace it without touching the loop.
export interface WorkerGatewayClient {
  /** Trades the bootstrap credential for a binding and a session credential. */
  bootstrapClaim(
    request: BootstrapClaimRequest,
  ): Promise<BootstrapClaimResponse>;
  nextInput(request: NextInputRequest): Promise<NextInputResponse>;
  heartbeat(request: HeartbeatRequest): Promise<HeartbeatResponse>;
  appendEvents(request: AppendEventsRequest): Promise<AppendEventsResponse>;
  /**
   * Makes a permission or question the engine is waiting on visible to
   * clients. Called before anyone is told about it, and retried under the
   * same request id until it lands.
   */
  registerPending(
    request: RegisterPendingRequest,
  ): Promise<RegisterPendingResponse>;
  /**
   * Answers to the pending requests this attempt registered, plus any control
   * intent aimed at it. The worker polls it while a permission or question is
   * outstanding; `heartbeat.control_pending` is the other trigger.
   */
  pendingControl(
    request: PendingControlRequest,
  ): Promise<PendingControlResponse>;
  /**
   * The attempt will not carry out the `park` it was handed, said before it
   * touches the turn; the session goes back to active while that park is
   * still the open pause.
   */
  parkDeclined(request: ParkDeclinedRequest): Promise<ParkDeclinedResponse>;
  /**
   * Before the engine admits a tool past an approval-wait checkpoint this
   * attempt committed: from then on that checkpoint no longer holds the
   * workspace the tool will leave.
   */
  invalidateApprovalCheckpoint(
    request: InvalidateApprovalCheckpointRequest,
  ): Promise<InvalidateApprovalCheckpointResponse>;
  /**
   * Once the claim's restore is done and the engine has loaded it, before
   * the first input poll: a session resumed out of `paused` only admits input
   * again on this report.
   */
  ready(request: WorkerReadyRequest): Promise<WorkerReadyResponse>;
  /**
   * How the startup went, for the platform metrics, once the engine first
   * answered. Optional, as `protectedCommits`: a worker without it reports
   * nothing, and nothing waits on the answer.
   */
  startup?(request: StartupReportRequest): Promise<StartupReportResponse>;
  /**
   * The values of the repositories the agent attached. Optional: a worker
   * without it leaves the agent's commands with the claim's values.
   */
  attachedEnvironment?(
    request: AttachedEnvironmentRequest,
  ): Promise<AttachedEnvironmentResponse>;
  /** What a repository may start from. Optional: without it, from scratch. */
  preparedEnvironment?(
    request: PreparedEnvironmentRequest,
  ): Promise<PreparedEnvironmentResponse>;
  /**
   * What owners wrote for auto mode, as it is now. Optional: a worker without
   * it runs by the platform's rules alone.
   */
  allowRules?(request: AllowRulesRequest): Promise<AllowRulesResponse>;
  /**
   * Which of the session's repositories are private. Optional: a worker
   * without it takes them all for public.
   */
  privateRepositories?(
    request: PrivateRepositoriesRequest,
  ): Promise<PrivateRepositoriesResponse>;
  /**
   * That a restore is taking long to fetch history, and that it stopped.
   * Optional: a worker without it restores and tells nobody why it is long.
   */
  historyFetch?(request: HistoryFetchRequest): Promise<HistoryFetchResponse>;
  /**
   * Seals the workspace volume on the way out. Optional: a worker without it
   * leaves the volume to be restored over.
   */
  workspaceStamp?(
    request: WorkspaceStampRequest,
  ): Promise<WorkspaceStampResponse>;
  /**
   * Where the next checkpoint goes: the server's revision and manifest key
   * for this publish. Asked before every upload, never derived from the
   * claim's restore pointer. A rejected preparation is sent too: the server
   * records the refusals that outlive the turn as the session's pending
   * reason.
   */
  requestCheckpoint(
    request: CheckpointRequest,
  ): Promise<CheckpointRequestResponse>;
  /**
   * Commits a checkpoint captured outside a turn onto the turn this attempt
   * finalized last. Optional: an older server has no such route, and a worker
   * without it leaves the checkpoint to the next turn's finalize.
   */
  commitCheckpoint?(
    request: CheckpointCommitRequest,
  ): Promise<CheckpointCommitResponse>;
  /**
   * The commits the worker's attribution repair must leave as they are,
   * asked at a turn's end before the checkpoint. Optional: an older server
   * has no such route, and a worker without the answer skips the repair.
   */
  protectedCommits?(
    request: ProtectedCommitsRequest,
  ): Promise<ProtectedCommitsResponse>;
  /**
   * Records the commits the claim's unpinned additional repositories were
   * fetched at, before the engine starts, and answers the session's kept
   * pin of each. Optional, as `protectedCommits`: a worker without it pins
   * nothing.
   */
  repositoryPins?(
    request: RepositoryPinsRequest,
  ): Promise<RepositoryPinsResponse>;
  /**
   * The agent's memory folder for this attempt to lay out before its engine
   * starts. Asked only on a claim that carries `agent_memory`. Optional, as
   * `protectedCommits`: a worker without it runs the engine's memory off.
   */
  memoryFiles?(request: MemoryFilesRequest): Promise<MemoryFilesResponse>;
  /**
   * Has one file a turn's input named put with the session's objects, and
   * says where, or why it cannot be read. Optional, as `memoryFiles`: a
   * worker without it reads none.
   */
  sessionFile?(request: SessionFileRequest): Promise<SessionFileAnswer>;
  /**
   * The files a completed turn's agent picked to send, and, asked again with
   * `found`, what the worker made of each. Optional, as `memoryFiles`: the
   * files a worker without it leaves unchecked are not sent.
   */
  sentFiles?(request: SentFilesRequest): Promise<SentFilesResponse>;
  /**
   * What Werft stopped for the attempt while a command ran. Optional, as
   * `memoryFiles`: without it a command's result stands as it is.
   */
  toldErrors?(request: ToldErrorsRequest): Promise<ToldErrorsResponse>;
  /**
   * Hands in what a turn changed in the agent's memory folder, after that
   * turn's finalize was taken. Optional, as `memoryFiles`: without it a
   * worker keeps nothing a turn wrote there.
   */
  memoryHarvest?(request: MemoryHarvestRequest): Promise<MemoryHarvestResponse>;
  /**
   * Whether an allow the worker holds (a session allow, or the grant a
   * parked allow left for this turn) still stands for this call, and whether
   * a caller limit refuses it. Optional, as `protectedCommits`: a worker
   * without it asks every such call again.
   */
  allowCheck?(request: AllowCheckRequest): Promise<AllowCheckResponse>;
  /**
   * The committed checkpoint judged against what this worker runs. Asked
   * after the claim, before the engine starts.
   */
  restorePlan(request: RestorePlanRequest): Promise<RestorePlanResponse>;
  finalize(request: FinalizeRequest): Promise<FinalizeResponse>;
  release(request: ReleaseRequest): Promise<ReleaseResponse>;
  /**
   * The tar of one extension bundle the claim named, at most `maxBytes`
   * long. Optional so the many callers that never fetch one need not fake it;
   * a worker handed bundles by a gateway without it fails the start.
   */
  extensionBundle?(
    attemptId: string,
    digest: string,
    options: { maxBytes: number; signal?: AbortSignal },
  ): Promise<Uint8Array>;
}

// What a response may carry, which is more: a rejected body, an oversized
// one or a failing dependency is answered by the shared request pipeline, so
// a client that decodes exhaustively has to accept every shared code. A later
// server's code this release does not list is kept as sent, and means only
// that the call was refused.
export type WorkerGatewayErrorCode = ApiErrorCode | (string & {});

/**
 * A call the gateway answered with something other than success. `code` is
 * null when the answer was not an API error body at all — a proxy page, an
 * unrouted path, or a socket that never produced one.
 */
export class WorkerGatewayRequestError extends AppError {
  constructor(
    readonly status: number,
    readonly code: WorkerGatewayErrorCode | null,
    message: string,
    /** As the gateway answered, which read it from the error table. */
    readonly retryable: boolean,
    /** The error body's `details`, as the gateway sent it. */
    readonly details?: unknown,
  ) {
    super(
      isErrorCode(code) ? ERROR_DEFINITIONS[code].category : "outside",
      message,
    );
  }
}

/** Codes that mean this attempt no longer owns the session and must stop. */
const OWNERSHIP_LOST_CODES: ReadonlySet<WorkerGatewayErrorCode> =
  new Set<WorkerGatewayErrorCode>([
    "LEASE_EXPIRED",
    "STALE_EPOCH",
    "FORBIDDEN",
    "UNAUTHORIZED",
  ]);

export function isOwnershipLost(error: unknown): boolean {
  return (
    error instanceof WorkerGatewayRequestError &&
    error.code !== null &&
    OWNERSHIP_LOST_CODES.has(error.code)
  );
}

export function isRetryable(error: unknown): boolean {
  return (
    error instanceof WorkerGatewayRequestError &&
    error.retryable &&
    !isOwnershipLost(error)
  );
}
