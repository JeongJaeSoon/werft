import {
  type AllowCheckRequest,
  type AllowCheckResponse,
  type AllowRulesRequest,
  type AllowRulesResponse,
  type AppendEventsRequest,
  type AppendEventsResponse,
  type AttachedEnvironmentRequest,
  type AttachedEnvironmentResponse,
  allowCheckResponseSchema,
  allowRulesResponseSchema,
  apiErrorResponseReadSchema,
  appendEventsResponseSchema,
  attachedEnvironmentResponseSchema,
  type BootstrapClaimRequest,
  type BootstrapClaimResponse,
  bootstrapClaimResponseSchema,
  type CheckpointCommitRequest,
  type CheckpointCommitResponse,
  type CheckpointRequest,
  type CheckpointRequestResponse,
  checkpointCommitResponseSchema,
  checkpointRequestResponseSchema,
  type FinalizeRequest,
  type FinalizeResponse,
  finalizeResponseSchema,
  type HeartbeatRequest,
  type HeartbeatResponse,
  type HistoryFetchRequest,
  type HistoryFetchResponse,
  heartbeatResponseSchema,
  historyFetchResponseSchema,
  type ImagePackagesDigest,
  type ImagePackagesRequest,
  type ImagePackagesResponse,
  type InvalidateApprovalCheckpointRequest,
  type InvalidateApprovalCheckpointResponse,
  imagePackagesResponseSchema,
  invalidateApprovalCheckpointResponseSchema,
  type MemoryFilesRequest,
  type MemoryFilesResponse,
  type MemoryHarvestRequest,
  type MemoryHarvestResponse,
  memoryFilesResponseSchema,
  memoryHarvestResponseSchema,
  type NextInputRequest,
  type NextInputResponse,
  nextInputResponseSchema,
  type ParkDeclinedRequest,
  type ParkDeclinedResponse,
  type PendingControlRequest,
  type PendingControlResponse,
  type PreparedEnvironmentRequest,
  type PreparedEnvironmentResponse,
  type PrivateRepositoriesRequest,
  type PrivateRepositoriesResponse,
  type ProtectedCommitsRequest,
  type ProtectedCommitsResponse,
  parkDeclinedResponseSchema,
  pendingControlResponseSchema,
  preparedEnvironmentRoute,
  privateRepositoriesResponseSchema,
  protectedCommitsResponseSchema,
  type RegisterPendingRequest,
  type RegisterPendingResponse,
  type ReleaseRequest,
  type ReleaseResponse,
  type RepositoryPinsRequest,
  type RepositoryPinsResponse,
  type RestorePlanRequest,
  type RestorePlanResponse,
  registerPendingResponseSchema,
  releaseResponseSchema,
  repositoryPinsResponseSchema,
  requestBodyInvalidDetailsSchema,
  restorePlanResponseSchema,
  type SentFilesRequest,
  type SentFilesResponse,
  type SessionFileAnswer,
  type SessionFileRequest,
  type StartupReportRequest,
  type StartupReportResponse,
  sentFilesResponseSchema,
  sessionFileAnswerSchema,
  startupReportResponseSchema,
  type ToldErrorsRequest,
  type ToldErrorsResponse,
  toldErrorsResponseSchema,
  type WorkerCapabilities,
  type WorkerReadyRequest,
  type WorkerReadyResponse,
  type WorkspaceStampRequest,
  type WorkspaceStampResponse,
  workerReadyResponseSchema,
  workspaceStampResponseSchema,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import {
  claimWithBoundToken,
  type EgressBind,
  type EgressBindWarn,
} from "./egress-bind.ts";
import { messageOf as message } from "./message-of.ts";

import type { WorkerGatewaySession } from "./worker-host.ts";

// The capability keys a control-host older than the key refuses as a 400.
// `approval_remember` is not among them: no server old enough exists.
const REFUSABLE_CAPABILITIES = [
  "platform_tool_trust",
  "permission_rules",
  "builtin_tool_values",
  "response_language",
  "follow_user_language",
  "web_fetch_preflight",
  "answer_surface",
  "repository_pins",
  "workspace_mcp",
  "workspace_mcp_wide",
  "workspace_mcp_ordered",
  "workspace_mcp_sign_in_again",
  "workspace_mcp_asks",
  "workspace_mcp_agent_account_off",
  "qualified_extension_names",
  "renamed_extension_plugins",
  "werft_mcp",
  "session_allow_check",
  "session_allow_rules",
  "classifier_approval",
  "grant_policy",
  "classifier_park",
  "repository_instructions",
  "agent_memory",
  "agent_memory_folders",
  "boundary_stop",
  "egress_start_bind",
  "workspace_restore",
  "workspace_stale",
  "workspace_reuse",
  "remote_base_restore",
  "attached_base_restore",
  "egress_trust",
  "agents_md",
  "session_environment",
  "session_shell_environment",
  "file_check",
  "attached_environment",
  "grant_folder",
  "classifier_blocked",
  "contents_on_demand",
] as const;

// Only what a response body has to answer, so the worker never imports zod.
type Decoder<T> = { parse(value: unknown): T };

/** Only the call this client makes, so a test double need not be a whole fetch. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type HttpWorkerGatewayClientOptions = {
  baseUrl: string;
  /**
   * What the launch is proved with to start; a function is asked at each
   * request. `useCredential` swaps in the session token.
   */
  credential: string | (() => string);
  fetch?: FetchLike;
  requestTimeoutMs: number;
  /**
   * Binds a claim's egress trace ID through the egress proxy, for a
   * claim that announced `egress_start_bind` to a server that took it.
   */
  egressBind?: EgressBind;
  /** Where a bind that failed is told. */
  warn?: EgressBindWarn;
  /** The image's package list digest, announced with every claim. */
  imagePackagesDigest?: ImagePackagesDigest;
};

/**
 * The client half of the worker protocol. The API mounts it
 * under `/internal`, and the launcher hands out the bare origin, so the
 * prefix is this client's to add. The worker
 * container reaches the gateway through the egress proxy, which fetch reads
 * out of the proxy environment variables the launcher sets; nothing here
 * addresses the daemon host.
 */
export class HttpWorkerGatewayClient implements WorkerGatewaySession {
  private credential: () => string;
  private readonly baseUrl: string;
  private readonly call: FetchLike;
  private readonly requestTimeoutMs: number;
  private readonly egressBind: EgressBind | undefined;
  private readonly warn: EgressBindWarn;
  private readonly imagePackagesDigest: ImagePackagesDigest | undefined;

  constructor(options: HttpWorkerGatewayClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    const { credential } = options;
    this.credential =
      typeof credential === "string" ? () => credential : credential;
    this.call =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.egressBind = options.egressBind;
    this.warn = options.warn ?? (() => {});
    this.imagePackagesDigest = options.imagePackagesDigest;
  }

  private currentTraceparent: (() => string | undefined) | undefined;

  useTraceparent(current: () => string | undefined): void {
    this.currentTraceparent = current;
  }

  useCredential(credential: string): void {
    this.credential = () => credential;
  }

  private unconfirmed: (() => Promise<void> | undefined) | undefined;

  holdWhile(unconfirmed: () => Promise<void> | undefined): void {
    this.unconfirmed = unconfirmed;
  }

  async bootstrapClaim(
    request: BootstrapClaimRequest,
  ): Promise<BootstrapClaimResponse> {
    const announced =
      this.imagePackagesDigest === undefined
        ? request
        : { ...request, image_packages: { digest: this.imagePackagesDigest } };
    const claim = await this.withCapabilityFallback(announced, (body) =>
      this.post("/bootstrap-claim", body, bootstrapClaimResponseSchema),
    );
    // A server that refused the key issued the token for the first question
    // to bind, as one before it did: it goes to the engine as it came.
    if (
      this.egressBind === undefined ||
      request.capabilities?.egress_start_bind !== true ||
      this.refusedCapabilities.has("egress_start_bind")
    ) {
      // A token an earlier claim bound would name that attempt, not this one.
      this.egressBind?.skipped?.();
      return claim;
    }
    return claimWithBoundToken(claim, this.egressBind, this.warn);
  }

  // A control-host older than a capability key refuses the whole body for that
  // one key. Rather than leave the worker to exit while the two sides are
  // mid-deploy, send once more without the keys it named: for
  // `platform_tool_trust` the server then hands out no `trusted`, and the
  // tools stay behind the engine's permission stage. Once refused, a key
  // stays off for this client's lifetime.
  private readonly refusedCapabilities = new Set<string>();

  private async withCapabilityFallback<
    R extends { capabilities?: WorkerCapabilities | undefined },
    T,
  >(request: R, send: (body: R) => Promise<T>): Promise<T> {
    const without = (): R => {
      const kept = { ...(request.capabilities ?? {}) } as Record<
        string,
        unknown
      >;
      for (const key of this.refusedCapabilities) delete kept[key];
      return { ...request, capabilities: kept as WorkerCapabilities };
    };
    // Keys refused earlier are left out of every request, and a key sent now
    // that the server refuses is still answered by one more try: an earlier
    // refusal must not use up the fallback for another key.
    const first = this.refusedCapabilities.size > 0 ? without() : request;
    try {
      return await send(first);
    } catch (error) {
      const refused = REFUSABLE_CAPABILITIES.filter(
        (key) =>
          first.capabilities?.[key] !== undefined &&
          refusesCapability(error, key),
      );
      if (refused.length === 0) throw error;
      for (const key of refused) this.refusedCapabilities.add(key);
      return send(without());
    }
  }

  nextInput(request: NextInputRequest): Promise<NextInputResponse> {
    return this.post("/next-input", request, nextInputResponseSchema);
  }

  heartbeat(request: HeartbeatRequest): Promise<HeartbeatResponse> {
    return this.post("/heartbeat", request, heartbeatResponseSchema);
  }

  appendEvents(request: AppendEventsRequest): Promise<AppendEventsResponse> {
    return this.post("/append-events", request, appendEventsResponseSchema);
  }

  registerPending(
    request: RegisterPendingRequest,
  ): Promise<RegisterPendingResponse> {
    return this.post(
      "/register-pending",
      request,
      registerPendingResponseSchema,
    );
  }

  pendingControl(
    request: PendingControlRequest,
  ): Promise<PendingControlResponse> {
    return this.withCapabilityFallback(request, (body) =>
      this.post("/pending-control", body, pendingControlResponseSchema),
    );
  }

  parkDeclined(request: ParkDeclinedRequest): Promise<ParkDeclinedResponse> {
    return this.post("/park-declined", request, parkDeclinedResponseSchema);
  }

  invalidateApprovalCheckpoint(
    request: InvalidateApprovalCheckpointRequest,
  ): Promise<InvalidateApprovalCheckpointResponse> {
    return this.post(
      "/invalidate-approval-checkpoint",
      request,
      invalidateApprovalCheckpointResponseSchema,
    );
  }

  requestCheckpoint(
    request: CheckpointRequest,
  ): Promise<CheckpointRequestResponse> {
    return this.post(
      "/checkpoint-request",
      request,
      checkpointRequestResponseSchema,
    );
  }

  commitCheckpoint(
    request: CheckpointCommitRequest,
  ): Promise<CheckpointCommitResponse> {
    return this.post(
      "/checkpoint-commit",
      request,
      checkpointCommitResponseSchema,
    );
  }

  protectedCommits(
    request: ProtectedCommitsRequest,
  ): Promise<ProtectedCommitsResponse> {
    return this.post(
      "/protected-commits",
      request,
      protectedCommitsResponseSchema,
    );
  }

  repositoryPins(
    request: RepositoryPinsRequest,
  ): Promise<RepositoryPinsResponse> {
    return this.post("/repository-pins", request, repositoryPinsResponseSchema);
  }

  attachedEnvironment(
    request: AttachedEnvironmentRequest,
  ): Promise<AttachedEnvironmentResponse> {
    return this.post(
      "/attached-environment",
      request,
      attachedEnvironmentResponseSchema,
    );
  }

  preparedEnvironment(
    request: PreparedEnvironmentRequest,
  ): Promise<PreparedEnvironmentResponse> {
    return this.post(
      "/prepared-environment",
      request,
      preparedEnvironmentRoute.response,
    );
  }

  allowRules(request: AllowRulesRequest): Promise<AllowRulesResponse> {
    return this.post("/allow-rules", request, allowRulesResponseSchema);
  }

  privateRepositories(
    request: PrivateRepositoriesRequest,
  ): Promise<PrivateRepositoriesResponse> {
    return this.post(
      "/private-repositories",
      request,
      privateRepositoriesResponseSchema,
    );
  }

  imagePackages(request: ImagePackagesRequest): Promise<ImagePackagesResponse> {
    return this.post("/image-packages", request, imagePackagesResponseSchema);
  }

  memoryFiles(request: MemoryFilesRequest): Promise<MemoryFilesResponse> {
    return this.post("/memory-files", request, memoryFilesResponseSchema);
  }

  sessionFile(request: SessionFileRequest): Promise<SessionFileAnswer> {
    return this.post("/session-file", request, sessionFileAnswerSchema);
  }

  sentFiles(request: SentFilesRequest): Promise<SentFilesResponse> {
    return this.post("/sent-files", request, sentFilesResponseSchema);
  }

  toldErrors(request: ToldErrorsRequest): Promise<ToldErrorsResponse> {
    return this.post("/told-errors", request, toldErrorsResponseSchema);
  }

  memoryHarvest(request: MemoryHarvestRequest): Promise<MemoryHarvestResponse> {
    return this.post("/memory-harvest", request, memoryHarvestResponseSchema);
  }

  allowCheck(request: AllowCheckRequest): Promise<AllowCheckResponse> {
    return this.post("/allow-check", request, allowCheckResponseSchema);
  }

  restorePlan(request: RestorePlanRequest): Promise<RestorePlanResponse> {
    return this.post("/restore-plan", request, restorePlanResponseSchema);
  }

  historyFetch(request: HistoryFetchRequest): Promise<HistoryFetchResponse> {
    return this.post("/history-fetch", request, historyFetchResponseSchema);
  }

  ready(request: WorkerReadyRequest): Promise<WorkerReadyResponse> {
    return this.post("/ready", request, workerReadyResponseSchema);
  }

  startup(request: StartupReportRequest): Promise<StartupReportResponse> {
    return this.post("/startup", request, startupReportResponseSchema);
  }

  workspaceStamp(
    request: WorkspaceStampRequest,
  ): Promise<WorkspaceStampResponse> {
    return this.post("/workspace-stamp", request, workspaceStampResponseSchema);
  }

  finalize(request: FinalizeRequest): Promise<FinalizeResponse> {
    return this.post("/finalize", request, finalizeResponseSchema);
  }

  release(request: ReleaseRequest): Promise<ReleaseResponse> {
    return this.post("/release", request, releaseResponseSchema);
  }

  async extensionBundle(
    attemptId: string,
    digest: string,
    options: { maxBytes: number; signal?: AbortSignal },
  ): Promise<Uint8Array> {
    const path = `/attempts/${encodeURIComponent(attemptId)}/extensions/${encodeURIComponent(digest)}`;
    for (let held = this.unconfirmed?.(); held; held = this.unconfirmed?.()) {
      await held;
    }
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    let response: Response;
    try {
      response = await this.call(`${this.baseUrl}/internal/worker${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${this.credential()}` },
        signal:
          options.signal === undefined
            ? timeout
            : AbortSignal.any([timeout, options.signal]),
      });
    } catch (error) {
      throw new WorkerGatewayRequestError(
        0,
        null,
        `GET ${path} did not reach the gateway: ${message(error)}`,
        true,
      );
    }
    if (!response.ok) {
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {}
      const refusal = failure(path, response.status, payload, "GET");
      throw new WorkerGatewayRequestError(
        refusal.status,
        refusal.code,
        refusal.message,
        isTransientStatus(response.status),
        refusal.details,
      );
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      await response.body?.cancel();
      throw new WorkerGatewayRequestError(
        response.status,
        null,
        `GET ${path} announces ${declared} bytes, over the ${options.maxBytes} byte limit`,
        false,
      );
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      const reader = response.body?.getReader();
      for (;;) {
        const part = await reader?.read();
        if (part === undefined || part.done) break;
        total += part.value.byteLength;
        if (total > options.maxBytes) {
          await reader?.cancel();
          throw new WorkerGatewayRequestError(
            response.status,
            null,
            `GET ${path} sent more than the ${options.maxBytes} byte limit`,
            false,
          );
        }
        chunks.push(part.value);
      }
    } catch (error) {
      if (error instanceof WorkerGatewayRequestError) throw error;
      throw new WorkerGatewayRequestError(
        response.status,
        null,
        `GET ${path} broke off: ${message(error)}`,
        true,
      );
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return out;
  }

  private async post<T>(
    path: string,
    body: unknown,
    decoder: Decoder<T>,
  ): Promise<T> {
    // The beat is what settles it, so it alone goes out meanwhile. Read
    // again after each wait, and sent in the tick it reads open: ownership
    // can go unconfirmed again between a wait ending and this resuming.
    if (path !== "/heartbeat") {
      for (let held = this.unconfirmed?.(); held; held = this.unconfirmed?.()) {
        await held;
      }
    }
    let response: Response;
    const traceparent = this.currentTraceparent?.();
    try {
      response = await this.call(`${this.baseUrl}/internal/worker${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.credential()}`,
          "Content-Type": "application/json",
          ...(traceparent === undefined ? {} : { traceparent }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      // A socket that never answered says nothing about whether the write
      // landed, so it is retryable and the caller replays the idempotent key.
      throw new WorkerGatewayRequestError(
        0,
        null,
        `POST ${path} did not reach the gateway: ${message(error)}`,
        true,
      );
    }
    let payload: unknown;
    let text = "";
    try {
      text = await response.text();
      payload = JSON.parse(text);
    } catch (error) {
      // A 2xx whose body broke off says the write may have landed, not that
      // it was refused: the caller replays the idempotent key.
      if (response.ok) {
        throw new WorkerGatewayRequestError(
          response.status,
          null,
          `POST ${path} answered a body that could not be read: ${message(error)}`,
          true,
        );
      }
    }
    if (!response.ok) {
      throw failure(path, response.status, payload, "POST", text);
    }
    try {
      return decoder.parse(payload);
    } catch (error) {
      throw new WorkerGatewayRequestError(
        response.status,
        null,
        `POST ${path} answered a body this worker cannot read: ${message(error)}`,
        false,
      );
    }
  }
}

export function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

/**
 * The API error a refusal's body holds, whatever its code; null when it holds
 * none. Without the server's own `retryable`, the status tells.
 */
export function readApiError(status: number, payload: unknown) {
  const parsed = apiErrorResponseReadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { retryable = isTransientStatus(status), ...error } = parsed.data.error;
  return { ...error, retryable };
}

function failure(
  path: string,
  status: number,
  payload: unknown,
  method = "POST",
  body = "",
): WorkerGatewayRequestError {
  const error = readApiError(status, payload);
  if (error === null) {
    // Not the gateway's answer. A proxy of an earlier version says why in
    // plain text, and this message is the only place that reason shows.
    const said = (body.split("\n", 1)[0] ?? "")
      .replace(/\p{Cc}+/gu, " ")
      .trim()
      .slice(0, 200);
    // 5xx without a body is still the gateway being unavailable rather than
    // this request being wrong, so it stays retryable.
    return new WorkerGatewayRequestError(
      status,
      null,
      `${method} ${path} failed with HTTP ${status}${said === "" ? "" : `: ${said}`}`,
      isTransientStatus(status),
    );
  }
  const { code, message: detail, retryable, details } = error;
  return new WorkerGatewayRequestError(
    status,
    code,
    `${method} ${path} failed with ${code}: ${detail}`,
    retryable,
    details ?? undefined,
  );
}

/**
 * Whether a 400 is a control-host older than `platform_tool_trust` refusing
 * that one key of the strict `capabilities` object. Read from the structured
 * `details.issues` (an issue at path `capabilities` that names the key); a
 * body without them, or any other refusal, is not this.
 */
function refusesCapability(error: unknown, key: string): boolean {
  if (
    !(error instanceof WorkerGatewayRequestError) ||
    error.status !== 400 ||
    error.code !== "BAD_REQUEST"
  ) {
    return false;
  }
  const parsed = requestBodyInvalidDetailsSchema.safeParse(error.details);
  return (
    parsed.success &&
    parsed.data.issues.some(
      (issue) =>
        issue.path === "capabilities" && issue.message.includes(`"${key}"`),
    )
  );
}
