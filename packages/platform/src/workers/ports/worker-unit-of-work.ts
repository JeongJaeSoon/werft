import type {
  ApiErrorCode,
  AttemptState,
  BootstrapClaimResponse,
  CheckpointBlockReason,
  CheckpointRef,
  CheckpointRequest,
  EGRESS_PURPOSE_VALUES,
  FinalizeRequest,
  ImagePackagesDigest,
  LaunchRecord,
  MemoryAccess,
  ModelCutCause,
  PauseBlockedReason,
  PermissionGrant,
  PlatformPrompt,
  RefusedCall,
  ReplacedBase,
  RuntimeConfig,
  RuntimeKind,
  SanitizedToolDecision,
  SessionExtension,
  SpecSource,
  StashLeftOut,
  WebSearchDomains,
  WorkerEvent,
  WorkspaceMcpLeftOut,
  WorkspaceRepository,
} from "@werft-ai/contracts";
import { TURN_WORKER_OWNERSHIP_LOST_REASON } from "@werft-ai/contracts";
import type { ErrorCode } from "@werft-ai/contracts/errors";
import type {
  ImageRuntime,
  RuntimeFingerprint,
  SkillCalling,
} from "@werft-ai/runtime-core";
import type {
  ClaimCatalog,
  InstalledEngine,
  SessionGitHubMcp,
  SessionWorkspaceMcp,
} from "../../catalog/index.ts";
import type { CheckpointPointer } from "../../checkpoints/ports/checkpoint-store.ts";
import type {
  ChangedOutput,
  CheckpointChanges,
  CheckpointOutputObject,
} from "../../checkpoints/ports/checkpoint-verifier.ts";
import type {
  CallNetwork,
  ModelRateBook,
  PricedBy,
  ProviderUsage,
  SessionBudget,
} from "../../limits/index.ts";
import type { MemoryFolderDirectory } from "../../memory/index.ts";
import type { PackageNotice } from "../../package-security/ports/package-records.ts";

// The identity every post-claim write is fenced on. The storage adapter puts
// these values in the WHERE clause of each write; a row that no longer
// matches means another epoch owns the session.
export type WorkerFence = {
  sessionId: string;
  attemptId: string;
  leaseEpoch: number;
  executionGeneration: number;
  authRevision: number;
};

export type FenceRejection = {
  outcome: "stale_epoch" | "lease_expired";
};

/** The digest of a worker's bearer token, the only form storage sees. */
export type WorkerTokenHash = Uint8Array & {
  readonly __brand: "WorkerTokenHash";
};

/**
 * Why a token may not act for the binding a request names, in the order
 * they are judged: no live gateway token, a launch nonce, a token of another
 * binding, a fence behind the token's or ahead of it.
 */
export type TokenRefusal =
  | "unauthorized"
  | "bootstrap"
  | "other_binding"
  | "behind"
  | "ahead";

export type WorkerBinding = {
  sessionId: string;
  attemptId: string;
  leaseEpoch: number;
  executionGeneration: number;
  authRevision: number;
  leaseExpiresAt: Date;
  // The lease left on the database clock at an instant read after the claim
  // arrived; what the worker tracks, on its own monotonic clock.
  leaseRemainingMs: number;
  // When the scheduler reserved the launch the attempt claimed, and when the
  // claim took it: both on the database clock. A replayed claim has no
  // claimedAt, since the time it first took the launch is not kept.
  launchedAt?: Date;
  claimedAt?: Date | undefined;
  // The session's spec, verified against its digests: what the claim runs.
  spec: SpecSource;
  specDigest: string;
  // The session's model; the spec's.
  model: string;
  // The session's connection declared `billing: none` when it was accepted.
  unmetered: boolean;
  // The session's owner partition, straight from the row; the claim hands
  // it to the worker as the checkpoint principal.
  ownerScope: string;
  // The session's workspace, for the worker's log lines; null for none.
  workspaceId?: string | null;
  // As fixed when the session was accepted; the catalog is not consulted.
  // Null for a session accepted without a repository.
  repository: WorkspaceRepository | null;
  restore: CheckpointRef | null;
  // The retired pointer of a session whose context was restarted, while no
  // checkpoint of the new one has committed: `restore` is then null, and the
  // worker brings this one's workspace back where the volume holds none.
  workspaceRestore?: CheckpointRef;
  // The session's volume is behind its workspace: the worker keeps nothing it
  // finds there.
  workspaceStale?: true;
  // And no checkpoint is named to bring back, since the one kept is damaged.
  workspaceDamaged?: true;
  // The volume's seal for `restore`, handed to this claim alone.
  workspaceReuse?: {
    // Every additional repository the session ever had.
    heldRepositoryIds: string[];
    nonce: string;
    fingerprint: string;
    instructionsCommit?: string;
  };
  // `sessions.legacy_runtime_configs` as stored: the run configs the earlier
  // checkpoints were made under, before the session's model moved.
  // Unvalidated; the claim reads what still parses. Absent or null when it
  // ran one config only.
  legacyRuntimeConfigs?: unknown;
  // What the session had spent when bound, read under the claim's row lock.
  costUsd: number;
  providerTokens: number;
  // Absent or empty for a session that started with no workspace server on,
  // and for one whose servers all lost their tools before it started.
  workspaceMcp?: readonly SessionWorkspaceMcp[];
  // The servers the snapshot left out, whole; absent when none was. Only a
  // worker that announced `workspace_mcp_ordered` is bound to such a session.
  workspaceMcpLeftOut?: WorkspaceMcpLeftOut | undefined;
  // The servers its person has to sign in to again for the session to have
  // them, by name. Absent or empty: none.
  signInAgain?: readonly string[];
  // The servers only the agent's own account is connected to, which the
  // session may not use. Absent: none.
  agentAccountOff?: RuntimeConfig["workspace_mcp_agent_account_off"];
  githubMcp?: SessionGitHubMcp | null;
  // The built-in (non-`mcp__`) tools the session's pinned caller limit denies
  // (`sessions.caller_limit.tools_deny`). Absent or empty: nothing is removed.
  callerToolsDeny?: readonly string[];
  // The session is a personal one attached to the Slack thread it was asked
  // from (ThreadPersonalSession), from its start to its end.
  threadAttached?: boolean;
  // A comment on GitHub asked for the turn the attempt is claimed for.
  askedOnGitHub?: boolean;
  // The answer language the release pins (`runtime_config_snapshot.language`),
  // only ko, en or ja. Null, or absent, for `follow-user`, a release made
  // before the field, and a session without a release.
  releaseLanguage?: "ko" | "en" | "ja" | null;
  // True when the release says `follow-user`; a release made before the field
  // and a session without one say nothing.
  followsUserLanguage?: boolean;
  // True when the session's workspace turned the engine's WebFetch host
  // check off, read at every claim. Absent or false: the check stays on.
  skipWebFetchPreflight?: boolean;
  // True when WebSearch is off for the session's agent (its workspace's
  // switch or the agent's own), read at every claim. Absent or false: on.
  webSearchOff?: boolean;
  // True for a session of the assistant, whose worker reaches no address.
  webFetchOff?: boolean;
  // The session row's platform prompt as stored. Null, or absent, for a
  // revision 0 session.
  platformPrompt?: PlatformPrompt | null;
  // The agent's name and instructions the session follows now
  // (`sessionAgentsMd`), read at every claim. Null, or absent, with no agent.
  agentsMd?: string | null;
  // `pluginName`: the plugin name the engine is given instead of the
  // bundle's own (`pluginNamesApart`), worked out again at every claim.
  extensions?: readonly (SessionExtension & { pluginName?: string })[] | null;
  // The catalog repositories' folders those were registered from.
  registeredSkills?: readonly { repositoryId: string; path: string }[];
  // The allows a parked turn's answers left for the turn carrying it on,
  // not yet spent.
  grants?: readonly PermissionGrant[];
  // The combination the launch was reserved under; absent when it assumed
  // none. The claim's engine version comes from it, not the catalog: a
  // launch on the previous image runs that image's engine.
  launchRuntime?: ImageRuntime | undefined;
  // What its claim response adds from the repositories' configuration files;
  // empty for a worker that did not announce `session_shell_environment`.
  repositoryOnWire?: Pick<BootstrapClaimResponse, "session_environment">;
};

export type ClaimInput = {
  runnable: ClaimCatalog;
  skillCalling?: SkillCallingOf;
  // The installation settings generation that catalog was read at; null
  // before its first read. A replica behind the database's gives up on
  // nothing: the row a session needs may be one it has not read.
  settingsGeneration: number | null;
  // Repositories the settings hold that this replica could not resolve
  // (a credential it cannot read): another may, so a session on one is not
  // given up on here.
  unsettledRepositoryIds: ReadonlySet<string>;
  // Connection ids the installation's settings hold that this host could
  // not resolve (a credential it cannot read): another replica may, so a
  // session on one is not given up on here. A connection the settings do
  // not hold at all is gone for every replica.
  unsettledConnectionIds: ReadonlySet<string>;
  // A session that has spent this much is not bound: it would only be told
  // to release again at its first nextInput.
  budget: SessionBudget;
  nonceHash: Uint8Array;
  executionId: string;
  executionGeneration: number;
  /**
   * What the worker's own image says it runs. Held to the combination its
   * launch was reserved under; absent from a worker that predates it.
   */
  imageRuntime?: ImageRuntime;
  /** The package list digest the worker's image announced, kept on the attempt. */
  imagePackagesDigest?: ImagePackagesDigest;
  /**
   * The engines this build installs. A worker of another, by what it
   * reports or else by its launch, is bound to nothing, and neither is a
   * session of a runtime none of them runs; absent, any is.
   */
  engines?: readonly InstalledEngine[];
  attemptId: string;
  credentialHash: Uint8Array;
  // The attempt's egress tokens, issued, extended and revoked with
  // the session credential. `bindingsOf` names what the claimed session runs
  // at this moment, which each token is then held to.
  egress: EgressIssue;
  // Lifetimes, not deadlines: the storage clock is the one authority on when
  // a lease or token has ended, so the caller says how long, never until when.
  // `now` only stamps audit columns.
  credentialTtlMs: number;
  leaseTtlMs: number;
  now: Date;
  // The worker announced `workspace_mcp`. A session with workspace servers
  // is not bound to one that did not: its claim could not carry them.
  workspaceMcp?: true;
  // The worker announced `workspace_mcp_wide`. A session whose claim would
  // hold more than LEGACY_WORKER_MCP_SERVERS workspace servers is not
  // bound to one that did not: that worker's claim schema refuses them.
  workspaceMcpWide?: true;
  // The worker announced `workspace_mcp_ordered`. A session whose claim would
  // hold more than SESSION_WORKSPACE_MCP_SERVERS_MAX workspace servers, or
  // whose snapshot left servers out, is not bound to one that did not: that
  // worker's claim schema refuses the first and never tells the second.
  workspaceMcpOrdered?: true;
  // The worker announced `qualified_extension_names`. A session that pinned
  // a repository skill's `<source>:<name>` is not bound to one that did not:
  // that worker's claim schema refuses the name.
  qualifiedExtensionNames?: true;
  // The worker announced `renamed_extension_plugins`. A session whose pinned
  // sources give the engine one plugin name is not bound to one that did not:
  // that worker would hand the engine both under it.
  renamedExtensionPlugins?: true;
  // The worker announced `workspace_restore`. A session whose context was
  // restarted is not bound to one that did not: where the volume is gone
  // that worker would clone anew and the uncommitted files would be lost.
  workspaceRestore?: true;
  // The worker announced `workspace_stale`. A session whose volume is behind
  // its workspace is bound to one that did not only with a `restore` to
  // replace it: that worker would go on from the old files.
  workspaceStale?: true;
  // The worker announced `workspace_reuse`: it may be handed a volume's seal.
  workspaceReuse?: true;
  // The worker announced `remote_base_restore`. A session whose checkpoint
  // names a remote base is not bound to one that did not: that worker could
  // not open the bundles, which leave out what the remote has.
  remoteBaseRestore?: true;
  // The worker announced `attached_base_restore`: the same, for a remote base
  // that is partly of repositories the session attached.
  attachedBaseRestore?: true;
  // The worker announced `session_shell_environment`: its claim may carry the
  // public values of its repositories' configuration files.
  sessionEnvironment?: true;
  // The worker announced `attached_environment`: it sets the values of a
  // repository attached later itself, so the model is not told them.
  attachedEnvironment?: true;
  // It also announced `werft_mcp`, so it can report how their commands went.
  // A worker that cannot is never counted as silent.
  reportsRepositoryCommands?: true;
  // The worker announced `file_check`: its agent may pick files to send.
  checksFiles?: true;
  // The fingerprints of the authorities the claim hands the worker
  // (`egress_trust`), kept on the attempt as what it trusts; absent when it
  // hands none.
  egressCaFingerprints?: string[];
};

export type EgressPurpose = (typeof EGRESS_PURPOSE_VALUES)[number];

export type EgressIssue = {
  providerHash: Uint8Array;
  repositoryHash: Uint8Array;
  objectStoreHash: Uint8Array;
  mcpHash?: Uint8Array;
  packagesHash?: Uint8Array;
  // The egress trace ID's: absent from a caller that issues none.
  reportHash?: Uint8Array;
  // `repository` is null for a session that may reach no repository: no
  // repository token is issued, and `repositoryHash` goes unused.
  bindingsOf(session: {
    id: string;
    connectionId: string;
    specDigest: string;
    model: string;
    repositoryMode: "repository" | "none";
    repositoryId: string | null;
    githubPolicySource: string;
    workspaceMcp?: readonly SessionWorkspaceMcp[];
    githubMcp?: SessionGitHubMcp | null;
  }): EgressBindings;
};

export type EgressBindings = {
  provider: string;
  repository: string | null;
  object_store: string;
  mcp?: string;
  packages?: string;
};

/**
 * Whether a session may use WebSearch, and the workspace's domain list its
 * searches are held to; the list matters only while `on`.
 */
export type WebSearchState = {
  on: boolean;
  domains: WebSearchDomains | null;
};

// What an egress token stands for once the attempt it belongs to still owns
// its session: the proxy is told where to go from this, never from anything
// the worker says.
export type EgressAuthorization =
  | {
      outcome: "ok";
      sessionId: string;
      attemptId: string;
      binding: string;
      // The connection the attempt claimed with.
      connectionId: string | null;
      // The model the attempt claimed with.
      model: string | null;
      repository: { id: string | null; url: string; branch: string } | null;
      githubPolicySource: string;
      // What the session has spent as of this answer.
      costUsd: number;
      providerTokens: number;
      // Read with the answer, so a switch turned off holds at the next call.
      // Absent: nothing is asked of the session's web search.
      webSearch?: WebSearchState;
      // The session is a person's with the assistant.
      ofAssistant?: true;
    }
  // Unknown, revoked, expired, or presented for another purpose.
  | { outcome: "invalid_token" }
  | FenceRejection
  // The attempt still owns its session, but the turn it was handed last was
  // stopped (interrupted, cancelled, emergency stopped) or a stop of it was
  // accepted. Its next turn, on the same attempt, goes out again.
  | { outcome: "turn_stopped"; sessionId: string; attemptId: string }
  // The attempt still owns its session, but an owner emergency-stopped the
  // session's whole workspace: nothing goes out until it is turned on again.
  | { outcome: "workspace_stopped"; sessionId: string; attemptId: string }
  // The session is the assistant's, which has no use of the route.
  | { outcome: "closed_to_assistant" };

// One Messages call the egress proxy metered. The ids are the ones the
// proxy's grant carried, so the attempt may have ended since. `priceFor` is
// asked with the session row locked, since whether the session is billed
// decides the price. `requestModel` is the model the call's open reserved
// for, read from its exchange row; null when the report finds no row of its
// own. `network` and the operator's `rates` are the session's connection's,
// from its stored row. A call priced by `unknown` has no amount (`costUsd`
// 0): it is marked, and the session calls no model of unknown price after it.
export type ProviderUsageInput = {
  exchangeId: string;
  sessionId: string;
  attemptId: string;
  usage: ProviderUsage;
  priceFor(session: {
    unmetered: boolean;
    requestModel: string | null;
    network: CallNetwork;
    rates: ModelRateBook;
  }): {
    costUsd: number;
    convertedUsd?: number;
    pricedBy: PricedBy;
    ratesSetAt?: string;
  };
  // The price data `priceFor` reads, recorded with the call; a call the
  // operator's rates priced records those (`admin@<when they were set>`).
  priceVersion?: string;
};

export type ProviderUsageResult =
  // `replayed`: the same report again, counted the first time only. The
  // cost is what was charged: rounded up to the micro-dollar, at the rates
  // `pricedBy` names.
  | {
      outcome: "recorded" | "replayed";
      costUsd: number;
      pricedBy: PricedBy;
      // The provider exchange ledger holds a row under this exchange id that
      // names another session or attempt; it was left in place.
      ledgerForeignRow?: true;
      // The price data the call's open reserved with, when it is not what
      // settled it: another release's replica opened the call.
      reservedWithPriceVersion?: string;
    }
  // No such attempt of that session.
  | { outcome: "unknown_attempt" }
  // The exchange id was recorded with other contents.
  | { outcome: "conflict" };

export type ClaimResult =
  | { outcome: "claimed" | "replayed"; binding: WorkerBinding }
  // Unknown, expired, or presented for a different execution identity.
  | { outcome: "invalid_credential" }
  // The bound session's connection is not in this host's catalog, so the
  // replay is refused before it rotates anything.
  | { outcome: "connection_unavailable" }
  // The session's last ran turn has no trusted checkpoint covering it
  // Nothing was bound: the session went to recovery_required in
  // the same transaction and the launch was asked to go.
  | { outcome: "context_gap" }
  // The launch was reserved for a session whose connection, model, runtime
  // or (repository, url, branch) this host's catalog no longer holds. The
  // launch was given up on
  // in the same transaction: the session is `failed` with CATALOG_MISMATCH
  // and the launch is asked to go.
  | { outcome: "catalog_mismatch" }
  // The session has workspace servers and this worker did not announce
  // `workspace_mcp`. Nothing was bound and nothing changed: another worker,
  // or this one after an update, claims it later.
  | { outcome: "workspace_mcp_unsupported" }
  // The session has more workspace servers than this worker announced it
  // takes (`workspace_mcp_wide`). Nothing was bound and no token rotated.
  | { outcome: "workspace_mcp_wide_unsupported" }
  // As above, for `workspace_mcp_ordered`.
  | { outcome: "workspace_mcp_ordered_unsupported" }
  // The session pinned a `<source>:<name>` extension and this worker did not
  // announce `qualified_extension_names`. Nothing was bound and no token rotated.
  | { outcome: "qualified_extension_names_unsupported" }
  // The session's pins need a plugin renamed and this worker did not announce
  // `renamed_extension_plugins`. Nothing was bound and no token rotated.
  | { outcome: "renamed_extension_plugins_unsupported" }
  // The session's context was restarted and this worker did not announce
  // `workspace_restore`. Nothing was bound, counted or marked.
  | { outcome: "workspace_restore_unsupported" }
  // The session's checkpoint names a remote base and this worker did not
  // announce `remote_base_restore`. Nothing was bound, counted or marked.
  | { outcome: "remote_base_restore_unsupported" }
  // As above, for `attached_base_restore`.
  | { outcome: "attached_base_restore_unsupported" }
  // The worker runs another combination than its launch was reserved under:
  // the image's configured runtime is wrong. Nothing was bound and the
  // session is untouched; the launch was asked to go and the image refused
  // under that assumption (`WorkerImageRefusal`).
  | { outcome: "image_mismatch"; assumed: ImageRuntime }
  // The worker was started ahead of any session and was given none yet.
  | { outcome: "waits_for_session" }
  | { outcome: "no_session" };

// The fence as it stood when the token was issued. A request body may not
// name any other one: the numbers are guessable, so without this a holder of
// a token that is about to be revoked could pre-address the next revision.
export type ResolvedCredential =
  // `runtimeKind` is the session's spec's, which names its event codec.
  | ({ kind: "session"; runtimeKind?: string | null } & WorkerFence)
  // A launch nonce: valid only for bootstrapClaim.
  | { kind: "bootstrap" }
  | null;

/** What a session's hold on its slot is judged with, from one read. */
export type SeatSettings = {
  slotLimit: number;
  ownerSharePercent: number;
  slotHoldSec: number;
} & LongWorkSettings;

/** What makes work long. */
export type LongWorkSettings = {
  longTurnSec: number;
};
export type NextInputInput = {
  fence: WorkerFence;
  now: Date;
  // A session that has spent this much is handed no new turn.
  budget: SessionBudget;
  /**
   * With them, a session whose turn ended competes for its slot again
   * (`returnsSlotAtTurnEnd`): one that would lose it is handed nothing and
   * told to drain, its next turn left queued. Absent, it keeps the slot.
   */
  seats?: SeatSettings;
  /**
   * The engines this build installs. An attempt whose launch or session
   * names another, or whose session's runtime none of them runs (an older
   * replica bound it), is handed nothing and told to drain; absent, any is.
   */
  engines?: readonly InstalledEngine[];
  /**
   * What this host runs. A session whose model left its connection's list
   * finishes the turn its attempt holds and is handed no other: the attempt
   * is told to drain, and the session's next claim stops it with the reason.
   * Absent, the list is not read.
   */
  runnable?: ClaimCatalog;
  skillCalling?: SkillCallingOf;
};

/**
 * How each runtime kind this build installs hands a skill to its model. With
 * it, a turn boundary pins the session to the skills its agent holds now as
 * well; absent, the session keeps the skills it holds.
 */
export type SkillCallingOf = (kind: RuntimeKind) => SkillCalling | null;
export type DeliveredInput = {
  turnId: string;
  inputId: string;
  message: string;
  deliveryStartedAt: Date;
  /** The person whose input this turn is; null for an agent or operator key. */
  actorId: string | null;
  /** The traceparent of the request that queued the turn; null when untraced. */
  traceContext: string | null;
  /** When the turn was queued; absent on a redelivery. */
  queuedAt?: Date;
  /**
   * How the agent's memory folder reaches the turn, as its row says. A turn
   * an older API handed out has none: nobody judged its place, so it is `off`.
   */
  memoryAccess: MemoryAccess;
  /** The one folder of the agent's memory a `read_write` turn writes. */
  memoryFolder?: MemoryFolderDirectory;
  /** The agent's instructions changed since the session's previous turn. */
  preface?: { agents_md: string | null };
  /** What it is told of the memory files its session could not save. */
  memoryUnsaved?: string;
  /** The calls that stay refused in this turn; none ends every refusal. */
  refusedCalls?: RefusedCall[] | undefined;
};
export type NextInputResult =
  | {
      outcome: "ok";
      input: DeliveredInput | null;
      leaseExpiresAt: Date;
      /**
       * Nothing new is coming, so stop polling: the attempt is draining, or
       * the session's model moved after it claimed.
       */
      draining?: true;
      /**
       * Nothing new will come for a reason outside the attempt: the session
       * has spent its budget. The worker should release its slot.
       */
      blocked?: "BUDGET_EXCEEDED";
      /**
       * A seat handover was asked of the attempt's launch and no turn waits:
       * the worker stops its background work, captures, and goes or stays.
       */
      stopBackground?: true;
      /**
       * With `stopBackground`: a turn does wait, and a new worker is to take
       * it. One that stays, its capture failed, is handed it at its next poll.
       */
      workerChange?: true;
      /** With `stopBackground`: a person stopped that work. */
      stoppedByPerson?: true;
      /**
       * The saves of the worker, idle, keep failing and its session's thread
       * was told so: it captures once more and goes even when that fails.
       */
      leaveUnsaved?: true;
      /**
       * A seat handover is asked of the attempt's launch, and another
       * transaction held the launch row: nothing was read of the ask and
       * nothing handed out. The poll reads again at its next wake, a short
       * interval on, and not a whole long wait later.
       */
      handoverUnread?: true;
    }
  | FenceRejection;
export type NextInputPendingInput = {
  fence: WorkerFence;
  budget: SessionBudget;
};

export type HeartbeatInput = {
  // A worker that keeps heartbeating keeps its token: the credential's
  // lifetime follows the lease instead of cutting a healthy attempt off at a
  // fixed horizon. Both are lifetimes measured on the storage clock.
  credentialTtlMs: number;
  // Judged in the statement that writes the beat, so a token revoked before
  // the write cannot renew the lease.
  tokenHash: WorkerTokenHash;
  fence: WorkerFence;
  now: Date;
  leaseTtlMs: number;
  attemptState: AttemptState;
  // The worker's transcript mirror as of this heartbeat. `persistedAt` only
  // ever moves the stored value forward; `mirrorError` becomes the session's
  // durable pending reason (mirror_error) until a checkpoint commits.
  transcript?: { persistedAt: Date | null; mirrorError: string | null };
};
export type HeartbeatResult =
  | {
      outcome: "ok";
      leaseExpiresAt: Date;
      // As in WorkerBinding: counted from after the heartbeat arrived.
      leaseRemainingMs: number;
      authRevision: number;
      // A hint read with the beat: something waits for the worker's
      // pendingControl poll, or its session is draining.
      controlPending: boolean;
      /** The vulnerable versions its session added that its agent is told of. */
      packageNotices?: PackageNotice[];
      /** Someone who asked this attempt for a turn may not ask any more. */
      askerGone?: true;
      /** Their ended turns, by sequence, while another turn is open. */
      stopWorkOf?: string[];
    }
  | { outcome: "token_refused"; refusal: TokenRefusal }
  | FenceRejection;

export type ToolAuditOutcome = {
  inserted: number;
  duplicates: number;
  conflicts: number;
  unverified: number;
  /**
   * Of `inserted`, the calls refused as none the agent is permitted, and
   * those auto mode blocked with no person asked.
   */
  refused: number;
};

export type CommitEventsInput = {
  fence: WorkerFence;
  turnId: string | null;
  now: Date;
  events: WorkerEvent[];
  // An append for no turn has no turn to attribute them to and drops them.
  toolAudits?: readonly SanitizedToolDecision[];
  // The engine-neutral fields stored beside a new event's data, never in it:
  // a resend is compared against the data as the worker sent it.
  neutral?: (event: WorkerEvent) => Record<string, unknown> | null;
};
export type CommitEventsResult =
  | {
      outcome: "ok";
      acceptedThrough: number;
      cursor: string;
      toolAudit?: ToolAuditOutcome;
    }
  | { outcome: "turn_not_found" }
  // A source_sequence this attempt already stored, with different content.
  | { outcome: "event_conflict" }
  // New events for a turn that already reached its terminal.
  | { outcome: "turn_finalized" }
  // The batch does not continue the durable prefix; acceptedThrough says
  // where the worker has to resume.
  | { outcome: "sequence_gap"; acceptedThrough: number }
  | FenceRejection;

export type FinalizeInput = {
  fence: WorkerFence;
  now: Date;
  turnId: string;
  finalizeKey: string;
  finalSourceSequence: number;
  terminal: FinalizeRequest["terminal"];
  checkpoint: CheckpointRef | null;
  // A provider failure on a session that has spent this much is recorded as
  // the budget ending the turn, whatever the engine made of the refusal.
  budget: SessionBudget;
  // The verifier's verdict on `checkpoint`, never the worker's say.
  checkpointVersionsHeld?: boolean;
  checkpointTranscriptBytes?: number;
  checkpointOutputs?: readonly CheckpointOutputObject[];
  checkpointOutputsDigest?: string | null;
  checkpointChangedOutputs?: readonly ChangedOutput[];
  checkpointRemoteBaseAttached?: string[];
  checkpointRemoteBaseCommit?: string;
  checkpointRuntime?: RuntimeFingerprint;
  checkpointChanges?: CheckpointChanges | undefined;
};
export type FinalizeOutcome = {
  turnId: string;
  status: FinalizeRequest["terminal"]["status"];
  checkpointRevision: number | null;
  /** The code a failed turn was stored with; null or absent when none is. */
  errorCode?: ErrorCode | null;
};
export type FinalizeResult =
  | { outcome: "finalized" | "replayed"; result: FinalizeOutcome }
  | { outcome: "turn_not_found" }
  // The turn already reached a terminal state under a different key or body.
  | { outcome: "finalize_conflict" }
  | { outcome: "checkpoint_rejected"; reason: string }
  // The checkpoint names a revision other than the pointer's next one:
  // another finalize moved it first. Ask again, upload, finalize again.
  | { outcome: "checkpoint_conflict"; currentRevision: number | null }
  // A completed terminal was offered without a checkpoint while the session
  // carries a blocking pending reason: the turn cannot be reported as durably
  // finished. Interrupted/failed/unknown terminals are never held back.
  | { outcome: "checkpoint_required"; reason: CheckpointBlockReason }
  // The stream is not durable through final_source_sequence (or holds more
  // than the worker claims); acceptedThrough says what is actually stored.
  | { outcome: "events_incomplete"; acceptedThrough: number }
  | FenceRejection;

export type PeekFinalizeResult = FinalizeResult | { outcome: "open" };

/**
 * A checkpoint committed outside a turn, onto the turn the attempt finalized
 * last. The turn stays as it ended: only the pointer moves, and the row it
 * writes names that turn, so coverage reaches it.
 */
export type CommitCheckpointInput = {
  fence: WorkerFence;
  now: Date;
  turnId: string;
  checkpoint: CheckpointRef;
  // The verifier's verdict on `checkpoint`, never the worker's say.
  checkpointVersionsHeld?: boolean;
  checkpointTranscriptBytes?: number;
  checkpointOutputs?: readonly CheckpointOutputObject[];
  checkpointOutputsDigest?: string | null;
  checkpointChangedOutputs?: readonly ChangedOutput[];
  checkpointRemoteBaseAttached?: string[];
  checkpointRemoteBaseCommit?: string;
  checkpointRuntime?: RuntimeFingerprint;
  checkpointChanges?: CheckpointChanges | undefined;
};
export type CheckpointCommitted = {
  outcome: "committed" | "replayed";
  turnId: string;
  revision: number;
};
export type CommitCheckpointResult =
  | CheckpointCommitted
  // No such turn of this session, or one this attempt never ran.
  | { outcome: "turn_not_found" }
  // Not the turn this attempt finalized last, or not one a checkpoint may be
  // put on: still open, of unknown outcome, or a later turn has started.
  | { outcome: "turn_refused"; reason: string }
  // The checkpoint names a revision other than the pointer's next one.
  | { outcome: "checkpoint_conflict"; currentRevision: number | null }
  | FenceRejection;
export type PeekCheckpointCommitInput = Pick<
  CommitCheckpointInput,
  "fence" | "turnId" | "checkpoint"
>;
// Everything the commit would answer from the turn alone, read before the
// manifest is verified: a verdict on a manifest is recorded on the session,
// and one for a turn no checkpoint can be put on any more must not be.
export type PeekCheckpointCommitResult =
  | CheckpointCommitted
  | { outcome: "turn_not_found" }
  | { outcome: "turn_refused"; reason: string }
  | { outcome: "open" };

/** A settled turn is read without the limits, so it answers while they cannot be. */
export type PeekFinalizeInput = Omit<FinalizeInput, "budget">;

export type CheckpointStateInput = {
  fence: WorkerFence;
  now: Date;
  // A reason to record (durability.ts checkpointPendingReason); undefined
  // leaves the stored one alone, and an advisory reason never replaces a
  // blocking one. Only a committed checkpoint clears it (finalizeAtomic).
  pendingReason?: CheckpointBlockReason;
  // With `workspace_too_large`: the limit the thread is told the workspace
  // went over, when that reason is first recorded.
  workspaceLimitBytes?: number;
  // The runtime's verdict as sent: a size refusal's detail tells the thread
  // what went over, when it reads as one.
  preparation?: CheckpointRequest["preparation"];
  // Set for a verdict on a checkpoint committed outside a turn: the reason
  // is recorded only while that turn still takes one, judged under the fence.
  outsideTurnId?: string;
};
export type LaunchContents = Pick<
  LaunchRecord,
  "disk" | "skills" | "mcp_servers"
>;
export type ExtensionsStateInput = { fence: WorkerFence; now: Date };
export type ExtensionsStateResult =
  | {
      outcome: "ok";
      ownerScope: string;
      extensions: readonly SessionExtension[];
    }
  | FenceRejection;
export type CheckpointStateResult =
  | {
      outcome: "ok";
      // The pointer from the same snapshot as the fence; the protocol works
      // from this rather than re-reading it unfenced.
      pointer: CheckpointPointer | null;
      // Whether that pointer may be restored from (hasRestorePoint): not under
      // a blocking reason, and not retired by a start_fresh decision. The next
      // revision still counts from `pointer` either way.
      restorable: boolean;
      // Set when that pointer is the one a restart retired and left for its
      // workspace alone (`WorkerBinding.workspaceRestore`).
      workspaceRestore?: true;
      pendingReason: CheckpointBlockReason | null;
    }
  | FenceRejection;

/**
 * What a served restore plan was built on. `fallback` is set when
 * the plan restores an earlier revision because the pointer's checkpoint was
 * damaged, and null when it restores the pointer itself.
 */
export type RestoreBaseInput = {
  fence: WorkerFence;
  now: Date;
  /** The pointer revision the plan was judged against. */
  pointerRevision: number;
  fallback: {
    revision: number;
    skipped: readonly { reason: string; revision: number }[];
  } | null;
};
export type RestoreBaseResult =
  | { outcome: "ok" }
  // The pointer is no longer the one the plan was judged against.
  | { outcome: "pointer_moved"; currentRevision: number | null }
  // This attempt was already handed a different revision, the pointer's or
  // an earlier one, for the same pointer; it must not restore two.
  | { outcome: "base_changed"; recordedRevision: number }
  | FenceRejection;

export type ReleaseInput = {
  fence: WorkerFence;
  now: Date;
  reason: string;
  /**
   * Set when the release answers a pause: the attempt drained and asks the
   * coordinator to commit the pause. It is refused, and the attempt keeps
   * its lease and engine, unless the pause can be committed now.
   */
  pauseControlId?: string;
  /** The worker was asked to stop rather than failing. */
  drained?: boolean;
  /**
   * The last turn that ran, whose work the worker could not save and went
   * without, and why, with the session's limits as they stand (null when
   * those could not be read) and what this host runs. Recorded only where the
   * worker was sent away (`leaveUnsaved`); the release itself is made either
   * way.
   */
  unsaved?: {
    turnId: string;
    reason: CheckpointBlockReason;
    budget: SessionBudget | null;
    runnable: ClaimCatalog;
  };
};
export type ReleaseResult =
  | { released: boolean }
  // The pause it answers is no longer the session's open one.
  | { released: false; refused: "pause_stale" }
  // Not at a safe boundary: the checkpoint the pause needs is not there.
  | { released: false; refused: "pause_blocked"; reason: PauseBlockedReason }
  | { released: false; refused: "lease_expired" };

export type ReadyInput = {
  fence: WorkerFence;
  now: Date;
  /** The checkpoint revision the worker restored (its claim's); null when it started fresh. */
  restoredRevision: number | null;
  /**
   * What that checkpoint left out because .gitignore kept it from being
   * stored; the session's thread and timeline are told once per revision.
   */
  unrestoredPaths?: { paths: readonly string[]; count: number };
  /** Stash entries that checkpoint did not carry, by reason; told once per revision. */
  stashLeftOut?: StashLeftOut;
  /** That checkpoint's changes were merged onto a new base; told once. */
  replacedBase?: ReplacedBase & { revision: number };
};
export type ReadyResult =
  // `activated` when this report completed a resume from `paused`.
  | { outcome: "ok"; activated: boolean }
  // A resuming session whose trusted pointer is not what the worker
  // restored: the resume is failed and the session left to an operator.
  | { outcome: "restore_mismatch" }
  | FenceRejection;

export type FailResumeInput = {
  fence: WorkerFence;
  now: Date;
  /** The pointer revision the restore verdict was reached on. */
  pointerRevision: number | null;
  error: { code: ApiErrorCode; message: string };
};
export type FailResumeResult =
  // `failed` when the session was still resuming from that pointer.
  { outcome: "ok"; failed: boolean } | FenceRejection;

/**
 * Which resource a caller saw go, told apart from any other built for the
 * same launch: the fingerprint of the bootstrap credential it was created
 * with (`launchNonceFingerprint`; null for none). Every create issues a new
 * credential before the resource exists and a claim keeps it, so the launch
 * row names its current incarnation before a worker can bind to it, and no
 * later write by a stale observer can put an old one back.
 *
 * A fingerprint read off the resource itself is that resource. One read off
 * the launch row is only what the row meant to run: a create may have issued
 * it and not yet built anything, so a caller that saw nothing also says
 * whether the launch was `claimed` — a worker that bound since is bound to
 * something the caller never saw.
 */
export type ExecutionIncarnation = {
  nonceFingerprint: string | null;
  claimed?: boolean;
};

export type ConfirmExecutionGoneInput = {
  executionId: string;
  now: Date;
  /**
   * Given, the confirmation holds only while the launch still names this
   * incarnation. A scheduler pass that lost its lock can have watched an old
   * resource go while another pass built a replacement a worker has since
   * bound; confirming that would hand back the new binding and its slot.
   * Left out, it speaks for the launch whatever it runs now, which only a
   * kill intent may.
   */
  incarnation?: ExecutionIncarnation;
  /** What the attempts it ends record; `execution_gone` when left out. */
  endReason?: string;
};
/**
 * The end reason of an attempt whose worker gave its lease up by itself and
 * exited (`WORKER_EXIT_LEASE_LOST`): the server's record that it stopped
 * writing of its own accord.
 */
export const WORKER_LEASE_LOST_END_REASON = "worker_lease_lost";
export const WORKER_OWNERSHIP_LOST_REASON = TURN_WORKER_OWNERSHIP_LOST_REASON;
export type ConfirmExecutionGoneResult = {
  sessionReleased: boolean;
  slotReleased: boolean;
  /** Present when `incarnation` no longer matched; nothing was changed. */
  superseded?: true;
  /**
   * Present when a replacement is pending and nothing was changed: the
   * resource being gone is the rebuild in progress, not an exit.
   */
  deferred?: true;
  /**
   * Present when the worker said it lost its lease, a turn is open and the
   * lease has not run out yet: the record was kept and nothing else changed.
   * The look after the lease runs out settles the exit.
   */
  leasePending?: true;
};

export interface WorkerUnitOfWork {
  claimAtomic(input: ClaimInput): Promise<ClaimResult>;
  /**
   * Completes the launch record of an execution with what its claim handed
   * out. Only the first claim writes it, and a launch no plan reserved has
   * no record.
   */
  recordLaunch(input: LaunchContents & { executionId: string }): Promise<void>;
  // Expiry is judged on the storage clock, so no caller time is taken.
  resolveCredential(tokenHash: Uint8Array): Promise<ResolvedCredential>;
  // The egress proxy's check, on every request: the token is live for this
  // purpose and its attempt holds the lease under the session's current
  // fence. The first one also closes the claim replay, like any other
  // accepted call.
  authorizeEgressAtomic(input: {
    tokenHash: Uint8Array;
    purpose: EgressPurpose;
  }): Promise<EgressAuthorization>;
  // Says on the session's stream why the proxy is cutting this attempt's
  // provider access: the connection that served its model is gone. Written once
  // per attempt however many exchanges are refused; `recorded` is true only
  // for the call that wrote it, which is the one that may tell people.
  recordModelCutAtomic(input: {
    sessionId: string;
    attemptId: string;
    model: string;
    cause: ModelCutCause;
  }): Promise<{ recorded: boolean }>;
  // Adds a metered call's cost to its session, once per exchange id.
  recordProviderUsageAtomic(
    input: ProviderUsageInput,
  ): Promise<ProviderUsageResult>;
  nextInputAtomic(input: NextInputInput): Promise<NextInputResult>;
  // The repositories' `start` lines a resume runs again.
  startCommands?(sessionId: string): Promise<readonly string[]>;
  // Whether nextInputAtomic would now answer anything but "nothing yet",
  // read without a lock for a poll that is waiting. Nothing is handed out on
  // it: true only sends the poll back to the fenced read. So it errs towards
  // true: for a fence that no longer holds, and for a queued head whether or
  // not the session may be given it yet. A head another attempt was handed
  // and has not finished is false; only its settling changes the answer.
  nextInputPending(input: NextInputPendingInput): Promise<boolean>;
  // `gone` aborts once nobody waits for the answer: a beat no statement has
  // taken yet is dropped.
  heartbeatAtomic(
    input: HeartbeatInput,
    gone?: AbortSignal,
  ): Promise<HeartbeatResult>;
  commitEventsAtomic(input: CommitEventsInput): Promise<CommitEventsResult>;
  // The same question finalizeAtomic answers, without committing anything:
  // it lets a caller settle a replay before doing work that can fail.
  peekFinalizeAtomic(input: PeekFinalizeInput): Promise<PeekFinalizeResult>;
  finalizeAtomic(input: FinalizeInput): Promise<FinalizeResult>;
  // Whether this exact commit already landed, read without the fence as
  // peekFinalizeAtomic reads a settled turn: a retry learns its own result.
  peekCheckpointCommitAtomic(
    input: PeekCheckpointCommitInput,
  ): Promise<PeekCheckpointCommitResult>;
  commitCheckpointAtomic(
    input: CommitCheckpointInput,
  ): Promise<CommitCheckpointResult>;
  // The fenced read behind the checkpoint protocol: proves the caller still
  // owns the session before a pointer is read on its behalf, and records the
  // runtime's durable refusal when it reports one.
  checkpointStateAtomic(
    input: CheckpointStateInput,
  ): Promise<CheckpointStateResult>;
  extensionsStateAtomic(
    input: ExtensionsStateInput,
  ): Promise<ExtensionsStateResult>;
  // Records which revision a restore plan hands the attempt, before the
  // plan is returned: a fallback is written to the session and announced on
  // its event stream, and a plan on the pointer clears an earlier fallback.
  recordRestoreBaseAtomic(input: RestoreBaseInput): Promise<RestoreBaseResult>;
  releaseAtomic(input: ReleaseInput): Promise<ReleaseResult>;
  // The attempt restored what its claim named and its engine loaded it.
  // For a `resuming` session that completes the resume: active, and the
  // resume receipt succeeds. Any other session is left as it is.
  readyAtomic(input: ReadyInput): Promise<ReadyResult>;
  // A restore verdict that refuses the checkpoint a resuming session was
  // resumed onto: recovery_required, and the resume receipt fails with it.
  failResumeAtomic(input: FailResumeInput): Promise<FailResumeResult>;
  // Called once the backend has observed the execution is gone; only then
  // does the session become claimable again and the launch slot return.
  confirmExecutionGoneAtomic(
    input: ConfirmExecutionGoneInput,
  ): Promise<ConfirmExecutionGoneResult>;
}
