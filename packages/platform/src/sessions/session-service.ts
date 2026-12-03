import { createHash } from "node:crypto";
import type {
  AdmissionState,
  AgentGitHubSettingsRow,
  AgentRelease,
  ApiErrorCode,
  AuditReadResponse,
  CloseSessionRequest,
  ControlAcceptedResponse,
  ConversationId,
  ConversationTurnId,
  CountSessionsQuery,
  CountSessionsResponse,
  CreateSessionRequest,
  CreateSessionResponse,
  ListSessionsQuery,
  ListSessionsResponse,
  ListTurnsQuery,
  ListTurnsResponse,
  PauseSessionRequest,
  PostSessionMessageRequest,
  PostSessionMessageResponse,
  ReceiptRead,
  RecoveryDecisionRequest,
  RecoveryDecisionResponse,
  RepositoryCeiling,
  ResumeSessionRequest,
  ResumeSessionResponse,
  SessionCredentialUnboundDetails,
  SessionDetail,
  SessionExtension,
  SessionRuntimeView,
  SpecSource,
  TerminateSessionRequest,
  TerminateSessionResponse,
  TurnDetail,
  UpdateSessionRequest,
} from "@werft-ai/contracts";
import {
  CREDENTIAL_UNBOUND_GUIDANCE,
  newSessionGitHubPolicy,
  normalizeSessionTitle,
  permissionModeOf,
  releaseModel,
  startRepositoryOf,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  agentPrivateError,
  type Caller,
  callerLimitedMessage,
  isAgentPrivate,
  refusedUnlessUndecided,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type {
  CallerLimitDimension,
  CallerLimitGate,
} from "../access-control/ports/agent-caller-limits-store.ts";
import type { CredentialBindingStore } from "../access-control/ports/credential-binding-store.ts";
import {
  claimCatalogOf,
  connectionModels,
  connectionOf,
  modelSuccessor,
  placementRefusal,
  repositoryInCeiling,
  runtimeVersionAccepted,
  type SessionCatalogView,
} from "../catalog/index.ts";
import {
  type ExtensionRefusal,
  resolveSessionExtensions,
  type SessionExtensionsDeps,
} from "../extensions/index.ts";
import {
  budgetExceeded,
  InstallationConfigUnavailableError,
  limitsReached,
  readSetting,
  type SessionBudget,
  type SessionLimits,
  type SessionSpend,
  type Setting,
  sessionBudgetOf,
} from "../limits/index.ts";
import { additionalRepositoryAllowed } from "./additional-repositories.ts";
import type { OriginRefusal, OriginWording } from "./ports/origin-wording.ts";
import type {
  RecoveryDecisionResult,
  SessionControl,
} from "./ports/session-control.ts";
import type {
  SessionPlaceObserver,
  SessionPlaceOf,
} from "./ports/session-place-observer.ts";
import type { SessionViewer } from "./ports/session-share-store.ts";
import type {
  AcceptSessionTask,
  AppendMessageResult,
  EventPage,
  InputAcceptance,
  InputLimitRefusal,
  InputLimits,
  ReadEventsQuery,
  SessionDetailRecord,
  SessionInputOrigin,
  SessionReader,
} from "./ports/session-unit-of-work.ts";
import {
  agentRefsOf,
  agentRefsRowOf,
  maskAgentRefs,
  targetsHidden,
} from "./receipt-agent-refs.ts";
import { attachedRepositoriesOf } from "./session-repository.ts";
import { deriveSessionTitle } from "./session-title.ts";

export const viewerOf = (actor: Caller): SessionViewer => ({
  userId: actor.actor?.userId ?? null,
  apiKeyId: actor.actor?.apiKeyId ?? null,
  keyAgentId: actor.actor?.agentId ?? null,
});

/**
 * viewerOf with the private channels the policy finds the caller a member
 * of now, for a read across sessions. A read that skips this hides every
 * private_channel session. `pending`: some channel's members are still
 * being read, so the read may show more soon (`private_channels_pending`).
 */
export async function viewerFor(
  authorization: Pick<AuthorizationPolicy, "privateChannelsOf">,
  actor: Caller,
): Promise<{ viewer: SessionViewer; pending: boolean }> {
  const found = await authorization.privateChannelsOf?.(
    actor.subject,
    actor.ownerId,
  );
  return {
    viewer: {
      ...viewerOf(actor),
      privateChannels: found?.conversationIds ?? [],
    },
    pending: found?.pending ?? false,
  };
}

/** The response field a read across sessions adds while `pending`. */
export const pendingField = (pending: boolean) =>
  pending ? { private_channels_pending: true as const } : {};

function extensionRefusalError(refusal: ExtensionRefusal): SessionServiceError {
  return new SessionServiceError(
    "UNSUPPORTED_CAPABILITY",
    refusal.message,
    undefined,
    { reason_code: refusal.code, bundle: refusal.name },
  );
}

export function selfApproval(error: unknown): boolean {
  return (
    error instanceof SessionServiceError &&
    (error.details as { reason_code?: unknown } | null)?.reason_code ===
      "self_approval"
  );
}

export function idempotencyConflict(): never {
  throw new SessionServiceError(
    "IDEMPOTENCY_CONFLICT",
    "Idempotency-Key was already used with a different payload",
  );
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonicalize((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

// Pausing/paused, resuming and closed each have their own code; stopped
// requires an explicit resume; recovery_required blocks all input.
const ADMISSION_REJECTIONS: Record<
  Exclude<AdmissionState, "active">,
  { code: ApiErrorCode; message: string }
> = {
  pausing: { code: "SESSION_PAUSED", message: "Session is pausing" },
  paused: { code: "SESSION_PAUSED", message: "Session is paused" },
  resuming: { code: "SESSION_RESUMING", message: "Session is resuming" },
  stopping: {
    code: "SESSION_STOPPED",
    message: "Session is stopping; resume it before sending messages",
  },
  stopped: {
    code: "SESSION_STOPPED",
    message: "Session is stopped; resume it before sending messages",
  },
  recovery_required: {
    code: "RECOVERY_REQUIRED",
    message: "Session requires an operator recovery decision",
  },
  closing: { code: "SESSION_CLOSING", message: "Session is closing" },
  closed: { code: "SESSION_CLOSED", message: "Session is closed" },
};

// Resume from a state with nothing to resume: an active session is running
// already, a resuming one is on its way.
const RESUME_REJECTIONS: Record<
  Exclude<
    AdmissionState,
    "stopped" | "stopping" | "recovery_required" | "paused" | "pausing"
  >,
  [ApiErrorCode, string]
> = {
  active: ["REQUEST_STALE", "Session is already active"],
  resuming: ["SESSION_RESUMING", "Session is already resuming"],
  closing: ["SESSION_CLOSING", "Session is closing"],
  closed: ["SESSION_CLOSED", "Session is closed"],
};

const PAUSE_REJECTIONS: Record<
  Exclude<AdmissionState, "active">,
  [ApiErrorCode, string]
> = {
  pausing: ["SESSION_PAUSED", "Session is already pausing"],
  paused: ["SESSION_PAUSED", "Session is already paused"],
  resuming: ["SESSION_RESUMING", "Session is resuming"],
  stopping: ["SESSION_STOPPED", "Session is stopping"],
  stopped: ["SESSION_STOPPED", "Session is stopped"],
  recovery_required: [
    "RECOVERY_REQUIRED",
    "Session requires an operator recovery decision",
  ],
  closing: ["SESSION_CLOSING", "Session is closing"],
  closed: ["SESSION_CLOSED", "Session is closed"],
};

// The states a close does not take, each with the step that comes first.
const CLOSE_REJECTIONS: Record<
  Exclude<
    AdmissionState,
    "active" | "paused" | "stopped" | "recovery_required"
  >,
  [ApiErrorCode, string]
> = {
  pausing: ["SESSION_PAUSED", "Session is pausing; close it once it is paused"],
  resuming: ["SESSION_RESUMING", "Session is resuming"],
  stopping: [
    "SESSION_STOPPED",
    "Session is stopping; close it once the terminate receipt has settled",
  ],
  closing: ["SESSION_CLOSING", "Session is already closing"],
  closed: ["SESSION_CLOSED", "Session is closed"],
};

const NOT_RUNNABLE_MESSAGES = {
  agent_inactive: "This agent is paused or archived and starts no new session",
  release_unapproved:
    "This release was never approved; activate it before starting a session on it",
} as const;

// Not a prediction of when the queue drains — turns wait on approvals and run
// for minutes — only a floor that keeps clients from retrying in a tight loop.
export const QUEUE_FULL_RETRY_AFTER_SECONDS = 5;

function limitError(refusal: InputLimitRefusal): SessionServiceError {
  return refusal.outcome === "queue_full"
    ? new SessionServiceError(
        "RATE_LIMITED",
        "The session already holds its limit of queued messages",
        { afterSeconds: QUEUE_FULL_RETRY_AFTER_SECONDS },
      )
    : new SessionServiceError(
        "STORAGE_LIMIT_EXCEEDED",
        "The installation has no storage left for this message",
      );
}

export function payloadHash(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(payload)), "utf8")
    .digest("hex");
}

/**
 * The agent whose settings a receipt records: a change to the agent itself
 * or to one of its Slack bindings, read as agent.settings_read
 * (agent-rbac (b)). Null for any other receipt. A start refused for unbound
 * credentials also targets the agent, but records only what its caller
 * asked for, so it stays readable as before.
 */
export function settingsAgentOf(receipt: ReceiptRead): string | null {
  const target = receipt.target_ref;
  if (!("resource" in target) || receipt.operation === "create_session") {
    return null;
  }
  if (target.resource.kind === "agent") return target.resource.id;
  if (target.resource.kind !== "surface_binding") return null;
  const agentId = (receipt.result as { agent_id?: unknown } | null)?.agent_id;
  // Every binding receipt names its agent; one that does not is shown to
  // nobody rather than to everybody.
  if (typeof agentId !== "string") {
    throw new SessionServiceError("NOT_FOUND", "Resource not found");
  }
  return agentId;
}

export function callerLimitedError(
  dimension: CallerLimitDimension,
): SessionServiceError {
  return new SessionServiceError(
    "FORBIDDEN",
    callerLimitedMessage(dimension),
    undefined,
    { reason_code: "caller_limited", dimension },
  );
}

// Said when the deployment gives no surface's words.
const PLAIN_ORIGIN_WORDS: Record<OriginRefusal, string> = {
  source_deleted: "This session holds a deleted message",
  session_source_deleted:
    "A message this session drew on was deleted; it takes no messages and cannot be resumed, only closed",
  emergency_stopped:
    "An admin emergency-stopped this agent where the session works; it takes no input and cannot be resumed until that is turned on again",
};

export function createSessionService(deps: {
  // The words of the surface whose part in the acceptance refuses an input.
  originWording?: OriginWording;
  authorization: AuthorizationPolicy;
  inputs: InputAcceptance;
  controls: SessionControl;
  reader: SessionReader;
  catalog: SessionCatalogView;
  // Resolves a release a session pins; absent, no session may name one.
  releases?: {
    resolveRelease(
      workspaceId: string,
      releaseId: string,
    ): Promise<
      Pick<
        AgentRelease,
        | "id"
        | "agent_id"
        | "connection_id"
        | "repository_id"
        | "runtime_config_snapshot"
        | "effective_tools"
        | "policy_pins"
        | "approved_at"
      >
    >;
    // Why a new session cannot run the release (paused or archived agent,
    // release never approved), or null.
    notRunnableReason(
      workspaceId: string,
      release: Pick<AgentRelease, "agent_id" | "approved_at">,
    ): Promise<"agent_inactive" | "release_unapproved" | null>;
    // The variable names the release's card declares. Absent, no session
    // takes variables.
    envNames?(workspaceId: string, releaseId: string): Promise<string[]>;
    agentGitHubSettings(
      agentId: string,
    ): Promise<AgentGitHubSettingsRow | null>;
    // Null allows none.
    repositoryCeiling(workspaceId: string): Promise<RepositoryCeiling | null>;
  };
  extensions?: SessionExtensionsDeps;
  // Who a requester refused for an unbound credential is told to ask.
  credentials?: Pick<CredentialBindingStore, "contacts">;
  callerLimits?: CallerLimitGate;
  // Whether a worker image the scheduler would launch the session's spec on
  // is listed (`launchableImagesFor`); absent, every spec has one.
  launchable?: (spec: SpecSource) => boolean;
  // Read once per admission or detail, which then holds that one read.
  // Throws InstallationConfigUnavailableError while a limit cannot be read.
  limits: Setting<SessionLimits>;
  // Asks Slack again about the channels a session's answers land in, before
  // a turn is queued on it. Required, so a host that leaves it out does not
  // build: the MCP egress alone would ask only once a word grew old.
  place: SessionPlaceObserver;
  now?: () => Date;
}) {
  const { authorization, inputs, controls, reader, catalog } = deps;
  // Read before the transaction; a limit that cannot be read refuses only a
  // new input, so a replay of one already taken still answers.
  async function inputLimits(): Promise<() => InputLimits> {
    try {
      const limits = await readSetting(deps.limits);
      const read: InputLimits = {
        queuedInputLimitPerSession: limits.queuedInputLimitPerSession,
        storageLimitBytes: limits.storageLimitBytes,
      };
      return () => read;
    } catch (error) {
      if (!(error instanceof InstallationConfigUnavailableError)) throw error;
      return () => {
        throw error;
      };
    }
  }
  // Names only the limits reached: an unmetered session spends no dollars,
  // so its message never shows a dollar limit it cannot reach.
  function reachedLimits(spend: SessionSpend, budget: SessionBudget): string {
    const at = limitsReached(spend, budget);
    const reached: string[] = [];
    if (at.cost) reached.push(`${budget.costUsd} USD cost limit`);
    if (at.tokens) reached.push(`${budget.tokens} token limit`);
    return reached.join(" and its ");
  }
  const now = deps.now ?? (() => new Date());
  // Before a turn is queued, whatever surface it came from: a channel the
  // session answers in may have been shared since with no event to say so.
  // Slack not answering unconfirms the channel, which refuses the turn's MCP
  // calls; it refuses no input.
  async function observePlace(
    of: SessionPlaceOf,
    asked: readonly string[] = [],
  ): Promise<void> {
    await deps.place
      .observe(of, { asked, staleOnly: false })
      .catch(() => undefined);
  }

  /**
   * Why no worker of this host would take the session, in words the reader
   * can act on; null when one would. A session that follows its agent's
   * model moves still runs once its model leaves for the next of its series.
   */
  function catalogMismatch(record: SessionDetailRecord): string | null {
    const spec = record.spec;
    if (spec === null) {
      return "This session has no spec to run; start a new session on the agent's current release";
    }
    const { runnable, modelMoves } = claimCatalogOf(catalog);
    const refusal = placementRefusal(
      {
        connectionId: spec.connection.id,
        model: spec.model,
        runtime: spec.runtime,
        repository:
          record.repository_mode === "none"
            ? null
            : {
                id: record.repository_id,
                url: record.repo_url,
                branch: record.branch,
              },
      },
      runnable,
      record.auto_model_migration ? modelMoves : [],
    );
    switch (refusal) {
      case null:
        return null;
      case "connection_missing":
        return `Connection ${spec.connection.id}, which served model ${spec.model}, is disabled or no longer in this host's settings; messages will not run until an operator restores it, or you start a new session on another release`;
      case "model_removed":
        return `Model ${spec.model} was taken off the model list of connection ${spec.connection.id}; messages will not run until an operator adds it back, or you start a new session on another model`;
      case "runtime_unshipped":
        return `The session runs ${spec.runtime.kind} ${spec.runtime.version}, which the worker images no longer ship; start a new session on the agent's current release`;
      case "repository_moved":
        return "The session's repository is no longer in this host's catalog as the session was created on it; messages will not run until an operator restores it";
    }
  }

  // A launch is what it waits for: a worker that is already up keeps
  // serving it until it is drained.
  function waitsWithoutImage(record: SessionDetailRecord): boolean {
    return (
      deps.launchable !== undefined &&
      record.spec !== null &&
      (record.admission_state === "active" ||
        record.admission_state === "resuming") &&
      !record.holds_execution &&
      !deps.launchable(record.spec)
    );
  }

  function runtimeFor(spec: SpecSource | null): SessionRuntimeView | null {
    if (spec === null) return null;
    return {
      kind: spec.runtime.kind,
      version: spec.runtime.version,
      connection_id: spec.connection.id,
      model: spec.model,
      permission_mode: permissionModeOf(spec),
    };
  }

  function originWords(refusal: OriginRefusal): string {
    return (deps.originWording ?? ((r) => PLAIN_ORIGIN_WORDS[r]))(refusal);
  }

  function revisionConflict(currentRevision: number): never {
    throw new SessionServiceError(
      "REVISION_CONFLICT",
      `expected_revision does not match the current revision ${currentRevision}`,
    );
  }

  function sessionSourceDeleted(): never {
    throw new SessionServiceError(
      "SOURCE_DELETED",
      originWords("session_source_deleted"),
    );
  }

  // 403 as for a revocation: only turning the channel on again changes it.
  function sessionEmergencyStopped(): never {
    throw new SessionServiceError(
      "FORBIDDEN",
      originWords("emergency_stopped"),
    );
  }

  // 403 rather than a state conflict: no retry or later request by the
  // owner changes the answer, only the operator's restore does.
  function executionRevoked(): never {
    throw new SessionServiceError(
      "FORBIDDEN",
      "An operator revoked this session's execution authority; it cannot run again until the operator restores it",
    );
  }

  // Who can fix what a session lacks: the agent's administrators.
  async function adminContactsOf(workspaceId: string, agentId: string) {
    const admins = (
      (await deps.credentials?.contacts(workspaceId, agentId)) ?? []
    ).map((contact) => ({
      user_id: contact.userId,
      display_name: contact.displayName,
      email: contact.email,
    }));
    return {
      admins,
      admin_link:
        admins.length === 0
          ? null
          : `mailto:${admins.map((admin) => encodeURIComponent(admin.email)).join(",")}`,
    };
  }

  // The name that is missing is not in the answer: the requester is not the
  // administrator who can supply it.
  async function variableUnresolved(
    workspaceId: string,
    agentId: string,
    receiptId: string,
  ): Promise<SessionServiceError> {
    return new SessionServiceError(
      "VARIABLE_UNRESOLVED",
      "A variable this agent's card declares has no value for it; ask the agent's administrator",
      undefined,
      {
        reason_code: "variable_unresolved",
        agent_id: agentId,
        receipt_id: receiptId,
        ...(await adminContactsOf(workspaceId, agentId)),
      },
    );
  }

  async function credentialUnbound(
    workspaceId: string,
    agentId: string,
    receiptId: string,
  ): Promise<SessionServiceError> {
    const details: SessionCredentialUnboundDetails = {
      reason_code: "credential_unbound",
      guidance: CREDENTIAL_UNBOUND_GUIDANCE,
      agent_id: agentId,
      receipt_id: receiptId,
      ...(await adminContactsOf(workspaceId, agentId)),
    };
    return new SessionServiceError(
      "CREDENTIAL_UNBOUND",
      "A credential this agent's release uses is no longer bound to the agent",
      undefined,
      details,
    );
  }

  // The release a start pins, in this order: the release, its
  // agent, whether the requester may see a private agent, and only then
  // what would tell them it exists (a release that fails its integrity
  // check, a paused agent). A requester outside the agent, or outside a
  // private agent's usage, gets `hidden`, which the start answers as it
  // answers a release that is not there.
  async function pinnedRelease(
    actor: Caller,
    body: CreateSessionRequest,
  ): Promise<
    | {
        hidden: false;
        release: Awaited<ReturnType<typeof resolveRelease>>;
      }
    | { hidden: true; agentId: string; releaseId: string }
  > {
    if (!deps.releases) {
      throw new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        "This deployment does not pin sessions to agent releases",
      );
    }
    // A key from before workspaces has no agents to name.
    if ((actor.subject.principal?.workspace_id ?? null) === null) {
      throw new SessionServiceError("NOT_FOUND", "Resource not found");
    }
    const seen = await authorization.usageOfRelease?.(
      actor.subject,
      actor.ownerId,
      body.agent_release_id,
    );
    if (seen && (!seen.usage.allowed || !seen.inside)) {
      return {
        hidden: true,
        agentId: seen.agentId,
        releaseId: body.agent_release_id,
      };
    }
    return { hidden: false, release: await resolveRelease(actor, body) };
  }

  async function resolveRelease(actor: Caller, body: CreateSessionRequest) {
    if (!deps.releases) {
      throw new SessionServiceError(
        "UNSUPPORTED_CAPABILITY",
        "This deployment does not pin sessions to agent releases",
      );
    }
    // A key from before workspaces has no agents to name.
    if ((actor.subject.principal?.workspace_id ?? null) === null) {
      throw new SessionServiceError("NOT_FOUND", "Resource not found");
    }
    return deps.releases.resolveRelease(actor.ownerId, body.agent_release_id);
  }

  function signedInPerson(actor: Caller): boolean {
    return (
      actor.subject.principal?.kind === "user" &&
      actor.subject.surface.kind === "web"
    );
  }

  function sourceDeleted() {
    return new SessionServiceError(
      "SOURCE_DELETED",
      originWords("source_deleted"),
    );
  }

  function previewRefused() {
    return new SessionServiceError(
      "FORBIDDEN",
      "Only a person who manages this agent, signed in to the console, feeds its preview session",
      undefined,
      { reason_code: "role" },
    );
  }

  function notRunnable(
    reason: "agent_inactive" | "release_unapproved",
    release: { id: string; agent_id: string },
  ) {
    return new SessionServiceError(
      "AGENT_NOT_RUNNABLE",
      NOT_RUNNABLE_MESSAGES[reason],
      undefined,
      {
        reason_code: reason,
        agent_id: release.agent_id,
        release_id: release.id,
      },
    );
  }

  async function detailOf(
    actor: Caller,
    sessionId: string,
  ): Promise<SessionDetail> {
    const record = await reader.getSession(
      actor.ownerId,
      sessionId,
      viewerOf(actor),
    );
    if (!record) {
      throw new SessionServiceError("NOT_FOUND", "Resource not found");
    }
    const {
      spec,
      cost_usd,
      provider_tokens,
      repo_url,
      branch,
      repository_mode,
      github_policy_source,
      holds_execution,
      budget_account_refused,
      session_limit_refused,
      ...detail
    } = record;
    const spend = { costUsd: cost_usd, providerTokens: provider_tokens };
    // A detail only reports; a limit that cannot be read leaves its line
    // out, while dispatch refuses on its own read.
    const budget = await readSetting(deps.limits).then(
      sessionBudgetOf,
      (error) => {
        if (error instanceof InstallationConfigUnavailableError) return null;
        throw error;
      },
    );
    const attached = attachedRepositoriesOf(
      detail.attached_repository_ids,
      catalog.repositories,
    );
    const mismatch = detail.attention == null ? catalogMismatch(record) : null;
    return {
      ...detail,
      ...(attached === undefined ? {} : { attached_repositories: attached }),
      attention:
        detail.attention ??
        (mismatch === null
          ? null
          : { code: "CATALOG_MISMATCH", reason: mismatch }) ??
        // A session waiting for a launch that no listed image may take. One
        // whose checkpoint only a retracted image restores is stopped by the
        // scheduler instead, and shows RESTORE_FAILED above.
        (waitsWithoutImage(record)
          ? { code: "NO_WORKER_IMAGE", reason: "runtime_retired" }
          : null) ??
        // Dispatch stops at the same predicate (nextInputAtomic), so what
        // this says and what the gateway does come from one comparison.
        (budget !== null && budgetExceeded(spend, budget)
          ? {
              code: "BUDGET_EXCEEDED",
              reason: `The session has reached its ${reachedLimits(spend, budget)}; queued messages will not run and a pending resume will not launch`,
            }
          : null) ??
        (budget_account_refused === null
          ? null
          : {
              code: "BUDGET_EXCEEDED",
              reason:
                budget_account_refused === "user"
                  ? "The requester's monthly budget account refused a model call"
                  : "The agent team's monthly budget account refused a model call",
              budget_owner: budget_account_refused,
            }) ??
        // A call its own limit refused at its open, with what is stored
        // still under it: the reserve tipped it over.
        (session_limit_refused === null
          ? null
          : {
              code: "BUDGET_EXCEEDED",
              reason:
                session_limit_refused === "unknown_price_tokens"
                  ? "The call's model has no known price, or an earlier call of the session had a cost that could not be counted, so a model call was refused"
                  : "With a model call's expected usage the session would pass its cost or token limit, so the call was refused",
              session_limit: session_limit_refused,
            }),
      runtime: runtimeFor(spec),
    };
  }

  // A start by someone outside the agent: nothing else is judged,
  // so nothing else can differ from a release that is not there. The policy
  // still decides, to keep its reason in the log (a scope or ceiling refusal
  // keeps its own), and its answer changes nothing. Only a replay of an
  // earlier acceptance of the same key is answered otherwise.
  async function hiddenStart(
    actor: Caller,
    input: { idempotencyKey: string; body: CreateSessionRequest },
    target: { agentId: string; releaseId: string },
  ): Promise<CreateSessionResponse> {
    await requirePermitted(authorization, actor, "session.submit", {
      kind: "session",
      id: null,
      agent_id: target.agentId,
      release_id: target.releaseId,
    }).catch(refusedUnlessUndecided);
    const result = await inputs.acceptInputAtomic({
      principal: actor,
      idempotencyKey: input.idempotencyKey,
      payloadHash: payloadHash(input.body),
      // The write refuses before it reads it.
      repository: null,
      agentReleaseId: target.releaseId,
      agentPrivate: true,
      message: input.body.message,
      limits: await inputLimits(),
    });
    if (result.outcome === "replayed") return result.response;
    // Whatever else the write found (a key reused for another body, a key
    // that does not reach this agent, a requester gone) is something a missing
    // release never reaches, so it says what a missing release says.
    throw new SessionServiceError("NOT_FOUND", "Resource not found");
  }

  // What an input's write came to, as the service answers it; null for a
  // push follow-up the session already has.
  async function appended(
    ownerId: string,
    result: AppendMessageResult,
    agentPrivate: SessionServiceError | null,
  ): Promise<PostSessionMessageResponse | null> {
    switch (result.outcome) {
      case "already_queued":
        return null;
      case "conflict":
        return idempotencyConflict();
      case "agent_private":
        throw agentPrivate ?? agentPrivateError();
      case "caller_limited":
        throw callerLimitedError(result.dimension);
      case "preview_refused":
        throw previewRefused();
      case "not_found":
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      case "superseded":
        throw new SessionServiceError(
          "CONTROL_SUPERSEDED",
          "A later turn of the session already goes on from this one",
        );
      case "rejected": {
        const rejection = ADMISSION_REJECTIONS[result.admissionState];
        throw new SessionServiceError(rejection.code, rejection.message);
      }
      case "checkpoint_unavailable":
        throw new SessionServiceError(
          "CHECKPOINT_UNAVAILABLE",
          `Session cannot be checkpointed: ${result.reason}`,
        );
      case "awaiting_takeover":
        throw new SessionServiceError(
          "TAKEOVER_REQUIRED",
          "The person who asked for this session has left; it takes no messages until an owner takes it over",
        );
      case "emergency_stopped":
        throw sessionEmergencyStopped();
      case "source_deleted":
        if (result.sessionStopped) return sessionSourceDeleted();
        throw sourceDeleted();
      case "actor_inactive":
        throw new SessionServiceError(
          "FORBIDDEN",
          "This principal is no longer a member of the workspace",
        );
      case "credential_unbound":
        throw await credentialUnbound(
          ownerId,
          result.agentId,
          result.receiptId,
        );
      case "pin_required":
        throw new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          "This session has no runtime spec pinned on its own model, so it takes no more input; create a new session",
        );
      case "queue_full":
      case "storage_exhausted":
        throw limitError(result);
      default:
        return result.response;
    }
  }

  function recoveryDecided(
    result: RecoveryDecisionResult,
  ): RecoveryDecisionResponse {
    switch (result.outcome) {
      case "conflict":
        return idempotencyConflict();
      case "not_found":
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      case "revision_conflict":
        return revisionConflict(result.currentRevision);
      case "rejected": {
        const rejection = ADMISSION_REJECTIONS[result.admissionState];
        throw new SessionServiceError(rejection.code, rejection.message);
      }
      case "execution_unconfirmed":
        throw new SessionServiceError(
          "RECOVERY_REQUIRED",
          "The previous execution has not been confirmed gone; decide once its termination is observed",
        );
      case "turn_not_unknown":
        if (result.turnStatus === null) {
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        }
        throw new SessionServiceError(
          "REQUEST_STALE",
          `target_turn_id names a turn whose outcome is ${result.turnStatus}, not unknown`,
        );
      case "unsupported":
        throw new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          "This session runs on a legacy pod binding that has no recovery path",
        );
      case "not_in_recovery":
        throw new SessionServiceError(
          "REQUEST_STALE",
          `Session is ${result.admissionState} with nothing to recover; a recovery close applies only to recovery_required, stopping, or a stopped session that cannot be resumed, and start_fresh only to recovery_required or a stopped session that cannot be resumed`,
        );
      case "checkpoint_not_covering":
        throw new SessionServiceError(
          "CHECKPOINT_UNAVAILABLE",
          "No committed checkpoint reaches the target turn, so a resume would lose the confirmed work; abandon or close instead",
        );
      case "unknown_turn_left":
        throw new SessionServiceError(
          "RECOVERY_REQUIRED",
          `Turn ${result.turnId} has an unknown outcome on a session with a committed checkpoint; abandon or confirm it before starting fresh`,
        );
      case "workspace_reclaiming":
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "The stopped session's workspace is being reclaimed; retry the same request shortly",
          { afterSeconds: 10 },
        );
      case "pin_required":
        throw new SessionServiceError(
          "UNSUPPORTED_CAPABILITY",
          "This session has no runtime spec pinned on its own model, so it cannot run again; create a new session",
        );
      case "execution_revoked":
        throw executionRevoked();
      case "source_deleted":
        throw sessionSourceDeleted();
      case "emergency_stopped":
        throw sessionEmergencyStopped();
      case "not_restore_failed":
        throw new SessionServiceError(
          "REQUEST_STALE",
          `Session is ${result.admissionState} and was not stopped by failed checkpoint restores; retry_restore applies only to a recovery_required session whose RESTORE_FAILED attention reached its limit, reports incompatible_checkpoint or runtime_retired, or reports an engine that does not support the session's settings`,
        );
      default:
        return result.response;
    }
  }

  return {
    async createSession(
      actor: Caller,
      input: {
        idempotencyKey: string;
        body: CreateSessionRequest;
        /** private_channel needs the channel's conversation as the parent. */
        shareScope?: "private" | "private_channel";
        parentConversationId?: ConversationId;
        origin?: SessionInputOrigin;
        traceContext?: string;
        task?: AcceptSessionTask;
        /** As `appendMessage`'s: channels already asked about as it came. */
        placeObserved?: readonly string[];
      },
    ): Promise<CreateSessionResponse> {
      if (
        input.shareScope === "private_channel" &&
        input.parentConversationId === undefined
      ) {
        throw new Error("a private_channel session needs its channel");
      }
      if (
        input.task !== undefined &&
        (input.parentConversationId === undefined || input.origin === undefined)
      ) {
        throw new Error("a task session needs its conversation and its input");
      }
      const preview = input.body.preview === true;
      if (preview && !signedInPerson(actor)) {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "Only a person signed in to the console starts a preview session",
          undefined,
          { reason_code: "preview_web_only" },
        );
      }
      const pinned = await pinnedRelease(actor, input.body);
      if (pinned.hidden) return hiddenStart(actor, input, pinned);
      const { release } = pinned;
      // After the hidden answer: someone outside the agent learns nothing
      // more of it from a preview than from any start.
      if (preview) {
        await requirePermitted(authorization, actor, "agent.manage", {
          kind: "agent",
          id: release.agent_id,
        });
      }
      // Judged here but refused by the acceptance, after it finds no earlier
      // acceptance of this key: a retry of a session made before the agent
      // was paused still gets its original answer. A preview runs a release
      // its admin has not activated yet.
      const judged = deps.releases
        ? await deps.releases.notRunnableReason(actor.ownerId, release)
        : null;
      const notRunnableReason =
        preview && judged === "release_unapproved" ? null : judged;
      // An unbound name refuses a new session but not the replay of one
      // accepted before the unbind, which only the acceptance can tell.
      const credentialsUnbound = await requirePermitted(
        authorization,
        actor,
        "session.submit",
        {
          kind: "session",
          id: null,
          agent_id: release.agent_id,
          release_id: release.id,
        },
      ).then(
        () => false,
        (error: unknown) => {
          if (
            error instanceof SessionServiceError &&
            error.code === "CREDENTIAL_UNBOUND"
          ) {
            return true;
          }
          // The agent turned private since the release was read above.
          if (isAgentPrivate(error)) return "private" as const;
          throw error;
        },
      );
      if (credentialsUnbound === "private") {
        return hiddenStart(actor, input, {
          agentId: release.agent_id,
          releaseId: release.id,
        });
      }
      const policy = newSessionGitHubPolicy(
        (await deps.releases?.agentGitHubSettings(release.agent_id)) ?? null,
        release.policy_pins.github,
      );
      const repositoryId = startRepositoryOf(
        input.body.repository_id,
        policy,
        release.repository_id,
      );
      // The gate would refuse its every token; refused here instead of at
      // the first clone.
      const notAllowed = (message: string) =>
        new SessionServiceError("GITHUB_REFUSED", message, undefined, {
          reason_code: "repository_not_allowed",
          receipt_id: null,
        });
      if (
        (policy.source === "agent" && policy.settings === "invalid") ||
        (repositoryId !== null &&
          policy.settings !== null &&
          (policy.settings === "invalid" ||
            !policy.settings.repositories.includes(repositoryId)))
      ) {
        throw notAllowed(
          "The agent's GitHub settings do not include this repository",
        );
      }
      const repositoryCeiling =
        (await deps.releases?.repositoryCeiling(actor.ownerId)) ?? null;
      if (
        repositoryId !== null &&
        !repositoryInCeiling(catalog, repositoryCeiling, repositoryId)
      ) {
        throw notAllowed("The workspace does not allow this repository");
      }
      const sent = input.body.attached_repository_ids;
      // Omitted, a session starts with none attached and attaches what it
      // needs.
      const attached = sent ?? [];
      if (sent !== undefined) {
        // The switch is read at every use, not here, as for the session's
        // own repository above.
        const refused = sent.find(
          (id) =>
            additionalRepositoryAllowed(
              catalog,
              {
                repositoryId,
                attached: null,
                policySource: policy.source,
                github: policy.settings,
                repositoryCeiling,
                githubEnabled: true,
              },
              id,
            ) === null,
        );
        if (refused !== undefined) {
          throw notAllowed(
            `Repository ${refused} is the session's own, or not one the agent's GitHub settings and the workspace allow`,
          );
        }
      }
      // A model the connection does not offer, or a repository the catalog
      // no longer holds, is refused; a replay of an earlier acceptance still
      // succeeds.
      const connection = connectionOf(catalog, release.connection_id);
      const repository =
        repositoryId === null
          ? null
          : Object.hasOwn(catalog.repositories, repositoryId)
            ? catalog.repositories[repositoryId]
            : undefined;
      const wantedModel = input.body.model ?? releaseModel(release);
      const offered =
        connection !== undefined &&
        wantedModel !== undefined &&
        connectionModels(connection).includes(wantedModel);
      const successor =
        connection !== undefined &&
        input.body.model === undefined &&
        wantedModel !== undefined &&
        !offered
          ? modelSuccessor(connection, wantedModel)
          : null;
      const model = offered ? wantedModel : (successor ?? undefined);
      const runtime = release.runtime_config_snapshot.runtime as
        | { kind: SpecSource["runtime"]["kind"]; version: string }
        | undefined;
      const staleRuntime =
        runtime === undefined || !runtimeVersionAccepted(catalog, runtime);
      const runnable =
        connection !== undefined &&
        model !== undefined &&
        repository !== undefined &&
        !staleRuntime;
      // What the card declares; the accept resolves them in its transaction.
      const envNames =
        (await deps.releases?.envNames?.(actor.ownerId, release.id)) ?? [];
      // `input.body.extensions` is accepted and ignored: a skill is on or off
      // for the agent, the same for every session.
      let extensions: SessionExtension[] | undefined;
      let extensionPlugins: { name: string; plugin_name: string }[] = [];
      let extensionRefusal: SessionServiceError | null = null;
      if (deps.extensions && runtime !== undefined) {
        const resolved = await resolveSessionExtensions(deps.extensions, {
          workspaceId: actor.ownerId,
          agentId: release.agent_id,
          runtimeKind: runtime.kind,
          tools: release.effective_tools.tools,
        });
        if (resolved.ok) {
          extensions = resolved.extensions.map((e) => ({
            bundle_id: e.bundleId,
            name: e.name,
            digest: e.digest,
            scope: e.scope,
          }));
          extensionPlugins = resolved.extensions.flatMap((e) =>
            e.pluginName === undefined
              ? []
              : [{ name: e.name, plugin_name: e.pluginName }],
          );
        } else {
          extensionRefusal = extensionRefusalError(resolved.refusal);
        }
      }
      const callerLimited =
        release && deps.callerLimits
          ? await deps.callerLimits.startRefusal({
              workspaceId: actor.ownerId,
              agentId: release.agent_id,
              releaseId: release.id,
              userId: actor.actor?.userId ?? null,
              channelId: actor.subject.surface.channel_id ?? null,
              subject: actor.subject,
              requestId: actor.requestId,
              githubPolicySource: policy.source,
              repositoryIds: [
                ...(repositoryId === null ? [] : [repositoryId]),
                ...(attached ?? []),
              ],
            })
          : null;
      // A session made under a conversation answers in its channel, which
      // may have been shared since with no event to say so.
      if (input.parentConversationId !== undefined) {
        await observePlace(
          {
            agentId: release.agent_id,
            parentConversationId: input.parentConversationId,
          },
          input.placeObserved,
        );
      }
      const result = await inputs.acceptInputAtomic({
        principal: actor,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        callerSubject: actor.subject,
        ...(callerLimited === null ? {} : { callerLimited }),
        ...(extensions === undefined ? {} : { extensions }),
        ...(extensionPlugins.length === 0 ? {} : { extensionPlugins }),
        ...(extensionRefusal === null
          ? {}
          : { extensionsRefused: true as const }),
        channel: actor.subject.surface.kind,
        title:
          input.body.title === undefined
            ? deriveSessionTitle(input.body.message)
            : normalizeSessionTitle(input.body.title),
        titleSource: input.body.title === undefined ? "derived" : "user",
        repository: !runnable
          ? null
          : repository === null || repositoryId === null
            ? "none"
            : {
                id: repositoryId,
                url: repository.url,
                branch: repository.branch,
              },
        attachedRepositoryIds: attached,
        ...(runnable
          ? {
              // A session asked for no model runs the release's own; one
              // whose model left the list starts on the next of its series.
              model:
                successor === null || wantedModel === undefined
                  ? model
                  : wantedModel,
              unmetered: connection.provider.billing === "none",
            }
          : {}),
        agentReleaseId: release.id,
        githubPolicySource: policy.source,
        ...(policy.source === "agent"
          ? { captureGitHubPolicyStart: true as const }
          : {}),
        ...(credentialsUnbound === true
          ? { credentialsUnbound: true as const }
          : {}),
        ...(notRunnableReason === null ? {} : { notRunnableReason }),
        ...(envNames.length === 0 ? {} : { envNames }),
        ...(preview
          ? { preview: true as const, shareScope: "private" as const }
          : input.shareScope === undefined
            ? {}
            : { shareScope: input.shareScope }),
        ...(input.parentConversationId === undefined
          ? {}
          : { parentConversationId: input.parentConversationId }),
        ...(input.origin === undefined ? {} : { origin: input.origin }),
        ...(input.traceContext === undefined
          ? {}
          : { traceContext: input.traceContext }),
        ...(input.body.permission_wait === undefined
          ? {}
          : { permissionWait: input.body.permission_wait }),
        ...(input.task === undefined ? {} : { task: input.task }),
        message: input.body.message,
        limits: await inputLimits(),
      });
      switch (result.outcome) {
        case "conflict":
          return idempotencyConflict();
        case "task_limit":
          throw new SessionServiceError(
            "FORBIDDEN",
            `The ${result.scope} already has its most open tasks`,
            undefined,
            { reason_code: `task_limit_${result.scope}` },
          );
        // The agent turned private, or the requester left it, since the
        // policy decided: a start answers it as a release that is not there.
        case "agent_private":
        case "agent_use_refused":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "caller_limited":
          throw callerLimitedError(result.dimension);
        case "preview_refused":
          throw previewRefused();
        case "not_runnable":
          throw notRunnable(result.reason, release);
        case "credential_unbound":
          throw await credentialUnbound(
            actor.ownerId,
            release.agent_id,
            result.receiptId,
          );
        case "variables_refused":
          throw await variableUnresolved(
            actor.ownerId,
            release.agent_id,
            result.receiptId,
          );
        case "source_deleted":
          throw sourceDeleted();
        case "emergency_stopped":
          throw sessionEmergencyStopped();
        case "queue_full":
        case "storage_exhausted":
          throw limitError(result);
        case "unsupported":
          throw (
            extensionRefusal ??
            new SessionServiceError(
              "UNSUPPORTED_CAPABILITY",
              connection === undefined
                ? `Connection ${release.connection_id} of this release is disabled or not in this host's settings`
                : staleRuntime
                  ? `The release runs ${runtime?.kind ?? "an unknown runtime"} ${runtime?.version ?? ""}, which the current worker images do not ship; release the agent again`
                  : model === undefined
                    ? `Model ${wantedModel} is not on the model list of connection ${release.connection_id}; ${input.body.model === undefined ? "release the agent again on a model the connection offers" : "name a model the connection offers"}`
                    : `Repository ${repositoryId} is not in this host's catalog`,
            )
          );
        case "actor_inactive":
          throw new SessionServiceError(
            "FORBIDDEN",
            "This principal is no longer a member of the workspace",
          );
        default:
          return result.response;
      }
    },

    async appendMessage(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: PostSessionMessageRequest;
        origin?: SessionInputOrigin;
        traceContext?: string;
        /** As `AppendMessageInput.conversationTurnId`. */
        conversationTurnId?: ConversationTurnId;
        /** Channels the input's own surface asked Slack about as it came. */
        placeObserved?: readonly string[];
      },
    ): Promise<PostSessionMessageResponse> {
      // A private agent's refusal is kept for the write: a retry of an input
      // taken before the requester lost the agent still gets its answer.
      const agentPrivate = await requirePermitted(
        authorization,
        actor,
        "session.submit",
        { kind: "session", id: sessionId },
      ).then(
        () => null,
        (error: unknown) => {
          if (isAgentPrivate(error)) return error;
          throw error;
        },
      );
      if (agentPrivate === null) {
        await observePlace({ sessionId }, input.placeObserved);
      }
      const result = await inputs.appendInputAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        message: input.body.message,
        limits: await inputLimits(),
        callerSubject: actor.subject,
        channel: actor.subject.surface.kind,
        ...(input.origin === undefined ? {} : { origin: input.origin }),
        ...(input.traceContext === undefined
          ? {}
          : { traceContext: input.traceContext }),
        ...(input.conversationTurnId === undefined
          ? {}
          : { conversationTurnId: input.conversationTurnId }),
        ...(agentPrivate ? { agentPrivate: true as const } : {}),
      });
      const response = await appended(actor.ownerId, result, agentPrivate);
      if (response === null)
        throw new Error("Only a push follow-up is queued once");
      return response;
    },

    /**
     * Goes on from a turn its worker's lost lease ended: a new queued turn
     * with that turn's input, for whoever asks, judged as a message of
     * their own would be. Asked twice for one turn, by anyone, it is queued
     * once; `NOT_FOUND` for a turn that did not end that way.
     */
    async continueTurn(
      actor: Caller,
      sessionId: string,
      input: { turnId: number },
    ): Promise<PostSessionMessageResponse> {
      const agentPrivate = await requirePermitted(
        authorization,
        actor,
        "session.submit",
        { kind: "session", id: sessionId },
      ).then(
        () => null,
        (error: unknown) => {
          if (isAgentPrivate(error)) return error;
          throw error;
        },
      );
      if (agentPrivate === null) await observePlace({ sessionId });
      const result = await inputs.appendInputAtomic({
        principal: actor,
        sessionId,
        // The store keys a continuation by its turn, apart from messages;
        // this names the same turn for the receipt's reader.
        idempotencyKey: `continue:${input.turnId}`,
        payloadHash: payloadHash({ continue_turn: input.turnId }),
        message: "",
        continueTurn: input.turnId,
        limits: await inputLimits(),
        callerSubject: actor.subject,
        channel: actor.subject.surface.kind,
        ...(agentPrivate ? { agentPrivate: true as const } : {}),
      });
      const response = await appended(actor.ownerId, result, agentPrivate);
      if (response === null)
        throw new Error("Only a push follow-up is queued once");
      return response;
    },

    /**
     * [Continue in a new context] on the Slack notice of a turn whose outcome
     * is unknown, on a session with no committed checkpoint: a start_fresh
     * decision that runs that turn's input again, for anyone who may write
     * to the session. Pressed twice, by anyone, it decides once.
     */
    async startFreshTurn(
      actor: Caller,
      sessionId: string,
      input: { turnId: number },
    ): Promise<ControlAcceptedResponse> {
      await requirePermitted(authorization, actor, "session.submit", {
        kind: "session",
        id: sessionId,
      });
      const turnId = String(input.turnId);
      await observePlace({ sessionId });
      const result = await controls.decideRecoveryAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: `start_fresh:${turnId}`,
        payloadHash: payloadHash({ start_fresh_turn: turnId }),
        decision: {
          decision: "start_fresh",
          // Not compared: byTurn pins the decision on target_turn_id.
          expected_revision: 0,
          target_turn_id: turnId,
          reason: "Continued in a new context from the Slack notice",
        },
        byTurn: true,
        now: now(),
      });
      return recoveryDecided(result);
    },

    /**
     * The turn that follows a push decision, queued as the agent's own work:
     * nothing about a person is judged or recorded, and the session's own
     * checks and limits hold as for any input. Not an API route. Null when
     * the session already has this push request's follow-up.
     */
    async queuePushFollowUp(
      ownerId: string,
      sessionId: string,
      input: {
        idempotencyKey: string;
        message: string;
        pushRequestId: string;
        decision: "approve" | "reject";
        requestId?: string;
      },
    ): Promise<PostSessionMessageResponse | null> {
      const body = { message: input.message, mode: "enqueue" as const };
      await observePlace({ sessionId });
      const result = await inputs.appendInputAtomic({
        principal: {
          ownerId,
          ...(input.requestId === undefined
            ? {}
            : { requestId: input.requestId }),
        },
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(body),
        message: input.message,
        limits: await inputLimits(),
        platform: {
          pushRequestId: input.pushRequestId,
          decision: input.decision,
        },
      });
      return appended(ownerId, result, null);
    },

    async terminateSession(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: TerminateSessionRequest;
        // An admin stopping a session outside its share; the
        // reason then also becomes the stop reason.
        justification?: string;
      },
    ): Promise<TerminateSessionResponse> {
      // A stop with a reason is a manager's, whoever else sees the session.
      if (input.justification !== undefined) {
        await requirePermitted(authorization, actor, "session.admin_list", {
          kind: "workspace",
          id: actor.ownerId,
        });
      }
      await requirePermitted(
        authorization,
        actor,
        "session.control",
        { kind: "session", id: sessionId },
        input.justification,
      );
      const result = await controls.terminateAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        // The reason becomes the stop reason, so it is part of the request.
        payloadHash: payloadHash(
          input.justification === undefined
            ? input.body
            : { ...input.body, justification: input.justification },
        ),
        expectedRevision: input.body.expected_revision,
        ...(input.body.expected_admission_state === undefined
          ? {}
          : { expectedAdmissionState: input.body.expected_admission_state }),
        reason: input.body.reason ?? input.justification ?? null,
        now: now(),
      });
      switch (result.outcome) {
        case "conflict":
          return idempotencyConflict();
        case "not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "revision_conflict":
          return revisionConflict(result.currentRevision);
        case "admission_conflict":
          throw new SessionServiceError(
            "REVISION_CONFLICT",
            `expected_admission_state does not match the current admission ${result.admissionState} (revision ${result.currentRevision})`,
          );
        case "rejected": {
          const rejection = ADMISSION_REJECTIONS[result.admissionState];
          throw new SessionServiceError(rejection.code, rejection.message);
        }
        case "unsupported":
          throw new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session runs on a legacy pod binding that cannot be force-terminated",
          );
        default:
          return { ...result.response, external_effects_reverted: false };
      }
    },

    async pauseSession(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string; body: PauseSessionRequest },
    ): Promise<ControlAcceptedResponse> {
      await requirePermitted(authorization, actor, "session.control", {
        kind: "session",
        id: sessionId,
      });
      const result = await controls.pauseAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        expectedRevision: input.body.expected_revision,
        reason: input.body.reason ?? null,
        now: now(),
      });
      switch (result.outcome) {
        case "conflict":
          return idempotencyConflict();
        case "not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "revision_conflict":
          return revisionConflict(result.currentRevision);
        case "rejected":
          throw new SessionServiceError(
            ...PAUSE_REJECTIONS[result.admissionState],
          );
        case "checkpoint_unavailable":
          throw new SessionServiceError(
            "CHECKPOINT_UNAVAILABLE",
            "No trusted committed checkpoint covers the last turn that ran, so a pause would have nothing to restore from; terminate instead",
          );
        case "unsupported":
          throw new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session runs on a legacy pod binding that cannot be paused",
          );
        default:
          return result.response;
      }
    },

    async closeSession(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string; body: CloseSessionRequest },
    ): Promise<ControlAcceptedResponse> {
      await requirePermitted(authorization, actor, "session.control", {
        kind: "session",
        id: sessionId,
      });
      const result = await controls.closeAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        expectedRevision: input.body.expected_revision,
        reason: input.body.reason ?? null,
        now: now(),
      });
      switch (result.outcome) {
        case "conflict":
          return idempotencyConflict();
        case "not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "revision_conflict":
          return revisionConflict(result.currentRevision);
        case "rejected":
          throw new SessionServiceError(
            ...CLOSE_REJECTIONS[result.admissionState],
          );
        case "recovery_required":
          throw new SessionServiceError(
            "RECOVERY_REQUIRED",
            "The session needs a recovery decision, not a close; end it with a recovery close (decision: close)",
          );
        case "checkpoint_unavailable":
          throw new SessionServiceError(
            "CHECKPOINT_UNAVAILABLE",
            "No trusted committed checkpoint covers the last turn that ran, so the session cannot be closed on its work; terminate it and use a recovery close instead",
          );
        case "unsupported":
          throw new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session runs on a legacy pod binding that cannot be closed",
          );
        default:
          return result.response;
      }
    },

    async renameSession(
      actor: Caller,
      sessionId: string,
      body: UpdateSessionRequest,
    ): Promise<SessionDetail> {
      // The answer is the detail, which reading the session gives. Rename
      // first, so a refusal is kept under what was asked.
      for (const action of ["session.rename", "session.read"] as const) {
        await requirePermitted(authorization, actor, action, {
          kind: "session",
          id: sessionId,
        });
      }
      const result = await controls.renameAtomic({
        principal: actor,
        sessionId,
        title: normalizeSessionTitle(body.title),
        now: now(),
      });
      if (result.outcome === "not_found") {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      if (result.outcome === "actor_inactive") {
        throw new SessionServiceError(
          "FORBIDDEN",
          "This principal is no longer a member of the workspace",
        );
      }
      return detailOf(actor, sessionId);
    },

    async decideRecovery(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: RecoveryDecisionRequest;
        // An owner deciding for a session outside its share.
        justification?: string;
      },
    ): Promise<RecoveryDecisionResponse> {
      // Giving up the unknown turn or the lost context is also the call of
      // whoever may write to the session (a private channel's only while a
      // member); confirming an outcome, closing and retrying a restore stay
      // the operator's. An operator outside the share decides with a reason.
      const resource = { kind: "session", id: sessionId } as const;
      const writerMay =
        (input.body.decision === "abandon" ||
          input.body.decision === "start_fresh") &&
        input.justification === undefined &&
        !(await wouldAllow(authorization, actor, "session.recover", resource));
      await requirePermitted(
        authorization,
        actor,
        writerMay ? "session.submit" : "session.recover",
        resource,
        input.justification,
      );
      // A fresh start queues the turn the session gave up again.
      if (input.body.decision === "start_fresh") {
        await observePlace({ sessionId });
      }
      const result = await controls.decideRecoveryAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        decision: input.body,
        now: now(),
      });
      return recoveryDecided(result);
    },

    async resumeSession(
      actor: Caller,
      sessionId: string,
      input: { idempotencyKey: string; body: ResumeSessionRequest },
    ): Promise<ResumeSessionResponse> {
      await requirePermitted(authorization, actor, "session.control", {
        kind: "session",
        id: sessionId,
      });
      await observePlace({ sessionId });
      const result = await controls.resumeAtomic({
        principal: actor,
        sessionId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: payloadHash(input.body),
        expectedRevision: input.body.expected_revision,
        now: now(),
      });
      switch (result.outcome) {
        case "conflict":
          return idempotencyConflict();
        case "not_found":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
        case "revision_conflict":
          return revisionConflict(result.currentRevision);
        case "preview_refused":
          throw previewRefused();
        case "rejected":
          throw new SessionServiceError(
            ...RESUME_REJECTIONS[result.admissionState],
          );
        case "recovery_required":
          throw new SessionServiceError(
            "RECOVERY_REQUIRED",
            result.unconfirmedTurnId === null
              ? "The previous execution has not been confirmed gone; an operator recovery decision is required"
              : `Turn ${result.unconfirmedTurnId} has an unknown outcome; an operator recovery decision is required`,
          );
        case "checkpoint_unavailable":
          throw new SessionServiceError(
            "CHECKPOINT_UNAVAILABLE",
            "No committed checkpoint the session can be restored from; close it through a recovery decision or create a new session",
          );
        case "pause_committing":
          throw new SessionServiceError(
            "PAUSE_COMMITTING",
            "The pause has already been committed and is waiting for its execution to end; resume once the session is paused",
          );
        case "unsupported":
          throw new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session runs on a legacy pod binding that cannot be resumed",
          );
        case "workspace_reclaiming":
          throw new SessionServiceError(
            "BACKEND_UNAVAILABLE",
            "The session's workspace is being reclaimed; retry the same request shortly",
            // A claim settles within the pass that took it unless the daemon
            // did not answer; then the next pass settles it.
            { afterSeconds: 10 },
          );
        case "pin_required":
          throw new SessionServiceError(
            "UNSUPPORTED_CAPABILITY",
            "This session has no runtime spec pinned on its own model, so it cannot run again; create a new session",
          );
        case "execution_revoked":
          throw executionRevoked();
        case "source_deleted":
          throw sessionSourceDeleted();
        case "emergency_stopped":
          throw sessionEmergencyStopped();
        case "pending_requests_open":
          throw new SessionServiceError(
            "PENDING_REQUESTS_OPEN",
            `${result.waitingFor} request(s) of the parked turn are neither answered nor expired; answer them or wait for them to expire`,
          );
        default:
          return result.response;
      }
    },

    async listSessions(
      actor: Caller,
      query: ListSessionsQuery,
    ): Promise<ListSessionsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: null,
      });
      const { viewer, pending } = await viewerFor(authorization, actor);
      const page = await reader.listSessions(actor.ownerId, query, viewer);
      return {
        ...pendingField(pending),
        items: page.items.map(({ spec, ...item }) => {
          const attached = attachedRepositoriesOf(
            item.attached_repository_ids,
            catalog.repositories,
          );
          return {
            ...item,
            ...(attached === undefined
              ? {}
              : { attached_repositories: attached }),
            runtime: runtimeFor(spec),
          };
        }),
        next_cursor: page.next_cursor,
      };
    },

    async countSessions(
      actor: Caller,
      query: CountSessionsQuery,
    ): Promise<CountSessionsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: null,
      });
      const { viewer, pending } = await viewerFor(authorization, actor);
      return {
        ...(await reader.countSessions(actor.ownerId, query, viewer)),
        ...pendingField(pending),
      };
    },

    async getSession(actor: Caller, sessionId: string): Promise<SessionDetail> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      return detailOf(actor, sessionId);
    },

    // Read-only by construction: it reads through the same reader as
    // getSession and listTurns and allows nothing else on the session.
    async auditRead(
      actor: Caller,
      sessionId: string,
      input: { justification: string } & ListTurnsQuery,
    ): Promise<AuditReadResponse> {
      const { justification, ...query } = input;
      await requirePermitted(
        authorization,
        actor,
        "session.audit_read",
        { kind: "session", id: sessionId },
        justification,
      );
      const session = await detailOf(actor, sessionId);
      const turns = await reader.listTurns(actor.ownerId, sessionId, query);
      if (!turns) {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      return { session, turns };
    },

    async listTurns(
      actor: Caller,
      sessionId: string,
      query: ListTurnsQuery,
    ): Promise<ListTurnsResponse> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const page = await reader.listTurns(actor.ownerId, sessionId, query);
      if (!page) {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      return page;
    },

    async getTurn(
      actor: Caller,
      sessionId: string,
      turnId: string,
    ): Promise<TurnDetail> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const turn = await reader.getTurn(actor.ownerId, sessionId, turnId);
      if (!turn) {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      return turn;
    },

    async readEvents(
      actor: Caller,
      sessionId: string,
      query: ReadEventsQuery,
    ): Promise<EventPage> {
      await requirePermitted(authorization, actor, "session.read", {
        kind: "session",
        id: sessionId,
      });
      const page = await reader.readEvents(actor.ownerId, sessionId, query);
      if (!page) {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      return page;
    },

    // Any principal of the issuing owner's partition may read a receipt,
    // not only the one that issued the command; another owner sees the same
    // 404 as for a receipt that never existed, and so does anyone outside
    // the share of the session it names.
    async getReceipt(actor: Caller, receiptId: string): Promise<ReceiptRead> {
      // Resolve only within the caller's partition. A null session would
      // incorrectly require an agent key to read across all agents.
      const receipt = await reader.getReceipt(actor.ownerId, receiptId);
      // A receipt names an agent or release only to those who may use it:
      // one aimed at a private agent they may not use is not
      // there for them, and one on a session they see is shown without the
      // ids the table in receipt-agent-refs.ts lists. This comes before the
      // permission check, so a refusal never tells a hidden receipt from a
      // missing one.
      let hidden: Awaited<ReturnType<SessionReader["hiddenAgentRefs"]>> | null =
        null;
      // Answers as a receipt that is not there does, permission refusal
      // included (an agent key may hold sessions:read and still be refused).
      const notThere = async (): Promise<never> => {
        await requirePermitted(authorization, actor, "session.read", {
          kind: "session",
          id: null,
        });
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      };
      if (receipt !== null) {
        const refs = agentRefsOf(receipt);
        const sessionId =
          "session_id" in receipt.target_ref
            ? receipt.target_ref.session_id
            : null;
        if (
          refs.agentIds.length > 0 ||
          refs.releaseIds.length > 0 ||
          (sessionId !== null && agentRefsRowOf(receipt) !== undefined)
        ) {
          hidden = await reader.hiddenAgentRefs(
            actor.ownerId,
            viewerOf(actor),
            { ...refs, sessionId },
          );
          if (targetsHidden(receipt, hidden)) return notThere();
        }
      }
      const agentId = receipt === null ? null : settingsAgentOf(receipt);
      // A binding receipt is read as its agent's settings, so it hides with it.
      if (agentId !== null && hidden?.agentIds.has(agentId.toLowerCase())) {
        return notThere();
      }
      await (agentId === null
        ? requirePermitted(authorization, actor, "session.read", {
            kind: "session",
            id:
              receipt && "session_id" in receipt.target_ref
                ? receipt.target_ref.session_id
                : null,
          })
        : requirePermitted(authorization, actor, "agent.settings_read", {
            kind: "agent",
            id: agentId,
          }));
      if (!receipt) {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      return hidden === null ? receipt : maskAgentRefs(receipt, hidden);
    },
  };
}

export type SessionService = ReturnType<typeof createSessionService>;
