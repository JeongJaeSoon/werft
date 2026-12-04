import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  AdditionalWorkspaceRepository,
  AllowCheckRequest,
  AllowCheckResponse,
  ApiErrorCode,
  AppendEventsRequest,
  AppendEventsResponse,
  ApprovalPlace,
  AttemptId,
  AttemptState,
  BootstrapClaimRequest,
  BootstrapClaimResponse,
  CheckpointCommitRequest,
  CheckpointCommitResponse,
  CheckpointRequest,
  CheckpointRequestResponse,
  ClaimGit,
  ClaimGitAuthor,
  ClaimTelemetry,
  FinalizeRequest,
  FinalizeResponse,
  GitHubMcpTool,
  GitHubPackagesRegistry,
  HeartbeatRequest,
  HeartbeatResponse,
  InstallationHostsHeldReason,
  InvalidateApprovalCheckpointRequest,
  InvalidateApprovalCheckpointResponse,
  MemoryFilesRequest,
  MemoryFilesResponse,
  MemoryHarvestRequest,
  MemoryHarvestResponse,
  ModelCutCause,
  NextInputRequest,
  NextInputResponse,
  ParkDeclinedRequest,
  ParkDeclinedResponse,
  PendingControlRequest,
  PendingControlResponse,
  PostSessionAnswerRequest,
  ProtectedCommitsRequest,
  ProtectedCommitsResponse,
  RegisterPendingRequest,
  RegisterPendingResponse,
  ReleaseRequest,
  ReleaseResponse,
  RepositoryAttachOrder,
  RepositoryPinsRequest,
  RepositoryPinsResponse,
  RequestParkRequest,
  RequestParkResponse,
  RestorePlanRequest,
  RestorePlanResponse,
  RuntimeConfig,
  SessionAllowRequest,
  SessionAllowResponse,
  SessionId,
  TraceContentMode,
  WorkerCapabilities,
  WorkerEvent,
  WorkerReadyRequest,
  WorkerReadyResponse,
  WorkerScope,
} from "@werft-ai/contracts";
import {
  authorizationSubjectSchema,
  CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  conversationCallIdSchema,
  DEFAULT_WORKSPACE_ENFORCE,
  EGRESS_PACKAGES_OFF_REASON,
  EGRESS_TURN_STOPPED_REASON,
  ENGINE_COAUTHOR_EMAILS,
  GITHUB_MCP_SERVER,
  githubMcpToolNames,
  githubRefusalStatus,
  IMAGE_GIT_AUTHOR,
  MAX_RESTORE_CONFIGS,
  type RuntimeKind,
  repositoryInstructionsOn,
  sanitizeToolDecision,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import type { RuntimeFingerprint } from "@werft-ai/runtime-core";
import { messageOf } from "@werft-ai/runtime-core";
import {
  type AuthorizationPolicy,
  AuthorizationUndecidedError,
  type CallerLimitDimension,
  callerLimitedMessage,
} from "../access-control/index.ts";
import type { CommitAttributionLedger } from "../action/ports/commit-attributions.ts";
import { repoRefOf } from "../action/ports/forge.ts";
import type {
  SessionAttributionRecord,
  SessionAttributionStore,
} from "../action/ports/session-attribution.ts";
import {
  type CatalogConnection,
  type ClaimedMcpServer,
  type ConnectionNetwork,
  claimCatalogOf,
  connectionModels,
  connectionOf,
  type EgressUpstream,
  type InstalledEngine,
  providerUpstreamOf,
  repositoryBinding,
  repositoryUpstreamOf,
  runtimeConfigWithMcp,
  type SessionCatalog,
  storedRuntimeRuns,
  trustedGitHubTools,
  withoutDeniedTools,
} from "../catalog/index.ts";
import {
  type CheckpointRequestDecision,
  checkpointPendingReason,
  own,
  type RestoreFallback,
  type RestorePlan,
  type RestorePlanResult,
  sessionObjectPrefix,
} from "../checkpoints/index.ts";
import type { CheckpointPointer } from "../checkpoints/ports/checkpoint-store.ts";
import type {
  CheckpointOutputObject,
  CheckpointVerifier,
} from "../checkpoints/ports/checkpoint-verifier.ts";
import {
  type AttachedSkill,
  attachedMcpServers,
  attachedSkills,
  BundleIntegrityError,
} from "../extensions/index.ts";
import type { GitHubConnectionResolver } from "../github/index.ts";
import {
  allowedOwners,
  createGitHubPackagesEgress,
  isGitHubNpmTarball,
} from "../github/index.ts";
import {
  type GitHubGate,
  GitHubGateError,
  type GitHubGrant,
} from "../github/ports/github-gate.ts";
import type { GitHubMcpStore } from "../github/ports/github-mcp.ts";
import type { GitHubPackagesStore } from "../github/ports/github-packages.ts";
import {
  budgetExceeded,
  CONVERSATION_CALL_TOKEN_PREFIX,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  type ConversationCallStore,
  type ConversationTurnCallAuthorization,
  conversationCallReserve,
  hashConversationCallToken,
  PRICE_VERSION,
  type PricedBy,
  type ProviderUsage,
  priceJudgmentUsage,
  priceSettledUsage,
  readSetting,
  type SessionBudget,
  type Setting,
} from "../limits/index.ts";
import type { MemoryService } from "../memory/index.ts";
import type {
  ClaimInput as ClaimInputOf,
  EgressBindings,
  EgressIssue,
  EgressPurpose,
  FenceRejection,
  FinalizeResult,
  ResolvedCredential,
  WorkerBinding,
  WorkerFence,
  WorkerUnitOfWork,
} from "../ports/worker-unit-of-work.ts";
import {
  appBotAuthor,
  claimGitOf,
  coAuthorOfLink,
  hashJudgmentToken,
  hashTitleToken,
  JUDGMENT_TOKEN_PREFIX,
  type JudgeConnections,
  type JudgmentEgressStore,
  type NeutralizeEvent,
  neutralFieldsOf,
  type SessionTitler,
  TITLE_MAX_TOKENS,
  TITLE_PROVIDER_PATH,
  TITLE_TOKEN_PREFIX,
  titleRun,
} from "../sessions/index.ts";
import type {
  ApprovalCheckpointCommit,
  TimedParkSettings,
  WorkerPendingStore,
} from "../sessions/ports/pending-requests.ts";
import type {
  RepositoryAttachmentStore,
  RepositoryPinStore,
} from "../sessions/ports/repository-attachments.ts";
import type { SessionPlaceObserver } from "../sessions/ports/session-place-observer.ts";
import type { SessionTitleStore } from "../sessions/ports/session-title-store.ts";
import { hashToken } from "../token-hash.ts";
import {
  appendNew,
  legacyConfigsFromRow,
  servedLegacyConfig,
} from "./legacy-runtime-configs.ts";
import {
  builtinMcpServers,
  createMcpEgressRoute,
  sessionAttachmentsOf,
} from "./mcp-egress/builtin-mcp-servers.ts";
import {
  createMcpEgress,
  type McpEgressRequest,
} from "./mcp-egress/mcp-egress.ts";
import {
  createWorkspaceMcpEgress,
  type WorkspaceMcpCallCredential,
} from "./mcp-egress/workspace-mcp-egress.ts";
import {
  GITHUB_PACKAGE_REGISTRIES,
  PACKAGES_BINDING,
  type PackageRegistry,
  PUBLIC_PACKAGE_REGISTRIES,
} from "./package-registries.ts";
import type { McpEgressStore } from "./ports/mcp-egress.ts";
import type { WorkspaceMcpEgressStore } from "./ports/workspace-mcp-egress.ts";
import {
  PRIVATE_UPSTREAM_REFUSALS,
  type PrivateUpstreamGate,
  type ProxyReads,
  PUBLIC_UPSTREAM_UNDECIDED,
  type PublicUpstreamGate,
  proxyReads,
  publicDenied,
  publicDenyAsked,
  registeredUpstream,
} from "./private-upstream.ts";
import { runtimeConfigOfSpec } from "./runtime-config-of-spec.ts";

// The repository binding of a session without a repository of its own:
// its repository route reaches only attached ones, each through the gate.
const ATTACHED_ONLY_BINDING = "attached-only";

export type WorkerGatewayStatus = 400 | 401 | 403 | 404 | 409 | 503;

// A heartbeat says the attempt is alive. "allocated" would walk the attempt
// back to the state a claim leaves behind, which reopens the one-shot
// bootstrap replay; the terminal states belong to release and to the
// backend's own observation, not to a self-report.
export const HEARTBEAT_STATES = new Set<AttemptState>([
  "starting",
  "running",
  "draining",
]);

export class WorkerGatewayError extends Error {
  constructor(
    readonly status: WorkerGatewayStatus,
    readonly code: ApiErrorCode,
    message: string,
    readonly retryable = false,
    readonly receiptId?: string,
    readonly reasonCode?: string,
    // Sent as Retry-After.
    readonly retryAfterSeconds?: number,
    // More of the refusal for the proxy, beside the reason code.
    readonly details?: Readonly<Record<string, string | null>>,
  ) {
    super(message);
  }
}

/** The public registries switch of a session's agent, as it stands. */
export type PackagesSwitch = {
  enabled: boolean;
  /** Null for a session with no agent. */
  agentId: string | null;
  agentStatus: string | null;
};

/**
 * Why a session has the public registries off, which the proxy words for
 * the worker: an admin can turn the switch on only for an active agent.
 */
function packagesOffCause(packages: PackagesSwitch): string {
  if (packages.agentId === null) return "no_agent";
  if (packages.agentStatus === "archived") return "agent_deleted";
  if (packages.agentStatus === "paused") return "agent_paused";
  return "switched_off";
}

// The caller as the route layer established it from the bearer token.
export type WorkerPrincipal = Exclude<ResolvedCredential, null>;

/**
 * The server side of the checkpoint protocol, which `CheckpointService`
 * satisfies. Separate from the verifier so a composition without an object
 * store can still bind the gateway: it then answers every checkpoint request
 * and restore plan with CHECKPOINT_UNAVAILABLE instead of guessing.
 */
export type CheckpointProtocol = {
  /**
   * The workspace commits of the session's recent confirmed checkpoints.
   * Optional so a protocol that cannot answer says so: the route then
   * answers CHECKPOINT_UNAVAILABLE, never an empty (nothing protected) list.
   */
  protectedCommits?(input: {
    sessionId: string;
    pointer: CheckpointPointer | null;
  }): Promise<string[]>;
  requestCheckpoint(input: {
    attemptId: string;
    preparation: CheckpointRequest["preparation"];
    sessionId: string;
    pointer: CheckpointPointer | null;
  }): Promise<CheckpointRequestDecision>;
  getRestorePlan(input: {
    runtime: {
      cliVersion: string;
      engine: string;
      profileSha256: string;
      sdkVersion: string;
    };
    alternateProfileSha256s?: readonly string[];
    sessionId: string;
    pointer: CheckpointPointer | null;
  }): Promise<RestorePlanResult>;
};

/**
 * What the gateway needs to say about tracing, owned here so the gateway
 * depends on no tracing package. A workspace's content mode can only lower the
 * installation's ceiling, which is the source's job to enforce.
 */
export interface ClaimTelemetrySource {
  claim(workspaceContentMode?: TraceContentMode): ClaimTelemetry;
  /** Undefined while tracing is off. */
  contentMode(
    workspaceContentMode?: TraceContentMode,
  ): TraceContentMode | undefined;
}

export type WorkerGatewayOptions = {
  /** Read at each claim; a claim that cannot read it is a retryable 503. */
  workspaceEnforce?: Setting<"warn" | "fail" | "off">;
  /** What one checkpoint may pin of the workspace; read as `workspaceEnforce`. */
  checkpointWorkspaceLimitBytes?: Setting<number>;
  /** How long a heartbeat extends the lease. */
  leaseTtlMs: number;
  /**
   * Past it a session is dispatched nothing new. Read at each claim,
   * exchange, input and finalize, so a saved change applies to the next
   * one; one that cannot read it is a retryable 503.
   */
  sessionBudget: Setting<SessionBudget>;
  /** Lifetime of the session token handed out by bootstrapClaim. */
  sessionTokenTtlMs?: number;
  /**
   * How long a registered permission or question takes answers (30 minutes
   * by default). The worker is told what is left, never a deadline. A
   * function is asked at each registration, so a saved change applies to
   * the next one; when it fails, the registration is a retryable 503.
   */
  pendingTtlMs?: number | (() => Promise<number>);
  /**
   * The installation's timed-park waits, or null while timed parks are off.
   * Asked only for a registration from a worker that parks on a timer; a
   * failed read registers it with the live wait alone, as when off.
   */
  timedPark?: () => Promise<TimedParkSettings | null>;
  /** Upper bound on nextInput long-polling. */
  maxWaitMs?: number;
  /** Once aborted, nextInput answers with what it has instead of waiting. */
  stopWaiting?: AbortSignal;
  /**
   * How often a waiting nextInput asks again: 250 ms, or 5 s while a
   * `wakeup` is listening, when it only bounds what no notification
   * announces.
   */
  pollIntervalMs?: number;
  now?: () => Date;
  /** Resolves early when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

export const DEFAULT_LEASE_TTL_MS = 30_000;
const DEFAULT_SESSION_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_NONCE_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_PENDING_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_WAIT_MS = 25_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_NOTIFIED_POLL_INTERVAL_MS = 5_000;

export const hashWorkerToken = hashToken;

/**
 * What a launched resource is labelled with so a later pass can tell which
 * credential it holds without reading the credential: a digest of the hash
 * the registry stores, so the registry can compute it from its own column
 * and the label is never the column's lookup key itself. Labels are readable
 * by anyone on the daemon; this reveals nothing the plaintext env var next
 * to it does not already.
 */
export function launchNonceFingerprint(nonceHash: Uint8Array): string {
  return createHash("sha256").update(nonceHash).digest("hex");
}

export function generateLaunchNonce(): string {
  return `wln_${randomBytes(32).toString("base64url")}`;
}

function generateSessionToken(): string {
  return `wsc_${randomBytes(32).toString("base64url")}`;
}

// Prefixes say which route a token is for when one turns up in a log or an
// event; the gateway never trusts them, the stored purpose decides.
const EGRESS_TOKEN_PREFIXES: Record<EgressPurpose, string> = {
  provider: "wep",
  repository: "wer",
  object_store: "weo",
  mcp: "wem",
  packages: "wek",
};

function generateEgressToken(purpose: EgressPurpose): string {
  return `${EGRESS_TOKEN_PREFIXES[purpose]}_${randomBytes(32).toString("base64url")}`;
}

// Not an EgressPurpose: the token is a lookup key the proxy reports a
// refusal with, and no route authorizes it.
function generateEgressReportToken(): string {
  return `wed_${randomBytes(32).toString("base64url")}`;
}

/** What the egress proxy is told to do with one authorized request. */
export type EgressGrant = {
  session_id: string;
  attempt_id: string;
  upstream: EgressUpstream;
  /**
   * A public registry's grant: the proxy holds back releases younger than
   * this many days. A proxy from before ignores it.
   */
  min_release_age_days?: number;
  /**
   * The one request the grant covers, which the proxy holds the body to: a
   * title call's path, model and output cap. A proxy from before ignores it.
   */
  request_limits?: { path: string; model: string; max_tokens: number };
};

/**
 * The judgment route's grant: no session or attempt, so a proxy from before
 * judgment grants, which requires both, refuses it rather than charging a
 * session.
 */
export type JudgmentEgressGrant = {
  judgment_id: string;
  upstream: EgressUpstream;
};

/**
 * A call a conversation turn's permit was refused: nothing was reserved, and
 * the permit keeps why. The authorizer logs it and refuses the request.
 */
export type ConversationTurnCallRefused = Extract<
  ConversationTurnCallAuthorization,
  { outcome: "refused" | "concurrency_limited" | "turn_limited" }
>;

/**
 * A conversation call's grant: no session or attempt either, so a proxy from
 * before it refuses it. Its one request's limits, the request's bytes among
 * them, are what the call's reservation was priced at.
 */
export type ConversationCallEgressGrant = {
  conversation_call_id: string;
  upstream: EgressUpstream;
  request_limits: {
    path: string;
    model: string;
    max_tokens: number;
    max_request_bytes: number;
  };
};

function claimedExtensionsOf(
  pinned: readonly AttachedSkill[],
): RuntimeConfig["extensions"] {
  return pinned.length === 0
    ? undefined
    : pinned.map(({ name, digest, scope, pluginName }) => ({
        name,
        digest,
        scope,
        ...(pluginName === undefined ? {} : { plugin_name: pluginName }),
      }));
}

function withExtensions(
  config: RuntimeConfig,
  extensions: RuntimeConfig["extensions"],
): RuntimeConfig {
  return extensions === undefined ? config : { ...config, extensions };
}

function withRestoreExtensions(
  restore: { restore_runtime_configs?: RuntimeConfig[] },
  extensions: RuntimeConfig["extensions"],
): { restore_runtime_configs?: RuntimeConfig[] } {
  return restore.restore_runtime_configs === undefined
    ? restore
    : {
        restore_runtime_configs: restore.restore_runtime_configs.map((config) =>
          withExtensions(config, extensions),
        ),
      };
}

// A worker that announced `repository_instructions` is handed the project
// settings switch by that name; any other gets `claude_md`, the only one it
// parses. The value is the same, so no fingerprint moves with the name.
export function withSettingsNamedFor(
  config: RuntimeConfig,
  neutral: boolean,
): RuntimeConfig {
  const settings = config.project_settings;
  if (!neutral || settings === undefined) return config;
  return {
    ...config,
    project_settings: {
      repository_instructions: repositoryInstructionsOn(settings),
    },
  };
}

function withRestoreSettingsNamedFor(
  restore: { restore_runtime_configs?: RuntimeConfig[] },
  neutral: boolean,
): { restore_runtime_configs?: RuntimeConfig[] } {
  return restore.restore_runtime_configs === undefined
    ? restore
    : {
        restore_runtime_configs: restore.restore_runtime_configs.map((config) =>
          withSettingsNamedFor(config, neutral),
        ),
      };
}

/**
 * The built-in `github` server's tools in the order sessions gained them: the
 * tools it had at migration 0270, which emptied `sessions` and with it every
 * earlier checkpoint, then one entry per change that added some. A
 * checkpoint's digest hashes the whole tool list, so one taken before an
 * addition matches only the list without that addition and every later one.
 * A new tool is appended here as its own entry.
 */
export const GITHUB_TOOL_ADDITIONS: readonly (readonly GitHubMcpTool[])[] = [
  [
    "request_push",
    "open_pull_request",
    "get_push_request",
    "update_pull_request",
    "comment_pull_request",
    "close_pull_request",
    "reopen_pull_request",
    "merge_pull_request",
    "dispatch_workflow",
    "get_workflow_run",
    "rerun_workflow",
    "submit_review",
    "list_repositories",
    "attach_repository",
  ],
  ["get_pull_request"],
  ["get_ci_status"],
];

/** The server as it was before each addition it holds, newest first. */
export function earlierGitHubServers(
  server: ClaimedMcpServer,
  additions: readonly (readonly GitHubMcpTool[])[] = GITHUB_TOOL_ADDITIONS,
): ClaimedMcpServer[] {
  const later = new Set<string>();
  let held = server.tools.length;
  return additions
    .slice(1)
    .reverse()
    .flatMap((added) => {
      for (const tool of githubMcpToolNames(added)) later.add(tool);
      const earlier = (tools: readonly string[]) =>
        tools.filter((tool) => !later.has(tool));
      const tools = earlier(server.tools);
      // An addition this server never held leaves the list of the one after.
      if (tools.length === held) return [];
      held = tools.length;
      return [
        {
          ...server,
          tools,
          ...(server.trusted === undefined
            ? {}
            : { trusted: earlier(server.trusted) }),
        },
      ];
    });
}

function fenceOf(scope: WorkerScope): WorkerFence {
  return {
    sessionId: scope.session_id,
    attemptId: scope.attempt_id,
    leaseEpoch: scope.lease_epoch,
    executionGeneration: scope.execution_generation,
    authRevision: scope.auth_revision,
  };
}

/**
 * The answer as the polling worker can parse it. A permission answer's
 * `remember` goes only to an image that keeps it bound to its giver
 * (`session_allow_check`): any other would hand the rule to its engine,
 * which then allows every call it covers whoever gave it, or refuse the
 * field with the whole response. It gets the plain allow the person also gave.
 */
function withoutUnparsedRemember(
  answer: PostSessionAnswerRequest,
  capabilities: WorkerCapabilities | undefined,
): PostSessionAnswerRequest {
  if (
    answer.kind !== "permission" ||
    answer.remember === undefined ||
    capabilities?.session_allow_check === true
  ) {
    return answer;
  }
  const { remember: _remember, ...plain } = answer;
  return plain;
}

function rejected(rejection: FenceRejection): never {
  if (rejection.outcome === "lease_expired") {
    throw new WorkerGatewayError(
      409,
      "LEASE_EXPIRED",
      "Lease expired; the attempt must stop writing",
    );
  }
  throw new WorkerGatewayError(
    409,
    "STALE_EPOCH",
    "Another epoch owns this session",
  );
}

/**
 * The checkpoint service answers a bad checkpoint with a verdict and throws
 * only when it could not reach a verdict: S3, git or the manifest read
 * failed underneath it. Left alone, that throw becomes a non-retryable 500
 * and the worker abandons a checkpoint that may be perfectly healthy.
 */
async function checkpointInfrastructure<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof WorkerGatewayError) throw error;
    throw new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      `Checkpoint storage could not be read: ${messageOf(error)}`,
      true,
    );
  }
}

// Both the replay lookup and the commit answer in the same shape.
const FIRST_TURN_ID = "1";

function finalizeAnswer(result: FinalizeResult): FinalizeResponse {
  switch (result.outcome) {
    case "turn_not_found":
      throw new WorkerGatewayError(
        404,
        "NOT_FOUND",
        "Turn is not delivered to this attempt",
      );
    case "finalize_conflict":
      throw new WorkerGatewayError(
        409,
        "IDEMPOTENCY_CONFLICT",
        "Turn already finalized under a different finalize_key or body",
      );
    case "checkpoint_rejected":
      throw new WorkerGatewayError(
        409,
        "CHECKPOINT_UNAVAILABLE",
        `Checkpoint rejected: ${result.reason}`,
      );
    case "checkpoint_conflict":
      throw new WorkerGatewayError(
        409,
        "REVISION_CONFLICT",
        `The checkpoint pointer stands at ${result.currentRevision ?? "none"}; request the next revision and upload again`,
      );
    case "checkpoint_required":
      throw new WorkerGatewayError(
        409,
        "CHECKPOINT_UNAVAILABLE",
        `Session cannot be checkpointed: ${result.reason}; a completed turn is recorded only with a verified checkpoint`,
      );
    case "events_incomplete":
      throw new WorkerGatewayError(
        409,
        "REVISION_CONFLICT",
        `Events are durable through source_sequence ${result.acceptedThrough}, not final_source_sequence; append the tail from ${result.acceptedThrough + 1} before finalizing`,
      );
    case "finalized":
    case "replayed":
      return {
        turn_id: result.result.turnId,
        status: result.result.status,
        checkpoint_revision: result.result.checkpointRevision,
      };
    default:
      return rejected(result);
  }
}

function versionOnWire(object: { version?: string }): { version?: string } {
  return object.version === undefined ? {} : { version: object.version };
}

/** The service's restore plan as the worker protocol answers it. */
export function restorePlanOnWire(
  result: RestorePlanResult,
): RestorePlanResponse {
  switch (result.status) {
    case "none":
      return { status: "none" };
    case "unavailable":
      return {
        status: "unavailable",
        code: result.code,
        reason: result.reason,
      };
    case "incompatible":
      return {
        status: "incompatible",
        code: result.code,
        mismatches: result.mismatches.map((mismatch) => ({ ...mismatch })),
        ...(result.fallback === undefined
          ? {}
          : {
              fallback: {
                ...fallbackOnWire(result.fallback),
                revision: result.fallback.revision,
              },
            }),
      };
    default:
      return planOnWire(result.plan);
  }
}

function planOnWire(plan: RestorePlan): RestorePlanResponse {
  return {
    status: "ready",
    plan: {
      revision: plan.revision,
      manifest_ref: plan.manifestRef,
      manifest_sha256: plan.manifestSha256,
      ...(plan.manifestVersion === undefined
        ? {}
        : { manifest_version: plan.manifestVersion }),
      engine: plan.engine,
      resume: plan.resume,
      cwd: plan.cwd,
      git_commit: plan.gitCommit,
      artifacts: plan.artifacts.map((artifact) =>
        artifact.kind === "workspace_untracked"
          ? {
              kind: artifact.kind,
              label: artifact.label,
              objects: artifact.objects.map((object) => ({
                key: object.key,
                bytes: object.bytes,
                sha256: object.sha256,
                ...versionOnWire(object),
                path: object.path,
                ...(object.offset === undefined
                  ? {}
                  : { offset: object.offset }),
                ...(object.executable === true ? { executable: true } : {}),
              })),
            }
          : {
              kind: artifact.kind,
              label: artifact.label,
              objects: artifact.objects.map((object) => ({
                key: object.key,
                bytes: object.bytes,
                sha256: object.sha256,
                ...versionOnWire(object),
              })),
            },
      ),
      object_keys: [...plan.objectKeys],
      ...(plan.fallback === undefined
        ? {}
        : { fallback: fallbackOnWire(plan.fallback) }),
    },
  };
}

function fallbackOnWire(fallback: RestoreFallback) {
  return {
    pointer_revision: fallback.pointerRevision,
    skipped: fallback.skipped.map((skip) => ({
      revision: skip.revision,
      reason: skip.reason,
    })),
  };
}

export function createWorkerGateway(deps: {
  work: WorkerUnitOfWork;
  catalog: SessionCatalog;
  // The engines this build installs: a worker of another (an older image)
  // is bound to nothing, and so is a session of a runtime none of them
  // runs; a token an older replica gave one is handed no input. Absent, any
  // engine is.
  engines?: readonly InstalledEngine[];
  checkpoints: CheckpointVerifier;
  // Absent when no object store is configured; see CheckpointProtocol.
  checkpointProtocol?: CheckpointProtocol;
  // Ends a nextInput's wait when its session is notified (a turn queued, a
  // drain asked for or begun). Absent, or while it is not listening, the
  // poll asks again as often as it always did.
  wakeup?: {
    readonly listening: boolean;
    wait(sessionId: string, signal: AbortSignal): Promise<void>;
  };
  // Absent, the pending routes answer 404 and the worker denies what it
  // cannot put to anyone; heartbeat then never reports an answer waiting.
  pending?: WorkerPendingStore;
  // Where a request the turn is about to register was asked, when no one
  // may answer it there; null when someone may. Absent, every request waits
  // for an answer or its expiry.
  noApprover?: (turn: {
    sessionId: string;
    attemptId: string;
    turnId: string;
  }) => Promise<{ place: ApprovalPlace } | null>;
  // Issues the credential of a GitHub repository. Absent, a repository
  // whose credential GitHub issues (`github_app`) is refused.
  github?: GitHubGate;
  // Absent, the route of a name neither built in nor a workspace server
  // is 503: nothing can write the retired catalog server's receipt.
  mcp?: McpEgressStore;
  // Absent, a workspace server's route is refused; the retired catalog
  // server's and `github` stay as they are.
  workspaceMcp?: {
    store: WorkspaceMcpEgressStore;
    credentialFor: (
      workspaceId: string,
      serverId: string,
    ) => Promise<WorkspaceMcpCallCredential | null>;
    /** Where the operator's credential allowlists put a server's URL. */
    operatorListed?: (url: string) => "public" | "private" | null;
    /** A server registered as public, judged again on every exchange. */
    publicUpstream?: PublicUpstreamGate;
    /** Asks Slack again about a session's channels told so long ago. */
    observePlace?: SessionPlaceObserver;
  };
  onMcpReceiptError?: (error: unknown) => void;
  // Called when the note on why a model was cut could not be written; the
  // cut stands either way, and a lost note is not retried by a later regrant.
  onModelCutError?: (
    error: unknown,
    cut: { sessionId: string; attemptId: string },
  ) => void;
  // A call refused because a person stopped the turn its attempt was running:
  // the record of it, never a failure of the worker or the platform.
  onTurnStopped?: (refused: {
    sessionId: string;
    attemptId: string;
    purpose: EgressPurpose;
  }) => void;
  onToolAudit?: (finding: {
    sessionId: string;
    attemptId: string;
    dropped: number;
    conflicts: number;
    unverified: number;
  }) => void;
  extensions?: {
    archive(workspaceId: string, digest: string): Promise<Uint8Array | null>;
  };
  // Absent, the built-in `github` MCP route is refused.
  githubMcp?: { store: GitHubMcpStore; grantKey: Uint8Array };
  // The built-in `werft` server: the key its grants are signed with, and
  // the tools it serves, by its own names. Absent, its route is refused and
  // a claim names it with no tools; a worker that announced `werft_mcp` is
  // given it either way.
  werftMcp?: { grantKey: Uint8Array; tools: readonly string[] };
  // Absent, no attachment reaches a worker and its reports are dropped.
  attachments?: Pick<RepositoryAttachmentStore, "pending" | "settle">;
  // Absent, a worker fetches every attached repository at its branch tip,
  // and `/repository-pins` keeps nothing.
  repositoryPins?: RepositoryPinStore;
  // Absent, no claim names a memory folder and `/memory-files` hands none:
  // every engine's own memory stays off.
  memory?: Pick<MemoryService, "sessionMounts" | "mountFolder" | "harvestTurn">;
  // Absent or 0, the public registries are relayed as they answer; else
  // the proxy holds back releases younger than this many days.
  packagesMinReleaseAgeDays?: number;
  // Whether the session's agent has the public registries on, asked on
  // every request so a switch turned off holds at the next one. Absent,
  // every session reaches them.
  packagesSwitch?: (sessionId: string) => Promise<PackagesSwitch>;
  // Absent, the GitHub Packages registries refuse every request and a
  // claim names no GitHub owners.
  githubPackages?: {
    store: GitHubPackagesStore;
    upstreams?: Partial<Record<GitHubPackagesRegistry, string>>;
  };
  // Absent, a session keeps the title cut from its first message.
  titles?: { store: SessionTitleStore; titler: SessionTitler };
  // Absent, a conversation call's token is refused like any unknown one.
  conversationCalls?: { store: ConversationCallStore };
  // Absent, the judgment route is refused. `upstream` reaches the judge a
  // connection names; absent, or null for that connection, the route is
  // unavailable.
  judgments?: {
    store: JudgmentEgressStore;
    upstream?: JudgeConnections["upstream"];
    network?: JudgeConnections["network"];
  };
  // Absent, a connection registered as private is granted without the mark,
  // and the proxy's own lists decide as they did before it.
  privateUpstream?: PrivateUpstreamGate;
  // A model or judge connection that is not private, judged again on every
  // grant: a name registered as public may since answer with one of the
  // installation's own addresses, which the proxy's public rules would let
  // through. Absent, such a grant goes as it is.
  publicUpstream?: PublicUpstreamGate;
  // Told when a session's model call is held for the installation's own
  // addresses while `publicUpstream.stuck` says they have been untold past
  // a restart's window, a public endpoint waiting on them or a private one
  // not granted without them; its record is the session's. Not awaited.
  onInstallationHostsHeld?: (held: {
    sessionId: string;
    attemptId: string;
    cause: string | null;
    reason: InstallationHostsHeldReason;
  }) => Promise<unknown>;
  // Resolves once `catalog` holds the installation settings at least at the
  // generation stored when it was called; rejects with the store's own error
  // when it cannot. The provider and judgment routes wait on it before they
  // read or write anything for the token, the attempt fence included.
  // Absent, the catalog is taken as it is.
  settingsCaughtUp?: () => Promise<void>;
  // Absent, `/session-allow` stands for nothing and every call is asked.
  authorization?: AuthorizationPolicy;
  // Absent, events are stored without the engine-neutral fields beside them.
  neutralize?: NeutralizeEvent;
  // Absent, a claim carries no `git` and the worker adds no commit trailer.
  attribution?: {
    store: Pick<SessionAttributionStore, "attribution" | "githubLinkOf">;
    // Absent, a claim's commit values are not kept and a push is not checked
    // against them.
    ledger?: CommitAttributionLedger;
    consoleOrigin: string | null;
    // The numeric id of an App's bot user; null when GitHub does not say.
    // Absent, a claim names no commit author and the image's default stays.
    appBotUserId?: (app: {
      slug: string;
      apiBase: string;
    }) => Promise<string | null>;
    // Pins an unpinned primary repository at claim (decision D11). Absent,
    // such a session's commits keep the image's author.
    commitPin?: {
      resolver: Pick<GitHubConnectionResolver, "resolve">;
      // The pin a claim needed was not made; the claim went on regardless.
      onFailed: (failure: {
        sessionId: string;
        repositoryId: string;
        reason: string;
      }) => void;
    };
  };
  // Absent, a claim carries no `telemetry` and a nextInput no `content_mode`:
  // the worker reads both as tracing off.
  telemetry?: ClaimTelemetrySource;
  options: WorkerGatewayOptions;
}) {
  const { work, catalog, checkpoints, pending, neutralize } = deps;

  // The session's config as its spec says, with the platform prompt its row
  // holds, which a checkpoint's fingerprint holds whichever config made it.
  function specConfigOf(
    binding: Pick<
      WorkerBinding,
      "spec" | "platformPrompt" | "repository" | "callerToolsDeny"
    >,
    providerToken: string,
  ): RuntimeConfig {
    const config = runtimeConfigOfSpec(
      binding.spec,
      providerToken,
      binding.repository !== null,
    );
    const tools = withoutDeniedTools(config.tools, binding.callerToolsDeny);
    const limited = tools === config.tools ? config : { ...config, tools };
    const prompt = binding.platformPrompt;
    return prompt ? { ...limited, platform_prompt: prompt } : limited;
  }

  // Only a primary repository on a console App: the App it is pinned to
  // pushes and opens its pull requests, so that App's bot wrote the commits
  // (decision D11). Undefined leaves the field off the claim; null tells the
  // worker to use the image's author.
  async function gitAuthorOf(
    attribution: (typeof deps)["attribution"],
    record: SessionAttributionRecord | null | undefined,
    sessionId: string,
    repositoryId: string | null,
  ): Promise<ClaimGitAuthor | null | undefined> {
    const lookUp = attribution?.appBotUserId;
    if (attribution === undefined || lookUp === undefined) return undefined;
    const entry =
      repositoryId === null
        ? undefined
        : own(catalog.repositories, repositoryId);
    if (
      record == null ||
      repositoryId === null ||
      entry?.auth === undefined ||
      !("registered" in entry.auth)
    ) {
      return null;
    }
    const app = record.authorPinned
      ? record.authorApp
      : await pinAtClaim(attribution, sessionId, repositoryId, entry.url);
    if (app === null) return null;
    const botUserId = await lookUp(app).catch(() => null);
    return botUserId === null ? null : appBotAuthor(app.slug, botUserId);
  }

  // What this claim asks the session's commits to carry, kept so a push is
  // judged by what the server issued. A claim without `git` or `git_author`
  // (an API from before them) asks for nothing checkable. A failed write fails
  // the claim, after the claim itself has committed. A transient storage error
  // answers 503 and the worker claims again; any other error, such as the
  // table missing before migration 0232, answers a non-retryable
  // INTERNAL_ERROR, the worker leaves, and the session returns to the queue
  // through the startup-failure backoff. Swallowing the error would leave a
  // session with no bundle, and a session with none is not checked at push.
  async function recordIssuedAttribution(
    sessionId: string,
    git: ClaimGit | undefined,
    gitAuthor: ClaimGitAuthor | null | undefined,
  ): Promise<void> {
    const ledger = deps.attribution?.ledger;
    if (ledger === undefined || git === undefined || gitAuthor === undefined) {
      return;
    }
    const author = gitAuthor ?? IMAGE_GIT_AUTHOR;
    const agentSession = git.session_url ?? sessionId;
    await ledger.record(sessionId, {
      author,
      coAuthor: git.co_author ?? null,
      agentSession,
    });
    // An author the claim now names (the App's bot lookup can differ between
    // claims) goes with the co-authors earlier turns were issued, none
    // included, as a repair
    // under this claim remakes their commits with this author.
    const seen = new Set<string>();
    for (const { coAuthor } of await ledger.list(sessionId)) {
      const key =
        coAuthor === null ? "" : `${coAuthor.name}\n${coAuthor.email}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await ledger.record(sessionId, { author, coAuthor, agentSession });
    }
  }

  // The bundles the push check will accept, as the ledger holds them: a worker
  // that restarted has lost the earlier turns' and its own check would refuse
  // a commit the push check accepts.
  async function issuedBundlesOf(sessionId: string) {
    const ledger = deps.attribution?.ledger;
    if (ledger === undefined) return [];
    return (await ledger.list(sessionId)).slice(0, 5000).map((bundle) => ({
      author: { name: bundle.author.name, email: bundle.author.email },
      co_author:
        bundle.coAuthor === null
          ? null
          : { name: bundle.coAuthor.name, email: bundle.coAuthor.email },
      agent_session: bundle.agentSession,
    }));
  }

  // The co-author a turn's commits name is the turn's requester, not the
  // session's starter, read now so a link made since shows from this turn on.
  // Recorded with the issued values before the worker is told, so a push never
  // sees a commit of this turn carry a co-author the server did not issue. A
  // redelivered turn records the same bundle again, which is one row. Undefined
  // without attribution, which leaves the claim's value in force.
  async function turnCoAuthor(
    sessionId: string,
    actorId: string | null,
  ): Promise<{ name: string; email: string } | null | undefined> {
    const attribution = deps.attribution;
    if (attribution === undefined) return undefined;
    const link =
      actorId === null
        ? null
        : await attribution.store.githubLinkOf(sessionId, actorId);
    const coAuthor = coAuthorOfLink(link);
    await attribution.ledger?.recordTurnCoAuthor(sessionId, coAuthor);
    return coAuthor;
  }

  // A primary repository with no author pin yet gets the one a token issue
  // would leave, chosen the same way, so the commits' bot is the pull
  // request's. Whatever stops it leaves the image's author: the claim is
  // never held up for it.
  async function pinAtClaim(
    attribution: NonNullable<(typeof deps)["attribution"]>,
    sessionId: string,
    repositoryId: string,
    url: string,
  ): Promise<{ slug: string; apiBase: string } | null> {
    const pinning = attribution.commitPin;
    if (pinning === undefined) return null;
    const failed = (reason: string) => {
      pinning.onFailed({ sessionId, repositoryId, reason });
      return null;
    };
    try {
      const repo = repoRefOf(url);
      if (repo === null) return failed("no_repo");
      const choice = await pinning.resolver.resolve(
        repositoryId,
        "author",
        repo,
        { pin: true, claim: { sessionId, receiptId: randomUUID() } },
      );
      if (choice.kind === "refused") return failed(choice.reason);
      if (choice.kind === "unreachable") return failed(choice.pinState);
      if (choice.kind === "none") return failed("no_author_app");
      // Read back through the pin, so a pin another path made first, or a
      // connection replaced meanwhile, decides as it would for the token.
      const pinned = await attribution.store.attribution(sessionId);
      return pinned?.authorApp ?? failed("not_pinned");
    } catch (error) {
      return failed(error instanceof Error ? error.name : "error");
    }
  }

  // A hint like hasUndelivered: a failed read waits for the next beat.
  async function attachmentsWaiting(sessionId: string): Promise<boolean> {
    if (deps.attachments === undefined) return false;
    const rows = await deps.attachments.pending(sessionId).catch(() => []);
    return rows.length > 0;
  }

  // The pending attachments a worker of the session fetches next, at the
  // catalog's URL; one that left the catalog is settled failed rather than
  // handed out forever.
  async function attachOrders(
    fence: WorkerFence,
    pinned: boolean,
  ): Promise<RepositoryAttachOrder[] | undefined> {
    if (deps.attachments === undefined) return undefined;
    const { sessionId } = fence;
    const rows = await deps.attachments.pending(sessionId);
    // A repository attached again after a failed fetch keeps its first pin.
    const pins =
      pinned && rows.length > 0
        ? await deps.repositoryPins?.list(sessionId)
        : undefined;
    const gone = rows.filter(
      (row) => own(catalog.repositories, row.repositoryId) === undefined,
    );
    if (gone.length > 0) {
      const settled = await deps.attachments.settle(
        fence,
        gone.map((row) => ({
          repository_id: row.repositoryId,
          receipt_id: row.receiptId,
          status: "failed",
          failure: "fetch_failed",
        })),
      );
      if (settled.outcome !== "ok") rejected(settled);
    }
    return rows.flatMap((row) => {
      const entry = own(catalog.repositories, row.repositoryId);
      const commit = pins?.get(row.repositoryId);
      return entry === undefined
        ? []
        : [
            {
              id: row.repositoryId,
              url: entry.url,
              branch: row.branch,
              receipt_id: row.receiptId,
              ...(commit === undefined ? {} : { commit }),
            },
          ];
    });
  }

  const decideMcp =
    deps.mcp === undefined
      ? null
      : createMcpEgress({
          store: deps.mcp,
          ...(deps.onMcpReceiptError === undefined
            ? {}
            : { onReceiptError: deps.onMcpReceiptError }),
        });
  const decideWorkspaceMcp =
    deps.workspaceMcp === undefined
      ? null
      : createWorkspaceMcpEgress({
          ...deps.workspaceMcp,
          ...(deps.privateUpstream === undefined
            ? {}
            : { privateUpstream: deps.privateUpstream }),
          ...(deps.onMcpReceiptError === undefined
            ? {}
            : { onReceiptError: deps.onMcpReceiptError }),
        });
  const builtinMcp = builtinMcpServers({
    ...(deps.githubMcp === undefined ? {} : { github: deps.githubMcp }),
    ...(deps.werftMcp === undefined ? {} : { werft: deps.werftMcp }),
  });
  const decideMcpRoute = createMcpEgressRoute({
    builtin: builtinMcp,
    audit: {
      ...(deps.mcp === undefined ? {} : { refusals: deps.mcp }),
      ...(deps.onMcpReceiptError === undefined
        ? {}
        : { onReceiptError: deps.onMcpReceiptError }),
    },
    workspace: decideWorkspaceMcp,
    retired: decideMcp,
  });
  const decideGitHubPackages =
    deps.githubPackages === undefined
      ? null
      : createGitHubPackagesEgress(deps.githubPackages);
  const protocol = deps.checkpointProtocol;
  function requireProtocol(): CheckpointProtocol {
    if (protocol === undefined) {
      throw new WorkerGatewayError(
        409,
        "CHECKPOINT_UNAVAILABLE",
        "No checkpoint object store is configured on this control plane",
      );
    }
    return protocol;
  }
  const now = deps.options.now ?? (() => new Date());

  /**
   * An approval-wait checkpoint is verified as a finalize's would be, since
   * a crash can make it the session's pointer with no second look.
   */
  async function approvalCheckpointOf(
    fence: WorkerFence,
    turnId: string,
    checkpoint: NonNullable<RegisterPendingRequest["checkpoint"]>,
  ): Promise<ApprovalCheckpointCommit> {
    const { answers_through, ...ref } = checkpoint;
    const verdict = await checkpointInfrastructure(() =>
      checkpoints.verify({ fence, turnId, checkpoint: ref, at: now() }),
    );
    if (verdict.status === "rejected") {
      throw new WorkerGatewayError(
        409,
        "CHECKPOINT_UNAVAILABLE",
        `Checkpoint manifest rejected: ${verdict.reason}`,
      );
    }
    return {
      revision: ref.revision,
      manifestRef: ref.manifest_ref,
      manifestSha256: ref.manifest_sha256,
      ...(ref.manifest_version === undefined
        ? {}
        : { manifestVersion: ref.manifest_version }),
      versionsHeld: verdict.versionsHeld === true,
      ...(verdict.transcriptBytes === undefined
        ? {}
        : { transcriptBytes: verdict.transcriptBytes }),
      ...(verdict.runtime === undefined ? {} : { runtime: verdict.runtime }),
      answersThrough: answers_through,
    };
  }

  const sleep =
    deps.options.sleep ??
    ((ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, ms);
        if (signal?.aborted === true) done();
        else signal?.addEventListener("abort", done, { once: true });
      }));
  const leaseTtlMs = deps.options.leaseTtlMs;
  const sessionTokenTtlMs =
    deps.options.sessionTokenTtlMs ?? DEFAULT_SESSION_TOKEN_TTL_MS;
  const unreadable = (what: string, error: unknown): WorkerGatewayError =>
    new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      `${what} could not be read: ${messageOf(error)}`,
      true,
    );
  const budgetNow = async (): Promise<SessionBudget> => {
    try {
      return await readSetting(deps.options.sessionBudget);
    } catch (error) {
      throw unreadable("The session's cost and token limits", error);
    }
  };
  const workspaceEnforceNow = async (): Promise<"warn" | "fail" | "off"> => {
    try {
      return await readSetting(
        deps.options.workspaceEnforce ?? DEFAULT_WORKSPACE_ENFORCE,
      );
    } catch (error) {
      throw unreadable("What a worker does past its workspace quota", error);
    }
  };
  const checkpointWorkspaceLimitNow = async (): Promise<number> => {
    try {
      return await readSetting(
        deps.options.checkpointWorkspaceLimitBytes ??
          CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
      );
    } catch (error) {
      throw unreadable("What one checkpoint may hold of the workspace", error);
    }
  };
  const pendingTtl = deps.options.pendingTtlMs ?? DEFAULT_PENDING_TTL_MS;
  const pendingTtlMs = async (): Promise<number> => {
    if (typeof pendingTtl === "number") return pendingTtl;
    try {
      return await pendingTtl();
    } catch (error) {
      throw unreadable("How long the request may wait", error);
    }
  };
  const maxWaitMs = deps.options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const shortPollIntervalMs =
    deps.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  // Read at each wait: once a listener is down, the waits that follow are
  // short again. One already begun runs out, or ends when it reconnects.
  const pollIntervalMs = () =>
    deps.options.pollIntervalMs ??
    (deps.wakeup?.listening === true
      ? DEFAULT_NOTIFIED_POLL_INTERVAL_MS
      : DEFAULT_POLL_INTERVAL_MS);

  // Only sessions this host can actually run are claimable: a session whose
  // connection left the catalog, whose model is no longer offered, or whose
  // repository moved waits for a host that runs it as it was created.
  let runnableOf: {
    connections: SessionCatalog["connections"];
    repositories: SessionCatalog["repositories"];
    settingsGeneration: number | null;
    input: Pick<
      ClaimInputOf,
      | "runnable"
      | "modelMoves"
      | "settingsGeneration"
      | "unsettledRepositoryIds"
      | "unsettledConnectionIds"
    >;
  } | null = null;
  function claimCatalog(): NonNullable<typeof runnableOf>["input"] {
    const { connections, repositories } = catalog;
    const settingsGeneration = catalog.settings_generation ?? null;
    if (
      runnableOf === null ||
      runnableOf.connections !== connections ||
      runnableOf.repositories !== repositories ||
      runnableOf.settingsGeneration !== settingsGeneration
    ) {
      runnableOf = {
        connections,
        repositories,
        settingsGeneration,
        input: {
          ...claimCatalogOf(catalog),
          settingsGeneration,
          unsettledRepositoryIds:
            catalog.unavailable_repositories ?? new Set<string>(),
          unsettledConnectionIds:
            catalog.unavailable_connections ?? new Set<string>(),
        },
      };
    }
    return runnableOf.input;
  }

  function withMcp(
    config: RuntimeConfig,
    mcp: readonly ClaimedMcpServer[],
    mcpToken: string,
  ): RuntimeConfig {
    return runtimeConfigWithMcp(config, mcp, mcpToken);
  }

  // The configs the session's checkpoints were made under other than the
  // one it runs now (before its model moved): the worker accepts a restored
  // checkpoint made under any of them, and runs the engine on runtime_config.
  function restoreRuntimesOf(
    binding: Pick<
      WorkerBinding,
      | "legacyRuntimeConfigs"
      | "spec"
      | "platformPrompt"
      | "repository"
      | "callerToolsDeny"
      | "workspaceMcp"
      | "sessionId"
      | "githubMcp"
    >,
    current: RuntimeConfig,
    providerToken: string,
    // The session's servers but the built-in `werft`, which is in no
    // checkpoint fingerprint: the worker that is given it leaves it out, so
    // no config here names it.
    before: readonly ClaimedMcpServer[],
    mcpToken: string,
  ): { restore_runtime_configs?: RuntimeConfig[] } {
    // A workspace server registered as `werft` before the name was reserved
    // is no longer claimed: the name is the built-in server's.
    const mcp = before.filter((server) => server.name !== WERFT_MCP_SERVER);
    const squatted = mcp.length === before.length ? undefined : before;
    // First, ahead of the cap: what the session ran before its limit removed
    // a tool is the config its own checkpoints carry.
    const unlimited = specConfigOf(
      { ...binding, callerToolsDeny: [] },
      providerToken,
    );
    // A checkpoint sealed under digest scheme 1 hashed the mode the session
    // ran then: the one its spec recorded, before a claim decided it again.
    const recordedOf = (config: RuntimeConfig): RuntimeConfig[] =>
      binding.spec.permission_mode === config.permission_mode
        ? []
        : [{ ...config, permission_mode: binding.spec.permission_mode }];
    const kept = [
      ...recordedOf(current),
      ...(unlimited.tools.length === current.tools.length
        ? []
        : recordedOf(unlimited)),
      ...legacyConfigsFromRow(binding.legacyRuntimeConfigs).map((config) =>
        servedLegacyConfig(config, providerToken),
      ),
    ];
    // Every config a claim offers for the session's servers `mcp`; `running`
    // leaves out the current config with them, the one the engine runs.
    const offeredFor = (
      mcp: readonly ClaimedMcpServer[],
      running: boolean,
    ): RuntimeConfig[] => {
      // Checkpoints made before the built-in `github` server was attached
      // name only the others; they resume into a run that has both.
      const legacy = mcp.filter((server) => server.name !== GITHUB_MCP_SERVER);
      const attached = legacy.length !== mcp.length;
      const github = mcp.find((server) => server.name === GITHUB_MCP_SERVER);
      // Checkpoints made while an old pin's `actions` still ran workflows name
      // the tools that pin exposed then.
      const pinTools = binding.githubMcp?.pinTools;
      const pinned =
        github === undefined || pinTools === undefined
          ? undefined
          : {
              ...github,
              tools: pinTools,
              ...(github.trusted === undefined
                ? {}
                : { trusted: trustedGitHubTools(pinTools) }),
            };
      const beforeAdded = [github, pinned].flatMap((server) =>
        server === undefined
          ? []
          : [
              ...(server === pinned ? [server] : []),
              ...earlierGitHubServers(server),
            ].map((earlier) =>
              mcp.map((entry) => (entry === github ? earlier : entry)),
            ),
      );
      // Checkpoints made by a control-host that did not claim workspace
      // servers (mid-deploy) name the others only.
      const workspaceNames = new Set(
        (binding.workspaceMcp ?? []).map((server) => server.name),
      );
      const withoutWorkspace = mcp.filter(
        (server) => !workspaceNames.has(server.name),
      );
      const offerings = (config: RuntimeConfig, runs: boolean) => [
        ...(runs ? [] : [withMcp(config, mcp, mcpToken)]),
        ...(attached ? [withMcp(config, legacy, mcpToken)] : []),
        ...(withoutWorkspace.length === mcp.length
          ? []
          : [withMcp(config, withoutWorkspace, mcpToken)]),
      ];
      const beforeAddition = (config: RuntimeConfig) =>
        beforeAdded.map((servers) => withMcp(config, servers, mcpToken));
      const beforeLimit =
        unlimited.tools.length === current.tools.length
          ? []
          : offerings(unlimited, false);
      // The lists from before a tool was added only fill what the cap leaves,
      // so no config offered before is pushed out; the running one's first.
      return appendNew(
        beforeLimit,
        appendNew(
          offerings(current, running),
          appendNew(
            kept.flatMap((config) => offerings(config, false)),
            [
              ...beforeAddition(current),
              ...(beforeLimit.length === 0 ? [] : beforeAddition(unlimited)),
              ...kept.flatMap(beforeAddition),
            ],
          ),
        ),
      );
    };
    // What a claim offered with the workspace server named `werft` comes
    // first: those are the configs the session's checkpoints carry.
    const live =
      squatted === undefined
        ? offeredFor(mcp, true)
        : appendNew(offeredFor(squatted, false), offeredFor(mcp, true));
    const offered = live.slice(0, MAX_RESTORE_CONFIGS);
    return offered.length === 0 ? {} : { restore_runtime_configs: offered };
  }

  // What each egress token is held to, taken from the catalog at the moment
  // the claim binds the session. Only a runnable pair is ever claimed, so
  // its entries exist here.
  function egressBindingsOf(
    session: Parameters<EgressIssue["bindingsOf"]>[0],
    // The claiming worker announced `werft_mcp`.
    werft: boolean,
  ): EgressBindings {
    // The catalog can lose the connection after the claim read it (a
    // removed connection): refused as `connection_unavailable` is, and the
    // claim's transaction rolls back with nothing spent.
    if (connectionOf(catalog, session.connectionId) === undefined) {
      throw new WorkerGatewayError(
        503,
        "BACKEND_UNAVAILABLE",
        "The session's connection, model or repository is not in this host's catalog",
        true,
      );
    }
    // The provider token is held to the session's spec: a session whose spec
    // was rewritten (its model moved) gets a token for the new one.
    const provider = session.specDigest;
    const object_store = sessionObjectPrefix(session.id);
    // One token serves every server; it is held to the first one's binding.
    const claimed = attachedMcpServers(
      sessionAttachmentsOf(builtinMcp, session, { trust: false, werft }),
      "claimed",
    );
    // The name check on writes keeps a workspace server off `github`, and
    // one named `werft` is left out of the claim; this is the last guard
    // should one be missed.
    if (new Set(claimed.map((entry) => entry.name)).size !== claimed.length) {
      throw new WorkerGatewayError(
        503,
        "BACKEND_UNAVAILABLE",
        "A workspace MCP server of the session has the name of another of its MCP servers",
        true,
      );
    }
    const [first] = claimed;
    const mcpBinding = {
      ...(first === undefined ? {} : { mcp: first.binding }),
      packages: PACKAGES_BINDING,
    };
    if (session.repositoryMode === "none") {
      // A session without a repository still reaches the ones it attached;
      // the gate decides each fetch.
      return {
        provider,
        repository: ATTACHED_ONLY_BINDING,
        object_store,
        ...mcpBinding,
      };
    }
    const repository = session.repositoryId
      ? own(catalog.repositories, session.repositoryId)
      : undefined;
    if (!repository || session.repositoryId === null) {
      throw new Error("A claimed session has no runnable repository");
    }
    return {
      provider,
      repository: repositoryBinding(session.repositoryId, repository),
      object_store,
      ...mcpBinding,
    };
  }

  // The owners the worker points at the GitHub Packages registries; null
  // when none are allowed, so the claim carries nothing for them.
  async function githubOwnersOf(
    workspaceId: string,
  ): Promise<Record<GitHubPackagesRegistry, string[]> | null> {
    if (deps.githubPackages === undefined) return null;
    const owners = allowedOwners(
      await deps.githubPackages.store.allowlist(workspaceId),
    );
    return owners.npm.length + owners.rubygems.length === 0 ? null : owners;
  }

  // The repositories besides its own the session's release lets it work on,
  // reached with the attempt's
  // repository token on the route named for each. The list is not pinned at
  // the claim: the gate reads the release and catalog again on every fetch.
  // Each one's commit is, for a worker that parses it: the session's pin.
  // One whose pin a worker could not fetch again is left out, whatever the
  // worker parses, rather than fetched at the branch tip unasked.
  async function additionalWorkspaceRepositories(
    sessionId: string,
    token: string,
    pinned: boolean,
  ): Promise<AdditionalWorkspaceRepository[]> {
    const ids = (await deps.github?.additionalRepositories?.(sessionId)) ?? [];
    const pins =
      pinned && ids.length > 0
        ? await deps.repositoryPins?.list(sessionId)
        : undefined;
    const lost =
      ids.length > 0
        ? await deps.repositoryPins?.restoreFailures(sessionId)
        : undefined;
    return ids.flatMap((id) => {
      const entry = own(catalog.repositories, id);
      const commit = pins?.get(id);
      return entry === undefined || lost?.has(id) === true
        ? []
        : [
            {
              id,
              url: entry.url,
              branch: entry.branch,
              access: { kind: "egress_token" as const, token },
              ...(commit === undefined ? {} : { commit }),
            },
          ];
    });
  }

  // A catalog that moved since the claim (a setting edited in the console)
  // is not followed: the attempt agreed to one endpoint and one repository.
  // The proxy is refused rather than pointed somewhere new.
  function moved(what: string): never {
    throw new WorkerGatewayError(
      409,
      "CATALOG_MISMATCH",
      `The ${what} changed in the catalog since this attempt was claimed`,
    );
  }
  // A connection registered as private goes out marked, with the
  // installation's own hosts to deny, or is not granted at all. One judged
  // public here goes out with them too, to a proxy that reads them.
  async function marked(
    upstream: EgressUpstream,
    network: ConnectionNetwork | undefined,
    proxy: ProxyReads,
    session?: { sessionId: string; attemptId: string },
  ): Promise<EgressUpstream> {
    const asked = judging(upstream.url, network)
      ? publicDenyAsked(proxy.publicDeny, deps.privateUpstream)
      : undefined;
    const judged = await judgedPublic(upstream.url, network, session);
    const out = await registeredUpstream(
      upstream,
      network,
      proxy.privateMark,
      deps.privateUpstream,
    );
    if (judged && typeof out === "object") {
      const fenced = await publicDenied(out, asked);
      if (typeof fenced === "object") return fenced;
      heldPublic(fenced, session);
    }
    if (typeof out !== "string") return out;
    if (out === "private_deny_unavailable") {
      toldHeld(session, "installation_hosts_unavailable");
    }
    const outdated = out === "egress_proxy_outdated";
    throw new WorkerGatewayError(
      outdated ? 403 : 503,
      outdated ? "FORBIDDEN" : "BACKEND_UNAVAILABLE",
      PRIVATE_UPSTREAM_REFUSALS[out],
      !outdated,
      undefined,
      out,
    );
  }
  // A row from before the network column, or from the settings file, is
  // public unless the operator's private list alone names its host: that
  // one keeps to the private rules it always had.
  function judging(
    url: string,
    network: ConnectionNetwork | undefined,
  ): boolean {
    if (deps.publicUpstream === undefined || network === "private") {
      return false;
    }
    return (
      network !== undefined ||
      (deps.privateUpstream !== undefined &&
        !deps.privateUpstream.operatorListed(url))
    );
  }
  // True when it was judged public.
  async function judgedPublic(
    url: string,
    network: ConnectionNetwork | undefined,
    session: { sessionId: string; attemptId: string } | undefined,
  ): Promise<boolean> {
    const gate = deps.publicUpstream;
    if (gate === undefined || !judging(url, network)) return false;
    const judged = await gate.judge(url);
    if (judged === "public") return true;
    if (judged === "address_not_allowed") {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The connection's endpoint resolves to an address it may not reach, such as one of the installation's own",
        false,
        undefined,
        judged,
      );
    }
    heldPublic(judged, session);
  }
  function heldPublic(
    judged: keyof typeof PUBLIC_UPSTREAM_UNDECIDED,
    session: { sessionId: string; attemptId: string } | undefined,
  ): never {
    if (judged === "installation_hosts_pending") toldHeld(session, judged);
    throw new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      PUBLIC_UPSTREAM_UNDECIDED[judged],
      true,
      undefined,
      judged,
    );
  }
  function toldHeld(
    session: { sessionId: string; attemptId: string } | undefined,
    reason: InstallationHostsHeldReason,
  ): void {
    if (session === undefined) return;
    const stuck = deps.publicUpstream?.stuck?.();
    if (stuck == null) return;
    void Promise.resolve()
      .then(() =>
        deps.onInstallationHostsHeld?.({
          ...session,
          cause: stuck.cause,
          reason,
        }),
      )
      .catch(() => {});
  }
  function forgeUnavailable(): never {
    throw new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      "The repository's forge credential could not be issued",
      true,
    );
  }

  function githubRefused(error: GitHubGateError): never {
    throw new WorkerGatewayError(
      githubRefusalStatus(error.reasonCode),
      "GITHUB_REFUSED",
      `GitHub work refused: ${error.reasonCode}`,
      false,
      undefined,
      error.reasonCode,
    );
  }

  // Another repository is reached only with the gate's own token: the gate
  // decides whether the session's release still lets it, so a
  // deployment without one has no route to it.
  async function additionalRepositoryUpstream(
    sessionId: string,
    repositoryId: string,
  ): Promise<EgressUpstream> {
    if (deps.github === undefined) moved("session's repository");
    let issued: GitHubGrant | null;
    try {
      issued = await deps.github.grant({
        sessionId,
        purpose: "clone",
        repositoryId,
      });
    } catch (error) {
      if (error instanceof GitHubGateError) githubRefused(error);
      forgeUnavailable();
    }
    const entry = own(catalog.repositories, repositoryId);
    if (issued === null || entry === undefined) forgeUnavailable();
    return repositoryUpstreamOf(entry, issued.gitCredential);
  }

  // A title request's token, held to the session's budget and connection as
  // the engine's calls are; null for any other token. No fence: the attempt
  // it is charged to may have ended since its first turn. The prefix only
  // spares the engine's calls a lookup that claims; the row decides.
  async function authorizedTitleEgress(
    token: string,
    proxy: ProxyReads,
  ): Promise<EgressGrant | null> {
    if (deps.titles === undefined || !token.startsWith(TITLE_TOKEN_PREFIX)) {
      return null;
    }
    const tokenHash = hashTitleToken(token);
    // Judged before the claim: see judgedAhead.
    const asked = await deps.titles.store.peekAuthorize({ tokenHash });
    if (asked === null) return null;
    const ahead = await judgedAhead(
      titleRun(catalog, asked)?.connection,
      proxy,
    );
    const result = await deps.titles.store.authorizeAtomic({ tokenHash });
    if (result.outcome !== "ok") return null;
    if (budgetExceeded(result, await budgetNow())) {
      throw new WorkerGatewayError(
        403,
        "BUDGET_EXCEEDED",
        "The session has reached its cost or token limit",
      );
    }
    const run = titleRun(catalog, result);
    if (run === null) moved("session's connection");
    return {
      session_id: result.sessionId,
      attempt_id: result.attemptId,
      upstream: await judgedUpstream(ahead, run.connection, proxy),
      request_limits: {
        path: TITLE_PROVIDER_PATH,
        model: run.model,
        max_tokens: TITLE_MAX_TOKENS,
      },
    };
  }

  // The upstream a grant on `connection` would go out on, judged before the
  // grant consumes its token (a title's claim, a call's bind, a turn call's
  // row and reservation). A judgment that refuses (the installation's hosts
  // not told yet, an address the upstream may not be) then leaves the token
  // as it was: the proxy's next question for the exchange is granted once
  // the judgment passes, and a call never sent holds no reservation and
  // counts against no turn. Null with no connection to judge: the grant
  // itself says what that is.
  async function judgedAhead(
    connection: CatalogConnection | undefined,
    proxy: ProxyReads,
  ): Promise<{
    connection: CatalogConnection;
    upstream: EgressUpstream;
  } | null> {
    if (connection === undefined) return null;
    return {
      connection,
      upstream: await marked(
        providerUpstreamOf(connection.provider),
        connection.network,
        proxy,
      ),
    };
  }
  // That upstream once the token is consumed. The catalog's connection is
  // judged again when it is no longer the one judged ahead (a setting saved
  // in between): what goes out is never an upstream no judgment passed.
  function judgedUpstream(
    ahead: { connection: CatalogConnection; upstream: EgressUpstream } | null,
    connection: CatalogConnection,
    proxy: ProxyReads,
  ): Promise<EgressUpstream> | EgressUpstream {
    return ahead?.connection === connection
      ? ahead.upstream
      : marked(
          providerUpstreamOf(connection.provider),
          connection.network,
          proxy,
        );
  }

  // A conversation call's token, bound to the exchange that first presents
  // it; null for any other token, and for one that is unknown, expired,
  // used up or bound to another exchange, which the session route then
  // refuses as any token it does not know. Its account was held when it was
  // issued, so nothing is judged here but the token and, before the bind,
  // the upstream its connection goes out on.
  async function authorizedConversationEgress(
    token: string,
    exchangeId: string | undefined,
    proxy: ProxyReads,
  ): Promise<ConversationCallEgressGrant | ConversationTurnCallRefused | null> {
    // A proxy from before names no exchange: there is none to bind.
    if (deps.conversationCalls === undefined || exchangeId === undefined) {
      return null;
    }
    const turn = token.startsWith(CONVERSATION_TURN_PERMIT_TOKEN_PREFIX);
    if (!turn && !token.startsWith(CONVERSATION_CALL_TOKEN_PREFIX)) return null;
    // Before the token is bound or anything reserved on it.
    await settingsCaughtUp();
    if (turn) {
      return authorizedTurnCall(
        deps.conversationCalls.store,
        token,
        exchangeId,
        proxy,
      );
    }
    const tokenHash = hashConversationCallToken(token);
    const asked = await deps.conversationCalls.store.peekAuthorize({
      tokenHash,
    });
    if (asked === null) return null;
    const ahead = await judgedAhead(
      connectionOf(catalog, asked.connectionId),
      proxy,
    );
    const result = await deps.conversationCalls.store.authorizeAtomic({
      tokenHash,
      exchangeId,
    });
    if (result.outcome !== "ok") return null;
    const connection = connectionOf(catalog, result.connectionId);
    if (!connection) moved("call's connection");
    return {
      conversation_call_id: result.callId,
      upstream: await judgedUpstream(ahead, connection, proxy),
      request_limits: {
        path: result.path,
        model: result.model,
        max_tokens: result.maxTokens,
        max_request_bytes: result.maxRequestBytes,
      },
    };
  }

  // One call of a conversation turn, reserved as the proxy asks for it.
  async function authorizedTurnCall(
    store: ConversationCallStore,
    token: string,
    exchangeId: string,
    proxy: ProxyReads,
  ): Promise<ConversationCallEgressGrant | ConversationTurnCallRefused | null> {
    const tokenHash = hashConversationCallToken(token);
    const asked = await store.peekTurnCall({ tokenHash });
    if (asked === null) return null;
    const ahead = await judgedAhead(
      connectionOf(catalog, asked.connectionId),
      proxy,
    );
    const result = await store.authorizeTurnCallAtomic({
      tokenHash,
      exchangeId,
      callId: conversationCallIdSchema.parse(randomUUID()),
      reserveFor(permit) {
        const connection = connectionOf(catalog, permit.connectionId);
        // The permit outlives the turn's start: the model may since be gone.
        if (
          !connection ||
          !connectionModels(connection).includes(permit.model)
        ) {
          return null;
        }
        // An older replica's permit for a release a removed runtime made
        // calls no connection that took its id since.
        if (
          deps.engines !== undefined &&
          typeof permit.releaseSnapshot === "object" &&
          permit.releaseSnapshot !== null &&
          !storedRuntimeRuns(
            permit.releaseSnapshot as Record<string, unknown>,
            deps.engines.map(({ runtime }) => runtime),
          )
        ) {
          return null;
        }
        const unmetered = connection.provider.billing === "none";
        const reserve = conversationCallReserve(permit);
        return {
          reserve: { costUsd: reserve.costUsd, tokens: reserve.tokens },
          unmetered,
          pricedBy: unmetered ? "unmetered" : reserve.pricedBy,
        };
      },
    });
    switch (result.outcome) {
      case "invalid_token":
        return null;
      case "unavailable":
        return moved("turn's connection");
      case "refused":
      case "concurrency_limited":
      case "turn_limited":
        return result;
    }
    // No model check here: the call is committed by now, and a regrant
    // carries on the one recorded for this exchange.
    const connection = connectionOf(catalog, result.connectionId);
    if (!connection) moved("call's connection");
    return {
      conversation_call_id: result.callId,
      upstream: await judgedUpstream(ahead, connection, proxy),
      request_limits: {
        path: result.path,
        model: result.model,
        max_tokens: result.maxTokens,
        max_request_bytes: result.maxRequestBytes,
      },
    };
  }

  function settingsCaughtUp(): Promise<void> {
    return deps.settingsCaughtUp?.() ?? Promise.resolve();
  }

  // What an egress token stands for once its attempt still owns the session;
  // anything else is refused here, before any route looks at the request.
  async function authorizedEgress(request: {
    token: string;
    purpose: EgressPurpose;
  }) {
    const result = await work.authorizeEgressAtomic({
      tokenHash: hashWorkerToken(request.token),
      purpose: request.purpose,
    });
    if (result.outcome === "invalid_token") {
      throw new WorkerGatewayError(
        401,
        "UNAUTHORIZED",
        "Egress token is missing, expired, revoked or for another route",
      );
    }
    if (result.outcome === "turn_stopped") {
      deps.onTurnStopped?.({
        sessionId: result.sessionId,
        attemptId: result.attemptId,
        purpose: request.purpose,
      });
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The turn this token's attempt was running was stopped",
        false,
        undefined,
        EGRESS_TURN_STOPPED_REASON,
      );
    }
    if (result.outcome !== "ok") {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The attempt this token belongs to no longer owns its session",
      );
    }
    return result;
  }

  // The write fence comes from the token, not from the body. Checking the
  // body against it closes the race where a holder of a token that is about
  // to be revoked sends the next revision's numbers ahead of time and has
  // them accepted once the rotation lands.
  function requireScope(principal: WorkerPrincipal, scope: WorkerScope) {
    if (principal.kind !== "session") {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "Bootstrap credentials may only call bootstrapClaim",
      );
    }
    const fence = fenceOf(scope);
    if (
      principal.sessionId !== fence.sessionId ||
      principal.attemptId !== fence.attemptId
    ) {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "Token does not match the requested binding",
      );
    }
    const behind =
      fence.leaseEpoch < principal.leaseEpoch ||
      fence.executionGeneration < principal.executionGeneration ||
      fence.authRevision < principal.authRevision;
    const ahead =
      fence.leaseEpoch > principal.leaseEpoch ||
      fence.executionGeneration > principal.executionGeneration ||
      fence.authRevision > principal.authRevision;
    if (behind) {
      throw new WorkerGatewayError(
        409,
        "STALE_EPOCH",
        "The request carries an epoch older than the token's binding",
      );
    }
    if (ahead) {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The request claims an epoch the token was not issued for",
      );
    }
    // The token's own view can still be stale against the row; the fenced
    // SQL below is what decides that.
    return fence;
  }

  function requirePending(): WorkerPendingStore {
    if (!pending) {
      throw new WorkerGatewayError(
        404,
        "NOT_FOUND",
        "This gateway does not serve pending requests",
      );
    }
    return pending;
  }

  // The person who allowed the request, judged as they stand now on the
  // request they answered: a member who took it over from a requester who
  // left still passes only while that holds. Their Slack click's channel no
  // longer stands in for the member check. A caller limit that now refuses
  // the turn's requester refuses the call, whoever allowed it.
  async function judgeAllow(
    principal: WorkerPrincipal,
    request: AllowCheckRequest,
    olderWorker = false,
  ): Promise<AllowCheckResponse> {
    const fence = requireScope(principal, request);
    const read = () =>
      requirePending().sessionAllowAtomic({
        fence,
        grantRequestId: request.request_id,
        turnId: request.turn_id,
        allow: request.allow,
        inputHash: request.input_hash,
        ...(olderWorker ? { olderWorker: true as const } : {}),
      });
    const limited = (dimension: CallerLimitDimension): AllowCheckResponse => ({
      allowed: false,
      caller_limited: { dimension, message: callerLimitedMessage(dimension) },
    });
    const before = await read();
    if (before.outcome !== "ok") return rejected(before);
    if (before.callerLimited !== undefined) {
      return limited(before.callerLimited);
    }
    const subject = authorizationSubjectSchema.safeParse(before.grant?.subject);
    if (
      before.grant === null ||
      !subject.success ||
      deps.authorization === undefined
    ) {
      return { allowed: false };
    }
    const { channel_id: _clicked, ...surface } = subject.data.surface;
    const decision = await deps.authorization
      .authorize({
        subject: { ...subject.data, surface },
        action: "session.approve",
        resource: {
          kind: "session",
          id: fence.sessionId,
          owner_scope: before.grant.ownerScope,
          pending_request_id: request.request_id,
        },
        request_id: request.tool_call_id,
      })
      .catch((error: unknown) => {
        // Neither yes nor no: the worker asks again rather than a person.
        if (error instanceof AuthorizationUndecidedError) {
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "The allow could not be checked: storage is unavailable",
            true,
            undefined,
            undefined,
            error.retry?.afterSeconds,
          );
        }
        throw error;
      });
    // The lease or the session may have moved while the policy was asked,
    // and a limit set meanwhile refuses the call even when the policy says
    // no: refused, it is not put to a person.
    const after = await read();
    if (after.outcome !== "ok") return rejected(after);
    if (after.callerLimited !== undefined) return limited(after.callerLimited);
    if (decision.outcome !== "allow") return { allowed: false };
    return { allowed: after.grant !== null };
  }

  return {
    async authenticate(token: string | null): Promise<WorkerPrincipal> {
      const principal = token
        ? await work.resolveCredential(hashWorkerToken(token))
        : null;
      if (!principal) {
        throw new WorkerGatewayError(
          401,
          "UNAUTHORIZED",
          "Worker token is missing, expired or revoked",
        );
      }
      return principal;
    },

    async bootstrapClaim(
      principal: WorkerPrincipal,
      request: BootstrapClaimRequest,
    ): Promise<BootstrapClaimResponse> {
      if (request.credential.kind !== "launch_nonce") {
        throw new WorkerGatewayError(
          403,
          "FORBIDDEN",
          "workload_identity bootstrap is not available on this backend",
        );
      }
      if (principal.kind !== "bootstrap") {
        throw new WorkerGatewayError(
          403,
          "FORBIDDEN",
          "bootstrapClaim requires the launch nonce as bearer token",
        );
      }
      const at = now();
      const sessionToken = generateSessionToken();
      const providerToken = generateEgressToken("provider");
      const repositoryToken = generateEgressToken("repository");
      const objectStoreToken = generateEgressToken("object_store");
      const mcpToken = generateEgressToken("mcp");
      const reportToken = generateEgressReportToken();
      const packagesToken = generateEgressToken("packages");
      // Read before the claim, so one that cannot read them spends no nonce;
      // the same read is what the engine is told it may spend.
      const budget = await budgetNow();
      const workspaceEnforce = await workspaceEnforceNow();
      const checkpointWorkspaceLimit = await checkpointWorkspaceLimitNow();
      const claimable = claimCatalog();
      const result = await work.claimAtomic({
        ...claimable,
        budget,
        nonceHash: hashWorkerToken(request.credential.nonce),
        executionId: request.execution_id,
        executionGeneration: request.execution_generation,
        ...(request.image_runtime === undefined
          ? {}
          : {
              imageRuntime: {
                engine: request.image_runtime.engine,
                sdkVersion: request.image_runtime.sdk_version,
                cliVersion: request.image_runtime.cli_version,
                profileDigestScheme:
                  request.image_runtime.profile_digest_scheme,
              },
            }),
        ...(deps.engines === undefined ? {} : { engines: deps.engines }),
        attemptId: `att_${randomUUID()}`,
        credentialHash: hashWorkerToken(sessionToken),
        credentialTtlMs: sessionTokenTtlMs,
        egress: {
          providerHash: hashWorkerToken(providerToken),
          repositoryHash: hashWorkerToken(repositoryToken),
          objectStoreHash: hashWorkerToken(objectStoreToken),
          mcpHash: hashWorkerToken(mcpToken),
          reportHash: hashWorkerToken(reportToken),
          packagesHash: hashWorkerToken(packagesToken),
          bindingsOf: (session) =>
            egressBindingsOf(session, request.capabilities?.werft_mcp === true),
        },
        leaseTtlMs,
        now: at,
        ...(request.capabilities?.user_env === true
          ? { userEnv: true as const }
          : {}),
        ...(request.capabilities?.workspace_mcp === true
          ? { workspaceMcp: true as const }
          : {}),
        ...(request.capabilities?.workspace_mcp_wide === true
          ? { workspaceMcpWide: true as const }
          : {}),
        ...(request.capabilities?.qualified_extension_names === true
          ? { qualifiedExtensionNames: true as const }
          : {}),
        ...(request.capabilities?.renamed_extension_plugins === true
          ? { renamedExtensionPlugins: true as const }
          : {}),
      });
      switch (result.outcome) {
        case "invalid_credential":
          throw new WorkerGatewayError(
            401,
            "UNAUTHORIZED",
            "Launch nonce is unknown, expired or bound to another execution",
          );
        case "no_session":
          throw new WorkerGatewayError(
            404,
            "NOT_FOUND",
            "No session is waiting in this partition",
            true,
          );
        case "connection_unavailable":
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "The session's connection, model or repository is not in this host's catalog",
            true,
          );
        // Not retryable: the session is no longer waiting for a worker, and
        // the one that asked has nothing to do but leave.
        case "context_gap":
          throw new WorkerGatewayError(
            409,
            "RECOVERY_REQUIRED",
            "The session has turns no checkpoint covers; an operator decides how it continues",
          );
        // Not retryable: the session this launch was for has been failed and
        // the launch asked to go, so a retry could only find nothing.
        case "catalog_mismatch":
          throw new WorkerGatewayError(
            409,
            "CATALOG_MISMATCH",
            "The session this launch was reserved for runs on a connection, model or repository this host's catalog no longer holds; the session was failed",
          );
        // Retryable, and nothing was consumed: the session waits for a worker
        // that announces `user_env`. It never runs without its variables.
        case "user_env_unsupported":
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "The session holds variables and this worker does not carry them yet",
            true,
          );
        // Retryable, nothing consumed: the session waits for a worker that
        // announces `workspace_mcp`, so it never runs without those servers.
        case "workspace_mcp_unsupported":
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "The session has workspace MCP servers and this worker does not carry them yet",
            true,
          );
        // Retryable, nothing consumed, as above: the session waits for a
        // worker that announces `workspace_mcp_wide`.
        case "workspace_mcp_wide_unsupported":
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "The session has more workspace MCP servers than this worker carries yet",
            true,
          );
        // Retryable, nothing consumed, as above: the session waits for a
        // worker that announces `qualified_extension_names`.
        case "qualified_extension_names_unsupported":
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "The session has a repository skill named <source>:<name> and this worker does not take such names yet",
            true,
          );
        // Retryable, nothing consumed, as above: the session waits for a
        // worker that announces `renamed_extension_plugins`.
        case "renamed_extension_plugins_unsupported":
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "The session's skills need a plugin renamed and this worker does not rename plugins yet",
            true,
          );
        // Not retryable, as above: the session was failed and the launch given up.
        case "variables_refused":
          throw new WorkerGatewayError(
            409,
            "VARIABLE_UNRESOLVED",
            "A variable the session took when it was accepted is refused; the session was failed",
          );
        // Not retryable: this worker will never be the image it was launched
        // as. The session waits for a launch on a correctly configured one.
        case "image_mismatch":
          throw new WorkerGatewayError(
            409,
            "LAUNCH_FAILED",
            `This worker's image does not run the ${result.assumed.engine} sdk ${result.assumed.sdkVersion} cli ${result.assumed.cliVersion} digest scheme ${result.assumed.profileDigestScheme} its launch was configured for; the image is refused until its configured runtime is corrected`,
            false,
            undefined,
            "worker_image_mismatch",
          );
        default: {
          const binding = result.binding;
          const trust = request.capabilities?.platform_tool_trust === true;
          const worker = {
            trust,
            werft: request.capabilities?.werft_mcp === true,
          };
          const attached = sessionAttachmentsOf(builtinMcp, binding, worker);
          const mcp = attachedMcpServers(attached, "claimed");
          const current = specConfigOf(binding, providerToken);
          // A launch on the previous image runs that image's engine, which
          // the worker checks the claim against; the spec names the version
          // the release was made on.
          const run = {
            runtime: {
              kind: binding.spec.runtime.kind,
              version:
                binding.launchRuntime?.sdkVersion ??
                binding.spec.runtime.version,
              connection_id: binding.spec.connection.id,
            },
            spec_digest: binding.specDigest,
            runtime_config: current,
          };
          const extensions = claimedExtensionsOf(attachedSkills(attached));
          const neutralSettings =
            request.capabilities?.repository_instructions === true;
          const resolved = {
            ...run,
            runtime_config: withSettingsNamedFor(
              {
                ...withExtensions(
                  withMcp(run.runtime_config, mcp, mcpToken),
                  extensions,
                ),
                // Only for a worker that announced `user_env` (the claim
                // refused otherwise), and absent when there are none.
                ...(binding.env === undefined ? {} : { env: binding.env }),
                // Only for a worker that announced `response_language`: an
                // older one refuses the field, so it runs without the language
                // rather than not at all. Outside every fingerprint.
                ...(binding.releaseLanguage != null &&
                request.capabilities?.response_language === true
                  ? { response_language: binding.releaseLanguage }
                  : {}),
                // An older worker refuses the field; it runs with the check on.
                ...(binding.skipWebFetchPreflight === true &&
                request.capabilities?.web_fetch_preflight === true
                  ? { skip_web_fetch_preflight: true as const }
                  : {}),
                // An older worker refuses the field; its refusals stand.
                ...(request.capabilities?.classifier_approval === true
                  ? { classifier_approval: true as const }
                  : {}),
              },
              neutralSettings,
            ),
          };
          const githubOwners = await githubOwnersOf(binding.ownerScope);
          // Only for a worker that lays the folder out and keeps a turn that
          // may not write it from doing so; any other runs with memory off.
          const agentMemory =
            request.capabilities?.agent_memory === true &&
            (await deps.memory?.sessionMounts(
              binding.sessionId as SessionId,
            )) === true;
          const attribution = deps.attribution;
          const record =
            attribution === undefined
              ? undefined
              : await attribution.store.attribution(binding.sessionId);
          const git =
            attribution === undefined || record === undefined
              ? undefined
              : claimGitOf(
                  record,
                  attribution.consoleOrigin,
                  binding.sessionId,
                );
          const gitAuthor = await gitAuthorOf(
            attribution,
            record,
            binding.sessionId,
            binding.repository?.id ?? null,
          );
          await recordIssuedAttribution(binding.sessionId, git, gitAuthor);
          const issued = await issuedBundlesOf(binding.sessionId);
          const additional = await additionalWorkspaceRepositories(
            binding.sessionId,
            repositoryToken,
            request.capabilities?.repository_pins === true,
          );
          return {
            session_id: binding.sessionId,
            turn_id: null,
            attempt_id: binding.attemptId,
            lease_epoch: binding.leaseEpoch,
            execution_generation: binding.executionGeneration,
            auth_revision: binding.authRevision,
            session_credential: sessionToken,
            lease_expires_at: binding.leaseExpiresAt.toISOString(),
            lease_remaining_ms: binding.leaseRemainingMs,
            ...resolved,
            ...withRestoreSettingsNamedFor(
              withRestoreExtensions(
                restoreRuntimesOf(
                  binding,
                  current,
                  providerToken,
                  attachedMcpServers(attached, "fingerprinted"),
                  mcpToken,
                ),
                extensions,
              ),
              neutralSettings,
            ),
            packages: {
              access: { kind: "egress_token", token: packagesToken },
              ...(githubOwners === null ? {} : { github: githubOwners }),
            },
            workspace: {
              repository: binding.repository && {
                ...binding.repository,
                access: { kind: "egress_token", token: repositoryToken },
              },
              ...(additional.length === 0
                ? {}
                : { additional_repositories: additional }),
            },
            object_store: {
              access: { kind: "egress_token", token: objectStoreToken },
            },
            repository_access: {
              kind: "egress_token",
              token: repositoryToken,
            },
            principal: { owner_scope: binding.ownerScope },
            egress_report: { kind: "egress_token", token: reportToken },
            restore: binding.restore,
            // A replay can bind a session that has since spent its budget;
            // its engine gets nothing to spend, and nextInput hands it no turn.
            // An unmetered session gets no budget at all: the engine would
            // price a model it does not know at a guessed rate and cut the
            // turn on it.
            remaining_budget_usd: binding.unmetered
              ? null
              : Math.max(0, budget.costUsd - binding.costUsd),
            workspace_enforce: workspaceEnforce,
            checkpoint_workspace_limit_bytes: checkpointWorkspaceLimit,
            ...(binding.grants === undefined || binding.grants.length === 0
              ? {}
              : {
                  // Only an image that keeps the allow bound to its giver
                  // gets the rules, as withoutUnparsedRemember.
                  grants: binding.grants.map(
                    ({
                      remember_offer: offer,
                      policy_digest: digest,
                      ...grant
                    }) => ({
                      ...grant,
                      ...(request.capabilities?.session_allow_check === true &&
                      offer !== undefined
                        ? { remember_offer: offer }
                        : {}),
                      // An older worker's strict grant refuses the field.
                      ...(request.capabilities?.grant_policy === true &&
                      digest !== undefined
                        ? { policy_digest: digest }
                        : {}),
                    }),
                  ),
                }),
            ...(git === undefined
              ? {}
              : { git, git_strip: [...ENGINE_COAUTHOR_EMAILS] }),
            ...(gitAuthor === undefined ? {} : { git_author: gitAuthor }),
            ...(issued.length === 0 ? {} : { git_issued: issued }),
            ...(agentMemory ? { agent_memory: true as const } : {}),
            ...(deps.telemetry === undefined
              ? {}
              : { telemetry: deps.telemetry.claim() }),
          };
        }
      }
    },

    // The agent's memory folder for the attempt to lay out. Fenced like
    // every post-claim call: an attempt that no longer owns the session is
    // told so, and no mount is kept for it.
    async memoryFiles(
      principal: WorkerPrincipal,
      request: MemoryFilesRequest,
    ): Promise<MemoryFilesResponse> {
      const fence = requireScope(principal, request);
      if (deps.memory === undefined) return { files: [] };
      const state = await work.extensionsStateAtomic({ fence, now: now() });
      if (state.outcome !== "ok") rejected(state);
      const files = await deps.memory.mountFolder(
        fence.sessionId as SessionId,
        fence.attemptId as AttemptId,
      );
      return {
        files: files.map((file) => ({
          path: file.path,
          revision: file.revision,
          body_sha256: file.bodySha256,
          body: file.body,
        })),
      };
    },

    // What a turn changed in the agent's memory folder. The worker names the
    // turn; whether it may write, and whether it is this attempt's last
    // handed-out turn at all, is read from the turn's own row.
    async memoryHarvest(
      principal: WorkerPrincipal,
      request: MemoryHarvestRequest,
    ): Promise<MemoryHarvestResponse> {
      const fence = requireScope(principal, request);
      if (deps.memory === undefined) return { refused: "memory_off" };
      const state = await work.extensionsStateAtomic({ fence, now: now() });
      if (state.outcome !== "ok") rejected(state);
      const turn = /^[1-9][0-9]{0,8}$/.test(request.turn_id)
        ? Number(request.turn_id)
        : null;
      if (turn === null) return { refused: "no_turn" };
      return deps.memory.harvestTurn(
        {
          sessionId: fence.sessionId as SessionId,
          attemptId: fence.attemptId as AttemptId,
          turn,
        },
        request.files.map((file) => ({
          path: file.path,
          baseRevision: file.base_revision,
          body: file.body,
        })),
        request.unread.map((file) => ({
          path: file.path,
          bytes: file.bytes,
          bodySha256: file.body_sha256,
          reason: file.reason,
        })),
      );
    },

    async extensionBundle(
      principal: WorkerPrincipal,
      request: { attemptId: string; digest: string },
    ): Promise<{ digest: string; tar: Uint8Array }> {
      if (principal.kind !== "session") {
        throw new WorkerGatewayError(
          403,
          "FORBIDDEN",
          "Bootstrap credentials may only call bootstrapClaim",
        );
      }
      if (principal.attemptId !== request.attemptId) {
        throw new WorkerGatewayError(
          403,
          "FORBIDDEN",
          "Token does not match the requested attempt",
        );
      }
      const bundles = deps.extensions;
      if (bundles === undefined) {
        throw new WorkerGatewayError(
          404,
          "NOT_FOUND",
          "Extension bundles are not served here",
        );
      }
      const state = await work.extensionsStateAtomic({
        fence: {
          sessionId: principal.sessionId,
          attemptId: principal.attemptId,
          leaseEpoch: principal.leaseEpoch,
          executionGeneration: principal.executionGeneration,
          authRevision: principal.authRevision,
        },
        now: now(),
      });
      if (state.outcome !== "ok") rejected(state);
      if (!state.extensions.some((e) => e.digest === request.digest)) {
        throw new WorkerGatewayError(
          404,
          "NOT_FOUND",
          "The session does not run with that bundle",
        );
      }
      let tar: Uint8Array | null;
      try {
        tar = await bundles.archive(state.ownerScope, request.digest);
      } catch (error) {
        if (error instanceof BundleIntegrityError) {
          throw new WorkerGatewayError(
            409,
            "UNSUPPORTED_CAPABILITY",
            "The stored bundle failed its integrity check and cannot be served",
          );
        }
        throw error;
      }
      if (tar === null) {
        throw new WorkerGatewayError(
          404,
          "NOT_FOUND",
          "The session does not run with that bundle",
        );
      }
      return { digest: request.digest, tar };
    },

    // The object store route's question, asked on every request
    // like the others: which session prefix does this token still reach?
    // Only the prefix comes back; which requests under it are signed is the
    // API's object store signer's to decide, since only it holds the key.
    async authorizeObjectAccess(request: {
      token: string;
    }): Promise<{ session_id: string; attempt_id: string; scope: string }> {
      const result = await authorizedEgress({
        token: request.token,
        purpose: "object_store",
      });
      // Issued from the session id, so a mismatch is a row nobody should
      // have written; it reaches nothing rather than whatever it names.
      if (result.binding !== sessionObjectPrefix(result.sessionId)) {
        throw new WorkerGatewayError(
          403,
          "FORBIDDEN",
          "The token's object prefix is not its session's",
        );
      }
      return {
        session_id: result.sessionId,
        attempt_id: result.attemptId,
        scope: result.binding,
      };
    },

    // The egress proxy's question, asked on every request to a credential
    // route: what does this token stand for right now? The answer
    // carries the upstream credential, so only the authorizer listener —
    // unreachable from any worker — may put it on the wire.
    async authorizeMcpEgress(
      request: { token: string } & McpEgressRequest,
    ): Promise<EgressGrant> {
      const result = await authorizedEgress({
        token: request.token,
        purpose: "mcp",
      });
      // A built-in server's name is its own: it never goes to a workspace
      // server's decision, and a name neither holds is never granted
      // (`createMcpEgressRoute`).
      const decision = await decideMcpRoute(result, request);
      if (decision === null) {
        throw new WorkerGatewayError(
          503,
          "BACKEND_UNAVAILABLE",
          "This gateway does not serve the MCP route",
          true,
        );
      }
      if (decision.kind === "unavailable") {
        throw new WorkerGatewayError(
          503,
          "BACKEND_UNAVAILABLE",
          decision.message,
          true,
          undefined,
          decision.reasonCode,
        );
      }
      if (decision.kind === "refused") {
        throw new WorkerGatewayError(
          decision.status,
          decision.code,
          decision.message,
          false,
          decision.receiptId,
        );
      }
      return {
        session_id: result.sessionId,
        attempt_id: result.attemptId,
        upstream: decision.upstream,
      };
    },

    // A public registry carries no credential, so the gateway's part is the
    // fence: only a token whose attempt still owns its session reaches one.
    // A GitHub Packages registry also needs the workspace's bot token, which
    // only the allowlist hands out.
    async authorizePackagesEgress(request: {
      token: string;
      registry: PackageRegistry;
      /** Path and query below the registry; required for GitHub's. */
      path?: string | undefined;
      regrant?: boolean | undefined;
    }): Promise<EgressGrant> {
      const result = await authorizedEgress({
        token: request.token,
        purpose: "packages",
      });
      if (result.binding !== PACKAGES_BINDING) moved("package registry set");
      const github =
        request.registry in GITHUB_PACKAGE_REGISTRIES
          ? GITHUB_PACKAGE_REGISTRIES[
              request.registry as keyof typeof GITHUB_PACKAGE_REGISTRIES
            ]
          : request.registry === "npm" &&
              request.path !== undefined &&
              isGitHubNpmTarball(request.path)
            ? "npm"
            : null;
      if (github !== null) {
        if (decideGitHubPackages === null || request.path === undefined) {
          throw new WorkerGatewayError(
            403,
            "FORBIDDEN",
            "GitHub Packages are not served here",
          );
        }
        const decision = await decideGitHubPackages({
          sessionId: result.sessionId,
          attemptId: result.attemptId,
          repositoryId: result.repository?.id ?? null,
          registry: github,
          path: request.path,
          regrant: request.regrant === true,
        });
        if (decision.kind === "refused") {
          throw new WorkerGatewayError(
            403,
            "FORBIDDEN",
            `GitHub Packages request refused: ${decision.reason}`,
            false,
            decision.receiptId ?? undefined,
            decision.reason,
          );
        }
        return {
          session_id: result.sessionId,
          attempt_id: result.attemptId,
          upstream: decision.upstream,
        };
      }
      const packages = await deps.packagesSwitch?.(result.sessionId);
      if (packages !== undefined && !packages.enabled) {
        throw new WorkerGatewayError(
          403,
          "FORBIDDEN",
          "The public package registries are off for this session's agent",
          false,
          undefined,
          EGRESS_PACKAGES_OFF_REASON,
          undefined,
          { agent_id: packages.agentId, cause: packagesOffCause(packages) },
        );
      }
      return {
        session_id: result.sessionId,
        attempt_id: result.attemptId,
        upstream: {
          url: PUBLIC_PACKAGE_REGISTRIES[
            request.registry as keyof typeof PUBLIC_PACKAGE_REGISTRIES
          ],
          headers: [],
        },
        ...((deps.packagesMinReleaseAgeDays ?? 0) > 0
          ? { min_release_age_days: deps.packagesMinReleaseAgeDays }
          : {}),
      };
    },

    async authorizeEgress(request: {
      token: string;
      purpose: "provider" | "repository";
      /** repository only: another repository than the session's own. */
      repository_id?: string | undefined;
      /** provider only: the proxy said it reads the `private` mark. */
      registeredPrivateUpstream?: boolean | undefined;
      /** The proxy said it reads a deny list on a public grant. */
      registeredPublicDeny?: boolean | undefined;
    }): Promise<EgressGrant> {
      if (request.purpose === "provider") {
        // Before the fence, whose first call closes the claim's replay.
        await settingsCaughtUp();
        const titled = await authorizedTitleEgress(
          request.token,
          proxyReads(request),
        );
        if (titled !== null) return titled;
      }
      const result = await authorizedEgress(request);
      const grant = (upstream: EgressUpstream): EgressGrant => ({
        session_id: result.sessionId,
        attempt_id: result.attemptId,
        upstream,
      });
      if (request.purpose === "provider") {
        // What a session has spent is metered here, a tool's direct calls
        // with the engine's token included; a session past its
        // limit gets no new provider exchange, and the proxy's regrant cuts
        // an open one.
        if (budgetExceeded(result, await budgetNow())) {
          throw new WorkerGatewayError(
            403,
            "BUDGET_EXCEEDED",
            "The session has reached its cost or token limit",
          );
        }
        const connection =
          result.connectionId === null
            ? undefined
            : connectionOf(catalog, result.connectionId);
        // A model taken off the list cuts the attempt still running it here,
        // at the proxy's next regrant.
        if (
          connection === undefined ||
          result.model === null ||
          !connectionModels(connection).includes(result.model)
        ) {
          // Told to the session: a model left off the list, or its
          // connection gone, so the model it ran is no longer reachable.
          const cause: ModelCutCause | null =
            connection === undefined
              ? "connection_removed"
              : result.model !== null
                ? "model_removed"
                : null;
          if (cause !== null && result.model !== null) {
            // The cut happens either way; a failed note must not turn it
            // into a 500 the proxy would read as an outage.
            await work
              .recordModelCutAtomic({
                sessionId: result.sessionId,
                attemptId: result.attemptId,
                model: result.model,
                cause,
              })
              .catch((error: unknown) =>
                deps.onModelCutError?.(error, {
                  sessionId: result.sessionId,
                  attemptId: result.attemptId,
                }),
              );
          }
          moved("session's connection");
        }
        return grant(
          await marked(
            providerUpstreamOf(connection.provider),
            connection.network,
            proxyReads(request),
            { sessionId: result.sessionId, attemptId: result.attemptId },
          ),
        );
      }
      const other = request.repository_id;
      // A session started without a repository reaches only the ones it
      // attached.
      if (result.repository === null) {
        if (other === undefined || result.binding !== ATTACHED_ONLY_BINDING) {
          moved("session's repository");
        }
        return grant(
          await additionalRepositoryUpstream(result.sessionId, other),
        );
      }
      const { id, url, branch } = result.repository;
      if (other !== undefined && other !== id) {
        return grant(
          await additionalRepositoryUpstream(result.sessionId, other),
        );
      }
      const listedRepository =
        id === null ? undefined : own(catalog.repositories, id);
      if (
        id === null ||
        listedRepository === undefined ||
        listedRepository.url !== url ||
        listedRepository.branch !== branch ||
        repositoryBinding(id, listedRepository) !== result.binding
      ) {
        moved("session's repository");
      }
      if (deps.github === undefined) {
        forgeUnavailable();
      }
      let issued: GitHubGrant | null;
      try {
        issued = await deps.github.grant({
          sessionId: result.sessionId,
          purpose: "clone",
        });
      } catch (error) {
        // The proxy hands git only a refusal; the session's receipt (the
        // gate's) carries the reason for the person reading the session.
        if (error instanceof GitHubGateError) githubRefused(error);
        // The adapter logs why; nothing of its error reaches the proxy.
        forgeUnavailable();
      }
      if (issued === null) {
        forgeUnavailable();
      }
      return grant(
        repositoryUpstreamOf(listedRepository, issued.gitCredential),
      );
    },

    // The judgment route's question: a judgment token stands for one
    // running judgment while the judge holds its lease. Held to the
    // workspace's judgment budget, never a session's.
    async authorizeJudgmentEgress(request: {
      token: string;
      /** The proxy said it reads the `private` mark. */
      registeredPrivateUpstream?: boolean | undefined;
      /** The proxy said it reads a deny list on a public grant. */
      registeredPublicDeny?: boolean | undefined;
    }): Promise<JudgmentEgressGrant> {
      const invalid = () =>
        new WorkerGatewayError(
          401,
          "UNAUTHORIZED",
          "Judgment token is missing, expired or for another route",
        );
      if (
        deps.judgments === undefined ||
        !request.token.startsWith(JUDGMENT_TOKEN_PREFIX)
      ) {
        throw invalid();
      }
      await settingsCaughtUp();
      const result = await deps.judgments.store.authorizeToken({
        tokenHash: hashJudgmentToken(request.token),
      });
      if (result.outcome !== "ok") throw invalid();
      if (result.spentUsd >= result.dailyBudgetUsd) {
        throw new WorkerGatewayError(
          403,
          "BUDGET_EXCEEDED",
          "The workspace has spent its judgment budget for the day",
        );
      }
      // Read before the upstream is waited for, so both are of one
      // snapshot: a connection disabled in between is not handed out
      // without its mark.
      const network =
        result.connectionId === null
          ? undefined
          : deps.judgments.network?.(result.connectionId);
      const upstream =
        result.connectionId === null
          ? null
          : ((await deps.judgments.upstream?.(result.connectionId)) ?? null);
      if (upstream === null) {
        throw new WorkerGatewayError(
          503,
          "BACKEND_UNAVAILABLE",
          "No judge is reachable for this workspace",
          true,
        );
      }
      return {
        judgment_id: result.judgmentId,
        upstream: await marked(upstream, network, proxyReads(request)),
      };
    },

    // What one judgment call used, as the proxy read it off the answer: the
    // judgment's ledger, apart from every session's spend.
    async recordJudgmentUsage(report: {
      exchangeId: string;
      judgmentId: string;
      usage: ProviderUsage;
    }): Promise<{ costUsd: number; pricedBy: PricedBy }> {
      const priced = priceJudgmentUsage(report.usage);
      const result =
        deps.judgments === undefined
          ? { outcome: "unknown_judgment" as const }
          : await deps.judgments.store.recordUsage({
              exchangeId: report.exchangeId,
              judgmentId: report.judgmentId,
              inputTokens: report.usage.inputTokens,
              costUsd: priced.costUsd,
            });
      if (result.outcome === "unknown_judgment") {
        throw new WorkerGatewayError(404, "NOT_FOUND", "No such judgment");
      }
      if (result.outcome === "conflict") {
        throw new WorkerGatewayError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "That exchange was reported with other usage",
        );
      }
      return { costUsd: result.costUsd, pricedBy: priced.pricedBy };
    },

    // What one Messages call through the provider route used, as the proxy
    // read it off the answer. This is the session's spend: the
    // engine's calls and any a tool made with the engine's token alike.
    async recordProviderUsage(report: {
      exchangeId: string;
      sessionId: string;
      attemptId: string;
      usage: ProviderUsage;
    }): Promise<{
      costUsd: number;
      pricedBy: PricedBy;
      ledgerForeignRow?: true;
      reservedWithPriceVersion?: string;
    }> {
      // Decided by the session row, never by the model the answer names
      // (the upstream's to pick) or by this API's catalog (another replica's
      // may differ mid-rollout).
      const result = await work.recordProviderUsageAtomic({
        ...report,
        priceFor: (session) =>
          session.unmetered
            ? { costUsd: 0, pricedBy: "unmetered" }
            : priceSettledUsage(report.usage, session.requestModel),
        priceVersion: PRICE_VERSION,
      });
      if (result.outcome === "unknown_attempt") {
        throw new WorkerGatewayError(
          404,
          "NOT_FOUND",
          "No such attempt of that session",
        );
      }
      if (result.outcome === "conflict") {
        throw new WorkerGatewayError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "That exchange was reported with other usage",
        );
      }
      return {
        costUsd: result.costUsd,
        pricedBy: result.pricedBy,
        ...(result.ledgerForeignRow ? { ledgerForeignRow: true } : {}),
        ...(result.reservedWithPriceVersion === undefined
          ? {}
          : { reservedWithPriceVersion: result.reservedWithPriceVersion }),
      };
    },

    // A provider request's grant when its token is a conversation call's;
    // null for any other token, which authorizeEgress then judges.
    authorizeConversationCallEgress(request: {
      token: string;
      /** The proxy's exchange, which the call's token is bound to. */
      exchange_id?: string | undefined;
      registeredPrivateUpstream?: boolean | undefined;
      /** The proxy said it reads a deny list on a public grant. */
      registeredPublicDeny?: boolean | undefined;
    }): Promise<
      ConversationCallEgressGrant | ConversationTurnCallRefused | null
    > {
      return authorizedConversationEgress(
        request.token,
        request.exchange_id,
        proxyReads(request),
      );
    },

    // What a conversation call used, from the exchange its token is bound
    // to: settled on the account it was reserved on, never on a session.
    async recordConversationCallUsage(report: {
      exchangeId: string;
      callId: string;
      usage: ProviderUsage;
    }): Promise<{ costUsd: number; pricedBy: PricedBy }> {
      const callId = conversationCallIdSchema.safeParse(report.callId);
      if (deps.conversationCalls === undefined || !callId.success) {
        throw new WorkerGatewayError(404, "NOT_FOUND", "No such call");
      }
      // Priced from the model the call was issued for and the one that
      // answered, as a session's call settles. A replayed report prices
      // nothing: what its first settlement charged stands, and so does what
      // it stored as settling it (from the two models on a call an older
      // image settled, which stored nothing).
      const result = await deps.conversationCalls.store.settleAtomic({
        callId: callId.data,
        exchangeId: report.exchangeId,
        usage: report.usage,
        priceFor: (call) =>
          call.unmetered
            ? { costUsd: 0, pricedBy: "unmetered" }
            : priceSettledUsage(report.usage, call.model),
      });
      switch (result.outcome) {
        case "unknown_call":
          throw new WorkerGatewayError(404, "NOT_FOUND", "No such call");
        case "conflict":
          throw new WorkerGatewayError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "That call is another exchange's or was reported with other usage",
          );
        default:
          return {
            costUsd: result.costUsd,
            pricedBy:
              result.pricedBy ??
              (result.unmetered
                ? "unmetered"
                : priceSettledUsage(report.usage, result.model).pricedBy),
          };
      }
    },

    async nextInput(
      principal: WorkerPrincipal,
      request: NextInputRequest,
    ): Promise<NextInputResponse> {
      const fence = requireScope(principal, request);
      const stop = deps.options.stopWaiting;
      const deadline =
        now().getTime() + Math.min(request.wait_ms ?? 0, maxWaitMs);
      const due = () => stop?.aborted === true || now().getTime() >= deadline;
      const ask = async (budget: SessionBudget) =>
        work.nextInputPending({ fence, budget });
      // The first read is the fenced one, and so is every read a poll
      // answers on. A poll that waits asks in between, without a lock,
      // whether the fenced read would say anything new: the session row was
      // otherwise locked four times a second for every idle worker.
      for (let first = true; ; first = false) {
        // Armed before the read, so a notification that lands between the
        // read and the wait still ends the wait.
        const waiting = new AbortController();
        const cut = () => waiting.abort();
        stop?.addEventListener("abort", cut, { once: true });
        const notified = deps.wakeup?.wait(fence.sessionId, waiting.signal);
        try {
          const budget = await budgetNow();
          const pending = first || due() || (await ask(budget));
          if (pending) {
            const result = await work.nextInputAtomic({
              fence,
              now: now(),
              budget,
              ...(deps.engines === undefined ? {} : { engines: deps.engines }),
            });
            if (result.outcome !== "ok") rejected(result);
            // A draining attempt is never handed new input, and neither is a
            // session over budget, so waiting out the poll would only hold up
            // the shutdown.
            if (
              result.input ||
              result.draining === true ||
              result.blocked !== undefined ||
              due()
            ) {
              const coAuthor = result.input
                ? await turnCoAuthor(fence.sessionId, result.input.actorId)
                : undefined;
              const contentMode = deps.telemetry?.contentMode();
              return {
                input: result.input
                  ? {
                      turn_id: result.input.turnId,
                      input_id: result.input.inputId,
                      message: result.input.message,
                      delivery_started_at:
                        result.input.deliveryStartedAt.toISOString(),
                      ...(coAuthor === undefined
                        ? {}
                        : { co_author: coAuthor }),
                      ...(result.input.traceContext === null
                        ? {}
                        : { trace_context: result.input.traceContext }),
                      ...(contentMode === undefined
                        ? {}
                        : { content_mode: contentMode }),
                      memory_access: result.input.memoryAccess,
                    }
                  : null,
                lease_expires_at: result.leaseExpiresAt.toISOString(),
                ...(result.blocked !== undefined
                  ? { draining: true, reason: result.blocked }
                  : result.draining === true
                    ? { draining: true }
                    : {}),
              };
            }
          }
          // Something is queued that the fenced read did not hand over: a
          // pause, a takeover, a checkpoint owed. What holds it back can
          // lift without a word to this session, so it is read as often as
          // it always was. A poll waits long only while the head of the
          // queue is nothing it could be given.
          const held = first ? await ask(budget) : pending;
          // Never sleep past the deadline the caller asked for: a one
          // millisecond wait must not cost a whole poll interval.
          const nap = sleep(
            Math.min(
              held ? shortPollIntervalMs : pollIntervalMs(),
              deadline - now().getTime(),
            ),
            waiting.signal,
          );
          await (notified === undefined ? nap : Promise.race([nap, notified]));
        } finally {
          stop?.removeEventListener("abort", cut);
          waiting.abort();
        }
      }
    },

    async heartbeat(
      principal: WorkerPrincipal,
      request: HeartbeatRequest,
    ): Promise<HeartbeatResponse> {
      const fence = requireScope(principal, request);
      if (!HEARTBEAT_STATES.has(request.attempt_state)) {
        throw new WorkerGatewayError(
          400,
          "BAD_REQUEST",
          `attempt_state ${request.attempt_state} cannot be reported by a heartbeat`,
        );
      }
      const at = now();
      const result = await work.heartbeatAtomic({
        credentialTtlMs: sessionTokenTtlMs,
        fence,
        now: at,
        leaseTtlMs,
        attemptState: request.attempt_state,
        ...(request.transcript === undefined
          ? {}
          : {
              transcript: {
                persistedAt:
                  request.transcript.persisted_at === null
                    ? null
                    : new Date(request.transcript.persisted_at),
                mirrorError: request.transcript.mirror_error,
              },
            }),
      });
      if (result.outcome !== "ok") rejected(result);
      return {
        lease_expires_at: result.leaseExpiresAt.toISOString(),
        lease_remaining_ms: result.leaseRemainingMs,
        // A hint, read after the fenced write: the worker's pendingControl
        // poll is what actually hands anything over. A failed read must not
        // turn the lease already renewed into an error the worker reads as
        // lost; the next beat reads it again.
        control_pending:
          ((await pending?.hasUndelivered(fence).catch(() => false)) ??
            false) ||
          (await attachmentsWaiting(fence.sessionId)),
      };
    },

    async appendEvents(
      principal: WorkerPrincipal,
      request: AppendEventsRequest,
    ): Promise<AppendEventsResponse> {
      const fence = requireScope(principal, request);
      const runtimeKind =
        principal.kind === "session"
          ? ((principal.runtimeKind ?? null) as RuntimeKind | null)
          : null;
      const reported = request.tool_decisions ?? [];
      const toolAudits = reported.flatMap((report) =>
        report === null ? [] : [sanitizeToolDecision(report)],
      );
      const result = await work.commitEventsAtomic({
        fence,
        turnId: request.turn_id,
        now: now(),
        events: request.events,
        ...(toolAudits.length === 0 ? {} : { toolAudits }),
        ...(neutralize === undefined
          ? {}
          : {
              neutral: (event: WorkerEvent) =>
                neutralFieldsOf(neutralize, runtimeKind, event),
            }),
      });
      if (result.outcome === "turn_not_found") {
        throw new WorkerGatewayError(
          404,
          "NOT_FOUND",
          "Unknown turn_id, or the turn is not running on this attempt",
        );
      }
      if (result.outcome === "turn_finalized") {
        throw new WorkerGatewayError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "Turn is already finalized; its event stream is closed",
        );
      }
      if (result.outcome === "sequence_gap") {
        throw new WorkerGatewayError(
          400,
          "BAD_REQUEST",
          `Events must continue the durable prefix; resume from source_sequence ${result.acceptedThrough + 1}`,
        );
      }
      if (result.outcome === "event_conflict") {
        throw new WorkerGatewayError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "A source_sequence was already stored with different content",
        );
      }
      if (result.outcome !== "ok") rejected(result);
      const dropped = reported.length - toolAudits.length;
      const audit = result.toolAudit;
      if (
        dropped > 0 ||
        (audit !== undefined && (audit.conflicts > 0 || audit.unverified > 0))
      ) {
        deps.onToolAudit?.({
          sessionId: fence.sessionId,
          attemptId: fence.attemptId,
          dropped,
          conflicts: audit?.conflicts ?? 0,
          unverified: audit?.unverified ?? 0,
        });
      }
      return {
        accepted_through: result.acceptedThrough,
        cursor: result.cursor,
      };
    },

    async registerPending(
      principal: WorkerPrincipal,
      request: RegisterPendingRequest,
    ): Promise<RegisterPendingResponse> {
      const fence = requireScope(principal, request);
      const checkpoint =
        request.checkpoint === undefined
          ? undefined
          : await approvalCheckpointOf(
              fence,
              request.turn_id,
              request.checkpoint,
            );
      // Read before the transaction, never on its connection or its clock;
      // a failure refuses only a new row, so a replay still lands.
      const ttl = await pendingTtlMs().then(
        (ms) => ({ ms }),
        (error: unknown) => ({ error }),
      );
      const timedPark =
        request.timed_park === true && deps.options.timedPark !== undefined
          ? await deps.options.timedPark().catch(() => null)
          : null;
      // Read before the transaction too: it may ask Slack who is in a
      // private channel. A replay keeps its row whatever this says now.
      const noApprover =
        deps.noApprover === undefined
          ? null
          : await deps.noApprover({
              sessionId: fence.sessionId,
              attemptId: fence.attemptId,
              turnId: request.turn_id,
            });
      const result = await requirePending().registerAtomic({
        fence,
        turnId: request.turn_id,
        requestId: request.request_id,
        inputHash: request.input_hash,
        request: request.request,
        ...(request.announce === undefined
          ? {}
          : { announce: request.announce }),
        ttlMs: () => {
          if ("error" in ttl) throw ttl.error;
          return ttl.ms;
        },
        ...(checkpoint === undefined ? {} : { checkpoint }),
        ...(request.checkpoint_failure === undefined
          ? {}
          : { checkpointFailure: request.checkpoint_failure }),
        ...(noApprover === null ? {} : { noApprover }),
        ...(timedPark === null ? {} : { timedPark }),
      });
      if (result.outcome === "no_approver") {
        // Not retryable: the worker denies the call at once rather than
        // hold the engine for an answer no one may give.
        throw new WorkerGatewayError(
          409,
          "NO_APPROVER",
          "No one may answer this request where its session was asked, so it is refused without waiting",
        );
      }
      if (result.outcome === "turn_not_found") {
        throw new WorkerGatewayError(
          404,
          "NOT_FOUND",
          "Unknown turn_id, or the turn is not running on this attempt",
        );
      }
      if (result.outcome === "conflict") {
        throw new WorkerGatewayError(
          409,
          "IDEMPOTENCY_CONFLICT",
          "request_id is already registered for a different or settled request",
        );
      }
      if (result.outcome === "turn_interrupted") {
        throw new WorkerGatewayError(
          409,
          "REQUEST_STALE",
          "The turn is being interrupted and takes no new requests",
        );
      }
      if (!("expiresAt" in result)) return rejected(result);
      return {
        request_id: request.request_id,
        expires_at: result.expiresAt.toISOString(),
        expires_in_ms: result.expiresInMs,
      };
    },

    async pendingControl(
      principal: WorkerPrincipal,
      request: PendingControlRequest,
    ): Promise<PendingControlResponse> {
      const fence = requireScope(principal, request);
      const result = await requirePending().pendingControlAtomic({
        fence,
        answersAfter: request.answers_after,
        settled: request.settled ?? [],
        ...(request.delivered === undefined
          ? {}
          : { delivered: request.delivered }),
      });
      if (result.outcome !== "ok") return rejected(result);
      if (request.attached !== undefined && deps.attachments !== undefined) {
        // Not in the poll's transaction: a report that arrives after the
        // session changed hands settles nothing, and is fetched again by the
        // attempt that now owns it.
        const settled = await deps.attachments.settle(fence, request.attached);
        if (settled.outcome !== "ok") rejected(settled);
      }
      const attachments = await attachOrders(
        fence,
        request.capabilities?.repository_pins === true,
      );
      return {
        ...(attachments === undefined ? {} : { attachments }),
        control:
          result.control === null
            ? null
            : {
                control_id: result.control.controlId,
                kind: result.control.kind,
                target_turn_id: result.control.turnId,
                issued_at: result.control.issuedAt.toISOString(),
              },
        answers: result.answers.map((item) => ({
          sequence: item.sequence,
          answer: withoutUnparsedRemember(item.answer, request.capabilities),
          input_hash: item.inputHash,
          // An image that did not announce `answer_surface` has a strict
          // schema that refuses the field along with the whole poll.
          ...(item.answerSurface == null ||
          request.capabilities?.answer_surface !== true
            ? {}
            : { answer_surface: item.answerSurface }),
        })),
      };
    },

    async invalidateApprovalCheckpoint(
      principal: WorkerPrincipal,
      request: InvalidateApprovalCheckpointRequest,
    ): Promise<InvalidateApprovalCheckpointResponse> {
      const fence = requireScope(principal, request);
      const result = await requirePending().invalidateApprovalCheckpointAtomic({
        fence,
        manifestRef: request.manifest_ref,
      });
      if (result.outcome !== "ok") return rejected(result);
      return { invalidated: result.invalidated };
    },

    // A worker that does not ask `/allow-check` hears a caller limit's
    // refusal as a plain no: the call goes to a person.
    async sessionAllow(
      principal: WorkerPrincipal,
      request: SessionAllowRequest,
    ): Promise<SessionAllowResponse> {
      const { grant_request_id: requestId, ...call } = request;
      const judged = await judgeAllow(
        principal,
        { ...call, allow: "session", request_id: requestId },
        true,
      );
      return { allowed: judged.allowed };
    },

    allowCheck(
      principal: WorkerPrincipal,
      request: AllowCheckRequest,
    ): Promise<AllowCheckResponse> {
      return judgeAllow(principal, request);
    },
    async parkDeclined(
      principal: WorkerPrincipal,
      request: ParkDeclinedRequest,
    ): Promise<ParkDeclinedResponse> {
      const fence = requireScope(principal, request);
      const result = await requirePending().parkDeclinedAtomic({
        fence,
        pauseControlId: request.pause_control_id,
        reason: request.reason,
      });
      if (result.outcome !== "ok") return rejected(result);
      return { reverted: result.reverted };
    },

    async requestPark(
      principal: WorkerPrincipal,
      request: RequestParkRequest,
    ): Promise<RequestParkResponse> {
      const fence = requireScope(principal, request);
      const result = await requirePending().requestParkAtomic({
        fence,
        turnId: request.turn_id,
      });
      switch (result.outcome) {
        case "ok":
          return { pause_control_id: result.pauseControlId };
        case "not_found":
          throw new WorkerGatewayError(
            404,
            "NOT_FOUND",
            "Unknown turn_id, or the turn is not running on this attempt",
          );
        case "refused":
          throw new WorkerGatewayError(
            409,
            "REQUEST_STALE",
            `The turn cannot be parked: ${result.reason}`,
          );
        default:
          return rejected(result);
      }
    },

    async finalize(
      principal: WorkerPrincipal,
      request: FinalizeRequest,
    ): Promise<FinalizeResponse> {
      const fence = requireScope(principal, request);
      const attempt = {
        fence,
        now: now(),
        turnId: request.turn_id,
        finalizeKey: request.finalize_key,
        finalSourceSequence: request.final_source_sequence,
        terminal: request.terminal,
        checkpoint: request.checkpoint,
      };
      // A finalize that already committed is answered from the stored turn.
      // Re-verifying its checkpoint could fail for a reason that has nothing
      // to do with this turn, and the worker has no other way to learn a
      // result that is already durable; nor do the limits, which it needs not.
      const settled = await work.peekFinalizeAtomic(attempt);
      if (settled.outcome !== "open") return finalizeAnswer(settled);
      const budget = await budgetNow();
      let checkpointVersionsHeld = false;
      let checkpointTranscriptBytes: number | undefined;
      let checkpointOutputs: readonly CheckpointOutputObject[] | undefined;
      let checkpointOutputsDigest: string | null | undefined;
      let checkpointRuntime: RuntimeFingerprint | undefined;
      if (request.checkpoint) {
        const checkpoint = request.checkpoint;
        const verdict = await checkpointInfrastructure(() =>
          checkpoints.verify({
            fence,
            turnId: request.turn_id,
            checkpoint,
            at: attempt.now,
          }),
        );
        if (verdict.status === "rejected") {
          // A transcript past the limits is where the engine session stands,
          // not a fault of this upload: recorded before the refusal, so the
          // session takes no new turn whatever the worker reports next.
          if (verdict.limit !== undefined) {
            const state = await work.checkpointStateAtomic({
              fence,
              now: now(),
              pendingReason: verdict.limit,
            });
            if (state.outcome !== "ok") rejected(state);
          }
          throw new WorkerGatewayError(
            409,
            "CHECKPOINT_UNAVAILABLE",
            `Checkpoint manifest rejected: ${verdict.reason}`,
          );
        }
        checkpointVersionsHeld = verdict.versionsHeld === true;
        checkpointTranscriptBytes = verdict.transcriptBytes;
        checkpointOutputs = verdict.outputs;
        checkpointOutputsDigest = verdict.outputsDigest;
        checkpointRuntime = verdict.runtime;
      }
      // Verification is a network call that can outlast the lease, so the
      // fence is judged against the clock at commit time, not the one this
      // request started with.
      const finalized = await work.finalizeAtomic({
        ...attempt,
        budget,
        checkpointVersionsHeld,
        ...(checkpointTranscriptBytes === undefined
          ? {}
          : { checkpointTranscriptBytes }),
        ...(checkpointOutputs === undefined ? {} : { checkpointOutputs }),
        ...(checkpointOutputsDigest === undefined
          ? {}
          : { checkpointOutputsDigest }),
        ...(checkpointRuntime === undefined ? {} : { checkpointRuntime }),
        now: now(),
      });
      // Not awaited: naming the session must never hold up its turn.
      if (
        deps.titles !== undefined &&
        finalized.outcome === "finalized" &&
        finalized.result.status === "completed" &&
        request.turn_id === FIRST_TURN_ID
      ) {
        void deps.titles.titler.afterFirstTurn({
          sessionId: fence.sessionId,
          attemptId: fence.attemptId,
        });
      }
      return finalizeAnswer(finalized);
    },

    // A checkpoint for a turn that has already ended: the attempt's last
    // one went without (its run was not quiet, or the publish failed), and
    // the capture was taken again between turns or before an idle exit. The
    // manifest is verified as a finalize verifies one; which turn it may be
    // put on is the store's to judge, under the fence.
    async commitCheckpoint(
      principal: WorkerPrincipal,
      request: CheckpointCommitRequest,
    ): Promise<CheckpointCommitResponse> {
      const fence = requireScope(principal, request);
      const attempt = {
        fence,
        turnId: request.turn_id,
        checkpoint: request.checkpoint,
      };
      const answer = (
        result: Awaited<ReturnType<typeof work.commitCheckpointAtomic>>,
      ): CheckpointCommitResponse => {
        switch (result.outcome) {
          case "committed":
          case "replayed":
            return {
              turn_id: result.turnId,
              checkpoint_revision: result.revision,
            };
          case "turn_not_found":
            throw new WorkerGatewayError(
              404,
              "NOT_FOUND",
              "Turn is not delivered to this attempt",
            );
          case "turn_refused":
            throw new WorkerGatewayError(
              409,
              "REQUEST_STALE",
              `No checkpoint is committed onto turn ${request.turn_id}: ${result.reason}`,
            );
          case "checkpoint_conflict":
            throw new WorkerGatewayError(
              409,
              "REVISION_CONFLICT",
              `The checkpoint pointer stands at ${result.currentRevision ?? "none"}; request the next revision and upload again`,
            );
          default:
            return rejected(result);
        }
      };
      const settled = await work.peekCheckpointCommitAtomic(attempt);
      if (settled.outcome !== "open") return answer(settled);
      const verdict = await checkpointInfrastructure(() =>
        checkpoints.verify({
          fence,
          turnId: request.turn_id,
          checkpoint: request.checkpoint,
          at: now(),
        }),
      );
      if (verdict.status === "rejected") {
        if (verdict.limit !== undefined) {
          // Not recorded for a turn that started while the manifest was
          // read: the store judges that with the write.
          const state = await work.checkpointStateAtomic({
            fence,
            now: now(),
            pendingReason: verdict.limit,
            outsideTurnId: request.turn_id,
          });
          if (state.outcome !== "ok") rejected(state);
        }
        throw new WorkerGatewayError(
          409,
          "CHECKPOINT_UNAVAILABLE",
          `Checkpoint manifest rejected: ${verdict.reason}`,
        );
      }
      return answer(
        await work.commitCheckpointAtomic({
          ...attempt,
          now: now(),
          checkpointVersionsHeld: verdict.versionsHeld === true,
          ...(verdict.transcriptBytes === undefined
            ? {}
            : { checkpointTranscriptBytes: verdict.transcriptBytes }),
          ...(verdict.outputs === undefined
            ? {}
            : { checkpointOutputs: verdict.outputs }),
          ...(verdict.outputsDigest === undefined
            ? {}
            : { checkpointOutputsDigest: verdict.outputsDigest }),
          ...(verdict.runtime === undefined
            ? {}
            : { checkpointRuntime: verdict.runtime }),
        }),
      );
    },

    // Where the next checkpoint goes. The fenced read comes first: a stale
    // attempt gets STALE_EPOCH here rather than a key it would upload to for
    // nothing, and the runtime's durable refusal is recorded before the
    // answer says "blocked", so a crash in between cannot lose it.
    async requestCheckpoint(
      principal: WorkerPrincipal,
      request: CheckpointRequest,
    ): Promise<CheckpointRequestResponse> {
      const fence = requireScope(principal, request);
      const service = requireProtocol();
      const durable =
        request.preparation.status === "rejected"
          ? checkpointPendingReason(request.preparation)
          : null;
      const state = await work.checkpointStateAtomic({
        fence,
        now: now(),
        ...(durable === null ? {} : { pendingReason: durable }),
        ...(durable === "workspace_too_large"
          ? { workspaceLimitBytes: await checkpointWorkspaceLimitNow() }
          : {}),
      });
      if (state.outcome !== "ok") rejected(state);
      if (request.preparation.status === "rejected") {
        return {
          status: "blocked",
          reason: request.preparation.reason,
          detail: request.preparation.detail,
        };
      }
      // Built from the pointer the fenced transaction read, so the answer
      // and the fence come from one snapshot. The revision it names is the
      // only one finalize will accept next; a pointer that moves in between
      // (another finalize of this attempt) makes the upload a 409 there.
      const preparation = request.preparation;
      const decision = await checkpointInfrastructure(() =>
        service.requestCheckpoint({
          attemptId: fence.attemptId,
          preparation,
          sessionId: fence.sessionId,
          pointer: state.pointer,
        }),
      );
      if (decision.status === "blocked") {
        return {
          status: "blocked",
          reason: decision.reason,
          detail: decision.detail,
        };
      }
      return {
        status: "ready",
        revision: decision.request.revision,
        manifest_ref: decision.request.manifestRef,
      };
    },

    // What the worker's attribution repair tool must not remake. Fenced like a
    // checkpoint request: a worker that no longer
    // owns the session learns that, not the commits.
    async protectedCommits(
      principal: WorkerPrincipal,
      request: ProtectedCommitsRequest,
    ): Promise<ProtectedCommitsResponse> {
      const fence = requireScope(principal, request);
      const service = requireProtocol();
      const protect = service.protectedCommits?.bind(service);
      if (protect === undefined) {
        throw new WorkerGatewayError(
          409,
          "CHECKPOINT_UNAVAILABLE",
          "This control plane cannot list the commits a checkpoint protects",
        );
      }
      const state = await work.checkpointStateAtomic({ fence, now: now() });
      if (state.outcome !== "ok") rejected(state);
      const commits = await checkpointInfrastructure(() =>
        protect({
          sessionId: fence.sessionId,
          pointer: state.pointer,
        }),
      );
      return { commits };
    },

    // The claim's unpinned repositories as the worker fetched them, kept
    // first-writer-wins, and the pinned ones it could not fetch at their
    // pin. Only a repository the session may work on now is kept or marked;
    // the rest are left out of the answer, and the worker keeps what it
    // fetched for them this attempt only.
    async repositoryPins(
      principal: WorkerPrincipal,
      request: RepositoryPinsRequest,
    ): Promise<RepositoryPinsResponse> {
      const fence = requireScope(principal, request);
      if (deps.repositoryPins === undefined) return { pins: [] };
      const allowed = new Set(
        (await deps.github?.additionalRepositories?.(fence.sessionId)) ?? [],
      );
      const pinsOf = (listed: RepositoryPinsRequest["pins"]) => {
        const seen = new Set<string>();
        return listed.flatMap((pin) => {
          if (!allowed.has(pin.repository_id) || seen.has(pin.repository_id)) {
            return [];
          }
          seen.add(pin.repository_id);
          return [{ repositoryId: pin.repository_id, commit: pin.commit }];
        });
      };
      // A pin outlives the attempt: the store checks the fence in the
      // transaction that writes it, so a lease lost meanwhile writes nothing.
      const kept = await deps.repositoryPins.pin(
        fence,
        pinsOf(request.pins),
        pinsOf(request.restore_failed ?? []),
      );
      if (kept.outcome !== "ok") rejected(kept);
      return {
        pins: [...kept.pins].map(([repository_id, commit]) => ({
          repository_id,
          commit,
        })),
      };
    },

    // The committed checkpoint as a download list, or the reason there is
    // none the worker may resume from. Fenced like every post-claim call: a
    // worker that no longer owns the session learns that, not the plan.
    async restorePlan(
      principal: WorkerPrincipal,
      request: RestorePlanRequest,
    ): Promise<RestorePlanResponse> {
      const fence = requireScope(principal, request);
      const service = requireProtocol();
      const state = await work.checkpointStateAtomic({ fence, now: now() });
      if (state.outcome !== "ok") rejected(state);
      const result = await checkpointInfrastructure(() =>
        service.getRestorePlan({
          runtime: {
            cliVersion: request.runtime.cli_version,
            engine: request.runtime.engine,
            profileSha256: request.runtime.profile_sha256,
            sdkVersion: request.runtime.sdk_version,
          },
          ...(request.alternate_profile_sha256s === undefined
            ? {}
            : { alternateProfileSha256s: request.alternate_profile_sha256s }),
          sessionId: fence.sessionId,
          // A pointer the claim did not hand out is not one to restore: a
          // retired one belongs to the engine session start_fresh gave up.
          pointer: state.restorable ? state.pointer : null,
        }),
      );
      // A refusal is the end of a resume from `paused` that stands on this
      // pointer; the session is handed to an operator in its own fenced
      // transaction, rechecked there. Any other session is left alone.
      const refusal =
        result.status === "ready"
          ? null
          : result.status === "none"
            ? "no committed checkpoint to restore"
            : result.status === "unavailable"
              ? result.reason
              : `the checkpoint is incompatible with this worker: ${result.mismatches
                  .map((m) => `${m.field} ${m.expected} != ${m.found}`)
                  .join(", ")}`;
      if (refusal !== null) {
        const failed = await work.failResumeAtomic({
          fence,
          now: now(),
          pointerRevision: state.pointer?.revision ?? null,
          error: {
            code: "CHECKPOINT_UNAVAILABLE",
            message: `the resume could not restore its checkpoint: ${refusal}`,
          },
        });
        if (failed.outcome !== "ok") rejected(failed);
        return restorePlanOnWire(result);
      }
      if (result.status !== "ready") return restorePlanOnWire(result);
      // A ready plan exists only with a pointer: "none" answered above.
      const pointerRevision =
        state.pointer?.revision ??
        result.plan.fallback?.pointerRevision ??
        result.plan.revision;
      const fallback = result.plan.fallback;
      if (fallback !== undefined) {
        // A resume from `paused` promised the pointer's state; an older one
        // is not that resume, so the owner decides (with).
        // A session that is not resuming takes the fallback as before.
        const failed = await work.failResumeAtomic({
          fence,
          now: now(),
          pointerRevision,
          error: {
            code: "CHECKPOINT_UNAVAILABLE",
            message: `the resume could not restore its checkpoint: revision ${pointerRevision} is damaged and only revision ${result.plan.revision} verifies`,
          },
        });
        if (failed.outcome !== "ok") rejected(failed);
        else if (failed.failed) {
          throw new WorkerGatewayError(
            409,
            "CHECKPOINT_UNAVAILABLE",
            `Revision ${pointerRevision} is damaged; the resume it was to restore is handed to an operator rather than resumed from revision ${result.plan.revision}`,
          );
        }
      }
      const recorded = await work.recordRestoreBaseAtomic({
        fence,
        now: now(),
        pointerRevision,
        fallback:
          fallback === undefined
            ? null
            : { revision: result.plan.revision, skipped: fallback.skipped },
      });
      switch (recorded.outcome) {
        case "ok":
          return restorePlanOnWire(result);
        case "pointer_moved":
          throw new WorkerGatewayError(
            409,
            "REVISION_CONFLICT",
            `The checkpoint pointer moved to ${recorded.currentRevision ?? "none"} while the plan was judged; ask for the plan again`,
          );
        case "base_changed":
          throw new WorkerGatewayError(
            409,
            "CHECKPOINT_UNAVAILABLE",
            `This attempt was already handed revision ${recorded.recordedRevision} to restore; a new attempt must start over`,
          );
        default:
          return rejected(recorded);
      }
    },

    async release(
      principal: WorkerPrincipal,
      request: ReleaseRequest,
    ): Promise<ReleaseResponse> {
      const fence = requireScope(principal, request);
      const result = await work.releaseAtomic({
        fence,
        now: now(),
        reason: request.reason,
        ...(request.pause_control_id === undefined
          ? {}
          : { pauseControlId: request.pause_control_id }),
        ...(request.stop_kind === "drain" ? { drained: true } : {}),
      });
      if ("refused" in result) {
        switch (result.refused) {
          case "pause_stale":
            throw new WorkerGatewayError(
              409,
              "REQUEST_STALE",
              "The pause this release answers is no longer the session's open one",
            );
          case "pause_blocked":
            throw new WorkerGatewayError(
              409,
              "CHECKPOINT_UNAVAILABLE",
              `The pause cannot commit yet (${result.reason}); keep the lease`,
            );
          default:
            return rejected({ outcome: "lease_expired" });
        }
      }
      return { released: result.released };
    },

    async ready(
      principal: WorkerPrincipal,
      request: WorkerReadyRequest,
    ): Promise<WorkerReadyResponse> {
      const fence = requireScope(principal, request);
      const result = await work.readyAtomic({
        fence,
        now: now(),
        restoredRevision: request.restored_revision,
        ...(request.unrestored_paths === undefined ||
        request.restored_revision === null
          ? {}
          : { unrestoredPaths: request.unrestored_paths }),
      });
      if (result.outcome === "restore_mismatch") {
        throw new WorkerGatewayError(
          409,
          "CHECKPOINT_UNAVAILABLE",
          "The session was not resumed onto the checkpoint this worker restored; the resume failed",
        );
      }
      if (result.outcome !== "ok") rejected(result);
      return { activated: result.activated };
    },
  };
}

export type WorkerGateway = ReturnType<typeof createWorkerGateway>;
