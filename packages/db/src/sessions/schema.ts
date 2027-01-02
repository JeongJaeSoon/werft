import {
  BOUNDARY_STOP_REASON_VALUES,
  type BoundaryStopReason,
  GITHUB_POLICY_SOURCE_VALUES,
  GITHUB_PULL_REQUEST_OUTCOME_STATE_VALUES,
  GITHUB_REVIEW_OUTCOME_STATE_VALUES,
  KILL_RECEIPT_OPERATIONS,
  type McpAccountTold,
  MEMORY_ACCESS_VALUES,
  PAUSE_REASON_VALUES,
  type PlatformPrompt,
  SESSION_OUTCOME_CHECK_ERROR_VALUES,
  SESSION_OUTCOME_TYPE_VALUES,
  type SessionOutcome,
  type SessionOutcomeCheckError,
  type SessionOutcomeType,
  type SlackMessageRef,
  SURFACE_KIND_VALUES,
  type SurfaceKind,
  TASK_CLOSED_REASONS,
  type TaskClosedReason,
  type TaskClosing,
  type TaskInterpretation,
  type TaskRequest,
  TOOL_AUDIT_DECISION_VALUES,
  TOOL_AUDIT_PHASE_VALUES,
  TOOL_AUDIT_SOURCE_VALUES,
  USAGE_TOOL_CALL_OUTCOME_VALUES,
} from "@werft-ai/contracts";
import type { ErrorCode } from "@werft-ai/contracts/errors";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import type { DocumentAsk, TextAuthor } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  agentReleases,
  apiKeys,
  conversations,
  users,
  workspaces,
} from "../schema.ts";
import {
  admissionState,
  bytea,
  type PersonKind,
  receiptStatus,
  sessionStatus,
  sqlList,
} from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { PREPEND_SKIP_REASONS } from "./prepend-skip-reasons.ts";
import { isPullRequestRow, UNREAD_PULL_REQUEST } from "./pull-request-rows.ts";
import { receiptOperationIndexes } from "./receipt-operation-indexes.ts";
import { sessionRestoreColumns } from "./restore-columns.ts";
import type { SaveHeld } from "./save-held.ts";
import { beganFromColumns } from "./schema-began-from.ts";
import { attempts } from "./schema-executions.ts";
import { sessionStopMarkerColumns } from "./schema-stop-markers.ts";
import { toldColumns } from "./schema-told.ts";
import { toldFirstColumns } from "./schema-told-first.ts";
import { sessionWorkspaceColumns } from "./workspace-columns.ts";

/**
 * As much of a turn's stored source set as the session runtime knows: its
 * two lists and the overflow mark. The conversations side owns the keys and
 * reads them with `isStoredSourceSet`.
 */
type TurnSourceSet = {
  direct: unknown[];
  inherited: unknown[];
  overflow?: true | undefined;
};

/**
 * Installation settings an owner keeps in the console, one row per key. A
 * row is never deleted, a reset to the default included: an absent row is
 * what lets an upgrade carry the key's old env value in.
 */
export const installationConfig = pgTable("installation_config", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid().primaryKey(),
    claudeSessionId: text("claude_session_id"),
    ownerId: text("owner_id").notNull(),
    // Given at create or rename, else derived from the first message.
    // Null on rows from before it (not backfilled) and when the first
    // message had no text to derive one from.
    title: text(),
    // `derived` (cut from the first message) is the only title a generated
    // one replaces; `user` is one given at create or by rename. The default
    // is `user`: rows from before it, and an API from before it still
    // writing during a rollout, cannot tell the two kinds apart.
    titleSource: text("title_source", {
      enum: ["derived", "user", "generated"],
    })
      .notNull()
      .default("user"),
    // When a person last changed the title, not one given at create. Null if
    // before this column; archiving a routine's session fills it from events.
    titleRenamedAt: timestamp("title_renamed_at", { withTimezone: true }),
    // 'none' marks a session accepted without a repository. A null
    // repository_id alone cannot say that: it already means a row from
    // before the catalog, which no pair matches.
    repositoryMode: text("repository_mode", { enum: ["repository", "none"] })
      .notNull()
      .default("repository"),
    // Null exactly when repository_mode is 'none'.
    repoUrl: text("repo_url"),
    branch: text(),
    status: sessionStatus().notNull().default("queued"),
    admissionState: admissionState("admission_state")
      .notNull()
      .default("active"),
    revision: integer().notNull().default(0),
    leaseEpoch: integer("lease_epoch").notNull().default(0),
    executionGeneration: integer("execution_generation").notNull().default(0),
    authRevision: integer("auth_revision").notNull().default(0),
    executionId: text("execution_id"),
    // The model the session runs: its spec's (`sessions_pin_required`).
    model: text(),
    // The connection declared `billing: none` when the session was accepted.
    // Fixed on the row, not read from each API's catalog.
    unmetered: boolean().notNull().default(false),
    repositoryId: text("repository_id"),
    // The repositories besides its own the session was started with or
    // attached since, narrowing what its release lists. Null on a session that attaches
    // none, and on rows from before an omitted list was stored as empty: the
    // release's list applies whole.
    attachedRepositoryIds: text("attached_repository_ids").array(),
    checkpointRevision: integer("checkpoint_revision"),
    checkpointCommittedAt: timestamp("checkpoint_committed_at", {
      withTimezone: true,
    }),
    // Written once and never overwritten: the pinned image of the session's
    // first reserved launch, and the RuntimeFingerprint of the first
    // checkpoint committed with one. The fingerprint is not taken at
    // reservation: a launch that dies before any checkpoint never ran the
    // combination its image names. Null on rows from before them.
    firstWorkerImage: text("first_worker_image"),
    runtimeEngine: text("runtime_engine"),
    runtimeSdkVersion: text("runtime_sdk_version"),
    runtimeCliVersion: text("runtime_cli_version"),
    runtimeProfileSha256: text("runtime_profile_sha256"),
    // A CheckpointBlockReason that outlives the turn that produced it
    // (durability.ts CHECKPOINT_REASONS); null once a checkpoint commits.
    checkpointPendingReason: text("checkpoint_pending_reason"),
    // Why, as people are told (save-block-row.ts).
    checkpointPendingCause: jsonb("checkpoint_pending_cause").$type<SaveHeld>(),
    // The attempt that reported the reason. A checkpoint clears a blocking
    // reason only when another attempt commits one: the runtime holds a
    // mirror failure for the whole run, so a checkpoint from the same attempt
    // was captured before the failure at best and proves nothing about what
    // came after. Any commit clears an advisory one.
    checkpointPendingAttemptId: text("checkpoint_pending_attempt_id"),
    // The earlier revision the session was last restored from because the
    // pointer's own checkpoint was damaged. While set, the session's state is
    // that revision's, not the pointer's; the next committed checkpoint, or
    // another attempt restoring the pointer, clears it. The attempt column
    // names the attempt that was last handed a restore plan on the current
    // pointer, fallback or not: that attempt is held to the base it was given.
    checkpointFallbackRevision: integer("checkpoint_fallback_revision"),
    checkpointRestoreAttemptId: text("checkpoint_restore_attempt_id"),
    // Set by a start_fresh recovery decision: the last turn that
    // ran before the operator accepted losing its context, and the pointer
    // the session had then. Turns up to the first are no longer a context
    // gap; checkpoints up to the second are retired and never restored,
    // since a new engine session started on top of neither.
    contextResetTurnSequence: integer("context_reset_turn_sequence"),
    contextResetCheckpointRevision: integer(
      "context_reset_checkpoint_revision",
    ),
    // The last turn given up unsaved; the pointer stays (unsaved-leave.ts).
    unsavedTurnSequence: integer("unsaved_turn_sequence"),
    unsavedToldAt: timestamp("unsaved_told_at", { withTimezone: true }),
    // A person asked for a new context on a session that takes work (a
    // restart): the worker bound then is sent away at its next poll for
    // input, and the next claim retires the turns and the pointer as a
    // start_fresh does and clears this.
    contextRestartRequestedAt: timestamp("context_restart_requested_at", {
      withTimezone: true,
    }),
    // The pointer that claim retired: its workspace alone is what a worker
    // brings back where the volume is gone, at every claim until a checkpoint
    // of the new context commits. A lost checkpoint clears it, and so does a
    // start_fresh decision, but for a session whose volume is behind its
    // workspace (workspace_away_attempt_id): that one names the pointer.
    workspaceRestoreRevision: integer("workspace_restore_revision"),
    // The worker's last successful transcript mirror write, as it reported
    // it; only ever moves forward.
    lastTranscriptPersistedAt: timestamp("last_transcript_persisted_at", {
      withTimezone: true,
    }),
    // A stopped session's workspace being reclaimed: set under the
    // session lock before the volume is removed, cleared by the claim id that
    // set it once the removal settles. Resume refuses while it is set, so a
    // resumed session never has its workspace removed underneath it.
    workspaceReclaimId: text("workspace_reclaim_id"),
    workspaceReclaimWorkspaceId: text("workspace_reclaim_workspace_id"),
    workspaceReclaimClaimedAt: timestamp("workspace_reclaim_claimed_at", {
      withTimezone: true,
    }),
    ...sessionWorkspaceColumns,
    // A closed session's workspace is kept until then; reclaim reads only
    // this. Set when a task's rules close it undecided from recovery_required,
    // the one close that sets it, which is how the Slack closing line tells
    // that close apart once archival has moved its events.
    workspaceRetainedUntil: timestamp("workspace_retained_until", {
      withTimezone: true,
    }),
    // When an earlier release set the task aside for its time rules. Nothing
    // writes or reads it any more.
    dormantSince: timestamp("dormant_since", { withTimezone: true }),
    // Set by a checkpoint collection pass that found the session closed for
    // a day with no open push request: nothing it could collect again, so
    // later passes leave it out (settleCollection).
    checkpointCollectionSettledAt: timestamp(
      "checkpoint_collection_settled_at",
      { withTimezone: true },
    ),
    ...beganFromColumns,
    podId: text("pod_id"),
    pinned: boolean().notNull().default(false),
    lastTurnAt: timestamp("last_turn_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Interface track (I0-2). Null on every row from before it: legacy
    // sessions are not backfilled.
    workspaceId: uuid("workspace_id").references(() => workspaces.id),
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdByApiKeyId: uuid("created_by_api_key_id").references(
      () => apiKeys.id,
    ),
    // The surface the creating request came from. Rows from before it got
    // it from their creator columns where those prove it (0158), else null.
    channel: text().$type<SurfaceKind>(),
    // The main conversation a Slack session belongs to: its channel's, or
    // for a DM its person's. Null on a session with no link (a standalone
    // one) and on one whose DM person cannot be found. Rows from before it
    // are filled by fillSessionParents at host start.
    parentConversationId: uuid("parent_conversation_id").references(
      (): AnyPgColumn => conversations.id,
    ),
    takeoverRequiredAt: timestamp("takeover_required_at", {
      withTimezone: true,
    }),
    agentReleaseId: text("agent_release_id").references(
      (): AnyPgColumn => agentReleases.id,
    ),
    // Started by an agent's manager to try a release before publishing it:
    // shared with no one, and every input and answer is judged again against
    // the agent's managers. Fixed at create.
    preview: boolean().notNull().default(false),
    ...toldColumns,
    // The spec this session runs: its release's `spec_source` with the
    // session's own model, and what it derives. The release stays immutable;
    // a model move rewrites these four with `model` in one statement. Same
    // shapes and digests as agent_releases, so verifyReleaseSpec reads both.
    // Null on a session whose release has no verified spec, and on rows from
    // before: the reconciliation counts and repairs them. All null or all set.
    runtimeSpec: jsonb("runtime_spec").$type<Record<string, unknown>>(),
    specSource: jsonb("spec_source").$type<Record<string, unknown>>(),
    specSourceDigest: text("spec_source_digest"),
    specDigest: text("spec_digest"),
    // `platformPromptSchema`, written with the row and never updated: every
    // claim hands it to the worker as it is, since it is part of the
    // checkpoint fingerprint. Null is revision 0, no platform paragraph,
    // which every row from before it is.
    platformPrompt: jsonb("platform_prompt").$type<PlatformPrompt>(),
    // What this session's Messages calls cost, as the egress proxy metered
    // them: each is priced and added once (provider_usage), the
    // engine's calls and a tool's alike. An estimate. Sessions from before
    // it carry the engine's own turn totals up to that point.
    // Compared against SESSION_COST_LIMIT_USD at dispatch.
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    // Every token of those same calls (input, cache writes and reads, output),
    // whatever they cost. The provider_usage triggers add them (a corrected
    // row's again), so every API build counts them. Compared against
    // SESSION_TOKEN_LIMIT wherever cost_usd is compared against its limit.
    providerTokens: bigint("provider_tokens", { mode: "number" })
      .notNull()
      .default(0),
    // provider_tokens when the session was last paused for heavy token use,
    // written as that pause opens, not when it is lifted: a session that
    // counts no cost pauses again once it has used that many more since.
    tokenPauseBase: bigint("token_pause_base", { mode: "number" })
      .notNull()
      .default(0),
    // Whether the last status event the stream carries about input said
    // needs_input. A record of what was published, not a state
    // it flips only in the transaction that writes that status event.
    inputAnnounced: boolean("input_announced").notNull().default(false),
    ...sessionStopMarkerColumns,
    ...sessionRestoreColumns,
    // The worker pool that may run this session. Chosen when the
    // session is created and never changed after: every signal and launch
    // copies it, and a claim only binds a session whose partition is the
    // launch's, so a claim never moves a session to another pool.
    partition: text().notNull().default("default"),
    // Why the session is pausing or paused when the system, not a person,
    // asked: 'awaiting_input' is a park on unanswered requests,
    // 'heavy_token_use' a session that counts no cost using another
    // UNMETERED_PAUSE_EVERY_TOKENS since token_pause_base. Null for a
    // person's pause. A trigger (migration await_park) clears it whenever
    // admission_state leaves pausing and paused, on every write path.
    pauseReason: text("pause_reason"),
    // When the session entered `paused`, the clock of its workspace TTL. A
    // trigger (migration paused_at) sets it on entering and clears it on
    // leaving, on every write path; null means the workspace is kept.
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    // When an active or stopped session was left with no worker, the clock of
    // its workspace TTL. A trigger (migration rested_at) sets it then and
    // clears it while the session has one, on every write path; null on one
    // that came to rest before the column, which goes by updated_at.
    restedAt: timestamp("rested_at", { withTimezone: true }),
    // When its wait on a recovery decision began: the trigger of migration
    // recovery_since keeps it. Null on a wait begun before the column.
    recoverySince: timestamp("recovery_since", { withTimezone: true }),
    // The session's own park and expiry waits, as given at create. Resolved
    // against the installation's values and cap whenever a request is
    // registered; null means none given.
    permissionWaitOverride: jsonb("permission_wait_override"),
    // Whose GitHub policy the session runs on, fixed at create: `release`
    // its pinned release's, `agent` the agent's settings row at every use.
    githubPolicySource: text("github_policy_source")
      .notNull()
      .default("release"),
    // The first turn's usage basis and requester (turns.usage_basis), kept on
    // the session for what later limits read; never changed.
    usageBasis: text("usage_basis"),
    usageTeamId: uuid("usage_team_id"),
    requesterKind: text("requester_kind"),
    requesterId: text("requester_id"),
    // The starter's caller limit and the starts below, taken at the start and
    // each turn boundary (`sessionStartsNow`); changes between only narrow.
    callerLimit: jsonb("caller_limit").$type<unknown>(),
    callerLimitDigest: text("caller_limit_digest"),
    // An `agent` session's GitHub settings (`githubPolicyStartSchema`). Null
    // on a session without one, which reads the row alone.
    githubPolicyStart: jsonb("github_policy_start").$type<unknown>(),
    // The agent's MCP settings as they were when the session started
    // (`mcpStartSchema`); later changes can only narrow them for it. Null
    // on a session started without a settings row, which follows its
    // release's card and pins.
    mcpStart: jsonb("mcp_start").$type<unknown>(),
    // The workspace MCP servers the agent had on, with their tools then
    // (`workspaceMcpStartSchema`). Null when it had none, and on a session
    // that has had no turn boundary since the column, which reaches no
    // workspace server.
    workspaceMcpStart: jsonb("workspace_mcp_start").$type<unknown>(),
    // The agent's run rules and their revision as a session started while
    // run rules applied. Nothing writes or reads it any more; kept with the
    // rows written then.
    engineSettingsStart: jsonb("engine_settings_start").$type<unknown>(),
    extensions: jsonb("extensions").$type<unknown>(),
    // The run configs (`RuntimeConfig[]`, newest first, at most
    // MAX_RESTORE_CONFIGS) the session's checkpoints were made under before
    // it was pinned to another config (`earlierConfigs`). A claim offers them
    // as restore_runtime_configs, so an older checkpoint still hashes to a
    // digest a worker can match. Null while the session ran one config only.
    legacyRuntimeConfigs: jsonb("legacy_runtime_configs").$type<unknown>(),
    // The agent release a turn boundary last could not pin the session to,
    // and why (`ReleaseUnappliedReason`): the session's thread is told once
    // for each such release, and the session keeps running the one it holds.
    // Both null once it is pinned to a release, and on a session never held
    // back. No foreign key, as `attempts.agent_release_id`.
    releaseUnappliedId: text("release_unapplied_id"),
    releaseUnappliedReason: text("release_unapplied_reason"),
    // The people whose personal memory this session has read. Only its owner
    // may share or hand it over, and what it produces carries them as taint.
    personalSubjects: uuid("personal_subjects")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    // A task session's fields (sessions/task-fields.ts), null on every other
    // session and on rows from before them. The request is the server's,
    // written once when the task opens; so are the closing rules, which a
    // standalone session also gets when a task is handed to it and loses
    // when that is taken back. The interpretation is the model's. The closed
    // reason and time are set when the task closes (closing or closed only).
    taskRequest: jsonb("task_request").$type<TaskRequest>(),
    taskInterpretation: jsonb(
      "task_interpretation",
    ).$type<TaskInterpretation>(),
    taskClosing: jsonb("task_closing").$type<TaskClosing>(),
    taskClosedReason: text("task_closed_reason").$type<TaskClosedReason>(),
    taskClosedAt: timestamp("task_closed_at", { withTimezone: true }),
    // Whether a task its rules closed had failed or waited on a recovery
    // decision (sessions/closed-session.ts); null when they did not close it.
    closedUnfinished: boolean("closed_unfinished"),
  },
  (table) => [
    check(
      "sessions_spec_check",
      sql`(${table.runtimeSpec} IS NULL) = (${table.specSource} IS NULL) AND (${table.runtimeSpec} IS NULL) = (${table.specSourceDigest} IS NULL) AND (${table.runtimeSpec} IS NULL) = (${table.specDigest} IS NULL)`,
    ),
    check("sessions_cost_usd_nonneg", sql`${table.costUsd} >= 0`),
    check(
      "sessions_github_policy_source_check",
      sql`${table.githubPolicySource} IN (${sql.raw(sqlList(GITHUB_POLICY_SOURCE_VALUES))})`,
    ),
    check(
      "sessions_pause_reason_check",
      sql`${table.pauseReason} IS NULL OR (${table.pauseReason} IN (${sqlLiterals(PAUSE_REASON_VALUES)}) AND ${table.admissionState} IN ('pausing', 'paused'))`,
    ),
    check(
      "sessions_channel_check",
      sql`${table.channel} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
    check(
      "sessions_title_source_check",
      sql`${table.titleSource} IN ('derived', 'user', 'generated')`,
    ),
    check(
      "sessions_restore_failure_count_check",
      sql`${table.restoreFailureCount} >= 0`,
    ),
    check(
      "sessions_execution_revoked_check",
      sql`(${table.executionRevokedAt} IS NULL) = (${table.executionRevokedReason} IS NULL) AND (${table.executionRevokedBy} IS NULL OR (${table.executionRevokedAt} IS NOT NULL AND ${table.executionRevokedBy} IN ('operator', 'admin')))`,
    ),
    check(
      "sessions_task_closed_reason_check",
      sql`${table.taskClosedReason} IS NULL OR (${table.taskClosedReason} IN (${sqlLiterals(TASK_CLOSED_REASONS)}) AND ${table.admissionState} IN ('closing', 'closed'))`,
    ),
    check(
      "sessions_repository_mode_check",
      sql`(${table.repositoryMode} = 'repository' AND ${table.repoUrl} IS NOT NULL AND ${table.branch} IS NOT NULL) OR (${table.repositoryMode} = 'none' AND ${table.repositoryId} IS NULL AND ${table.repoUrl} IS NULL AND ${table.branch} IS NULL)`,
    ),
    uniqueIndex("sessions_pod_uniq")
      .on(table.podId)
      .where(sql`${table.podId} IS NOT NULL`),
    index("sessions_workspace_idx")
      .on(table.workspaceId)
      .where(sql`${table.workspaceId} IS NOT NULL`),
    // An owner's distinct parent conversations, walked one per probe, and
    // the sessions of one of them: the private channels a read across
    // sessions asks about (privateChannels).
    index("sessions_owner_parent_idx")
      .on(table.ownerId, table.parentConversationId)
      .where(sql`${table.parentConversationId} IS NOT NULL`),
    index("sessions_created_by_user_idx")
      .on(table.createdByUserId)
      .where(sql`${table.createdByUserId} IS NOT NULL`),
    index("sessions_takeover_idx")
      .on(table.workspaceId, table.takeoverRequiredAt)
      .where(sql`${table.takeoverRequiredAt} IS NOT NULL`),
    // An agent's session that worked last: the overview walks back from it to
    // the first its reader may see.
    index("sessions_release_last_active_idx").on(
      table.agentReleaseId,
      sql`(coalesce(${table.lastTurnAt}, ${table.createdAt}))`,
    ),
    // Usage summaries and series pick an installation's sessions by period.
    index("sessions_created_at_idx").on(table.createdAt),
    // A workspace's in-flight sessions, newest first: the running list and
    // the agent cards' tally find these few without reading every session.
    index("sessions_owner_in_flight_idx")
      .on(table.ownerId, table.createdAt, table.id)
      .where(sql`${table.status} IN ('running', 'needs_input')`),
    // A workspace's sessions paused on a person's answer: where the inbox
    // finds a request held past its expiry, which no longer reads as
    // unresolved, without reading every request ever asked.
    index("sessions_owner_awaiting_input_idx")
      .on(table.ownerId)
      .where(
        sql`${table.admissionState} = 'paused' AND ${table.pauseReason} = 'awaiting_input'`,
      ),
    // A session detail's forks; almost every session was forked from none.
    index("sessions_forked_from_idx")
      .on(table.forkedFromSessionId)
      .where(sql`${table.forkedFromSessionId} IS NOT NULL`),
    // The reconciler's sweep for waits that ended with no write.
    index("sessions_input_announced_idx")
      .on(table.id)
      .where(sql`${table.inputAnnounced}`),
    // The sessions a checkpoint collection pass still visits.
    index("sessions_collection_unsettled_idx")
      .on(table.id)
      .where(sql`${table.checkpointCollectionSettledAt} IS NULL`),
    // The reconciler's sweep for statuses the turns do not say
    // (settleStaleStatuses): a session at rest is `idle`, so few are here.
    index("sessions_status_unsettled_idx")
      .on(table.id)
      .where(
        sql`${table.admissionState} = 'active' AND ${table.status} IN ('stopped', 'queued')`,
      ),
    // Lets a later table reference (session_id, owner_id, workspace_id) as
    // one FK. That only pins the row to its session's workspace when the
    // referencing side declares workspace_id NOT NULL (or MATCH FULL): with
    // MATCH SIMPLE a NULL there skips the check. Legacy sessions, whose
    // workspace_id is NULL, are unreachable through such an FK by design.
    unique("sessions_id_owner_workspace_uniq").on(
      table.id,
      table.ownerId,
      table.workspaceId,
    ),
  ],
);

// The one request for a generated title a session gets, made after its first
// turn completed and charged to the attempt that ran it, which the proxy's
// usage report names. Its token is what the egress proxy presents; a row is
// kept once settled, so a session is never asked about twice.
export const sessionTitleRequests = pgTable(
  "session_title_requests",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    tokenHash: bytea("token_hash").notNull(),
    // The session's auth_revision at issue: a revocation since refuses it.
    authRevision: integer("auth_revision").notNull(),
    // The title at issue. One that changed since was renamed, if by an API
    // from before title_source, so it is not replaced.
    issuedTitle: text("issued_title"),
    // The first authorization uses the token up: one request, one exchange.
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("session_title_requests_token_uniq").on(table.tokenHash),
  ],
);

// Retained content the installation holds. A deferred `turns` insert trigger
// (`storage_usage_charge_turn`) charges every input at the commit of the
// transaction that writes it, and refuses the commit when the sum it wrote is
// past the limit the acceptance set (admitInput), so no concurrent acceptance
// can race past STORAGE_LIMIT_BYTES and this row is locked for the commit
// alone. A writer that sets no limit (a platform turn) is charged only.
// One row per scope: today only "installation".
export const storageUsage = pgTable(
  "storage_usage",
  {
    scope: text().primaryKey(),
    bytes: bigint({ mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("storage_usage_bytes_nonneg", sql`${table.bytes} >= 0`)],
);

export const turns = pgTable(
  "turns",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    // Public turn_id: 1-based position within the session, not the global id.
    sequence: integer().notNull(),
    message: text().notNull(),
    // How much of the message, from its start, its person wrote, in UTF-16
    // units; what follows the platform added for the agent. Null where nothing
    // is known to be added, as on turns from before the column.
    ownMessageLength: integer("own_message_length"),
    status: text().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    resultJson: jsonb("result_json"),
    attemptId: text("attempt_id"),
    deliveryStartedAt: timestamp("delivery_started_at", { withTimezone: true }),
    terminalReason: text("terminal_reason"),
    // Written with `failed`: null for any other status, a failure the error
    // table has no code of, and one written before the column.
    errorCode: text("error_code").$type<ErrorCode>(),
    outcomeUnknown: boolean("outcome_unknown").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The human whose input started the turn; null on the api-key path. */
    actorId: uuid("actor_id").references(() => users.id),
    /** The surface the input came from; null on rows from before 0185. */
    channel: text().$type<SurfaceKind>(),
    /** The Slack message the input came from; null off Slack and before 0193. */
    slackMessage: jsonb("slack_message").$type<SlackMessageRef>(),
    /** W3C traceparent of the API request span that queued the turn; null before 0263 or when the request was untraced. */
    traceContext: text("trace_context"),
    /** The IANA zone of the browser the input was sent from; null off the web and when it named none that is known. */
    timeZone: text("time_zone"),
    // Why the person or key that queued the turn could use the agent, and who
    // they were. Null before 0267, for a session without an agent, and for a
    // caller with no workspace. No foreign keys: the row is a record of what
    // held then.
    usageBasis: text("usage_basis"),
    usageTeamId: uuid("usage_team_id"),
    requesterKind: text("requester_kind"),
    // Opaque text, as a principal's ids are elsewhere on the row.
    requesterId: text("requester_id"),
    // The credential the requester came in on (`requesterAuthSchema`),
    // written with the turn and never changed. Null before 0315. A reader
    // takes a shape it cannot parse as no record.
    requesterAuth: jsonb("requester_auth").$type<unknown>(),
    callerChannel: text("caller_channel"),
    callerLimitDigest: text("caller_limit_digest"),
    // What the turn came from (`StoredSourceSet`): Slack places and input
    // ids, never text. Null for none and before 0324.
    sources: jsonb().$type<TurnSourceSet>(),
    // Who wrote what the turn was given beside its requester's own input
    // (`TextAuthor`), and what each was then; [] for nobody else. Null on
    // turns from before the column (post-authors-since.ts).
    textAuthors: jsonb("text_authors").$type<TextAuthor[]>(),
    // How the agent's memory folder reaches this turn (`MEMORY_ACCESS_VALUES`),
    // judged once when the turn is handed out; harvesting reads this, never
    // the worker's word. Null when nothing judged it.
    memoryAccess: text("memory_access"),
    // The memory folders it was handed (`memory_folders`), and the one of them
    // it may write; a record, not keys. Null `memory_folder_ids` beside an
    // access other than `off`: handed the agent's one folder of before.
    memoryFolderIds: uuid("memory_folder_ids").array(),
    memoryWriteFolderId: uuid("memory_write_folder_id"),
    // sha256 of the agent instructions it was handed out under; null: none.
    agentsMdDigest: text("agents_md_digest"),
    ...toldFirstColumns,
    // The turn whose work this one goes on with, by its sequence, at the first
    // of them: what is said now goes where that one was asked. Null for a
    // turn that began work of its own, and on turns from before the column.
    askedSequence: integer("asked_sequence"),
    // The turn, by its sequence, whose input this one's went along with as
    // material (taken-along.ts). Null for a turn that was, or is, its own.
    takenAlongBy: integer("taken_along_by"),
    // When the control plane stored the turn's first answer text, on its own
    // clock (first-reply.ts); written once. Null when no answer came, and on
    // turns from before the column.
    firstReplyAt: timestamp("first_reply_at", { withTimezone: true }),
    // Whose share of the slots the turn counts against, which of its lines it
    // waits in (`queueKeysOf`) and since when. Null before 0456 and from a
    // release not writing them: read as the session's own, chat, created_at.
    queueOwner: text("queue_owner").$type<QueueOwnerKey>(),
    queueSource: text("queue_source").$type<QueueSourceKey>(),
    queueSince: timestamp("queue_since", { withTimezone: true }),
    // The platform's ask that the running turn stop before its next tool
    // (boundary-stop.ts), and when its worker said it will not. A declined
    // ask keeps its time and reason; a turn that ends first just ends.
    boundaryStopRequestedAt: timestamp("boundary_stop_requested_at", {
      withTimezone: true,
    }),
    boundaryStopReason: text(
      "boundary_stop_reason",
    ).$type<BoundaryStopReason>(),
    boundaryStopDeclinedAt: timestamp("boundary_stop_declined_at", {
      withTimezone: true,
    }),
    // turnPersonFlags (queue-keys.ts); where it waits reads sentByPerson only.
    sentByPerson: boolean("sent_by_person").notNull().default(false),
    fromPersonMessage: boolean("from_person_message").notNull().default(false),
    // When the egress authorizer first let a call out to an address the
    // workspace allows while the turn was its attempt's open one, written
    // before that allow is answered (forward-allowed-turn.ts); written once.
    // Null when none was let out, and on turns from before the column.
    forwardAllowedAt: timestamp("forward_allowed_at", { withTimezone: true }),
    // The MCP servers its person was told under it have no account to use
    // (release-follow.ts), with the connection each was told of. Null: none.
    signInAgain: jsonb("sign_in_again").$type<McpAccountTold[]>(),
    // What the agent said its person asked of where new documents go
    // (`DOCUMENT_ASKS`), each once. Null for nothing.
    documentAsks: text("document_asks").array().$type<DocumentAsk[]>(),
    // Kept as what says who called for it, or for work its session began with,
    // is emptied: one of them was not known to be a member. Null otherwise.
    callerUnknown: boolean("caller_unknown"),
  },
  (table) => [
    check(
      "turns_boundary_stop_check",
      sql`(${table.boundaryStopRequestedAt} IS NULL) = (${table.boundaryStopReason} IS NULL) AND (${table.boundaryStopReason} IS NULL OR ${table.boundaryStopReason} IN (${sqlLiterals(BOUNDARY_STOP_REASON_VALUES)})) AND (${table.boundaryStopDeclinedAt} IS NULL OR ${table.boundaryStopRequestedAt} IS NOT NULL)`,
    ),
    index("turns_queued_owner_idx")
      .on(table.queueOwner)
      .where(sql`${table.status} = 'queued'`),
    check(
      "turns_memory_access_check",
      sql`${table.memoryAccess} IN (${sqlLiterals(MEMORY_ACCESS_VALUES)})`,
    ),
    // Which turns a delete mark's place is in, direct or inherited.
    index("turns_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
    uniqueIndex("turns_session_sequence_uniq").on(
      table.sessionId,
      table.sequence,
    ),
    // The turn an attempt was handed last, which every egress check reads.
    index("turns_attempt_sequence_idx")
      .on(table.attemptId, table.sequence)
      .where(sql`${table.attemptId} IS NOT NULL`),
    // What a turn took along, read for every turn counted with another.
    index("turns_taken_along_idx")
      .on(table.sessionId, table.takenAlongBy)
      .where(sql`${table.takenAlongBy} IS NOT NULL`),
    // The few turns not yet settled, which the metrics and installation
    // usage count by status; outcome_unknown waits on an operator.
    index("turns_unsettled_status_idx")
      .on(table.status)
      .where(
        sql`${table.status} IN ('queued', 'running', 'needs_input', 'outcome_unknown')`,
      ),
    // The home timeline's window over ended turns.
    index("turns_ended_at_idx")
      .on(table.endedAt)
      .where(sql`${table.endedAt} IS NOT NULL`),
    check(
      "turns_channel_check",
      sql`${table.channel} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
    check(
      "turns_prepend_skip_reason_check",
      sql`${table.prependSkipReason} IS NULL OR (${table.prependedTurn} IS NOT NULL AND ${table.prependSkipReason} IN (${sql.raw(sqlList(PREPEND_SKIP_REASONS))}))`,
    ),
  ],
);

// What a session made, written by the server only. A pull request's branches
// are its metadata's `head` and `base`; the first versions kept its URL alone,
// so a row from then may have neither.
export const sessionOutcomes = pgTable(
  "session_outcomes",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references((): AnyPgColumn => sessions.id),
    agentReleaseId: text("agent_release_id"),
    // Copied from the release when written, so a sum never joins releases.
    agentId: uuid("agent_id"),
    type: text()
      .$type<SessionOutcomeType | typeof UNREAD_PULL_REQUEST>()
      .notNull(),
    url: text().notNull(),
    repositoryId: text("repository_id"),
    externalId: text("external_id"),
    state: text().$type<SessionOutcome["state"]>().notNull(),
    stateChangedAt: timestamp("state_changed_at", {
      withTimezone: true,
    }).notNull(),
    mergedAt: timestamp("merged_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // When GitHub last answered; a claim leaves it alone.
    stateCheckedAt: timestamp("state_checked_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    checkError: text("check_error").$type<SessionOutcomeCheckError>(),
    metadata: jsonb()
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    // A merged pull request's files by what it did to each, read once at the
    // merge; null when unread: merged before they were kept, or not listed whole.
    filesAdded: integer("files_added"),
    filesModified: integer("files_modified"),
    filesRemoved: integer("files_removed"),
    receiptId: uuid("receipt_id").references((): AnyPgColumn => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("session_outcomes_session_type_url_key").on(
      table.sessionId,
      table.type,
      table.url,
    ),
    index("session_outcomes_refresh_idx")
      .on(table.stateCheckedAt)
      .where(
        sql`${isPullRequestRow(table.type)} AND ${table.state} <> 'merged'`,
      ),
    // Which sessions opened a pull request GitHub sent an event of.
    index("session_outcomes_pull_request_idx")
      .on(table.repositoryId, table.externalId)
      .where(isPullRequestRow(table.type)),
    check(
      "session_outcomes_type_check",
      sql`${table.type} IN (${sql.raw(sqlList([...SESSION_OUTCOME_TYPE_VALUES, UNREAD_PULL_REQUEST]))})`,
    ),
    check(
      "session_outcomes_pull_request_state_check",
      sql`${table.type} <> 'github_pull_request' OR ${table.state} IN (${sql.raw(sqlList(GITHUB_PULL_REQUEST_OUTCOME_STATE_VALUES))})`,
    ),
    check(
      "session_outcomes_review_state_check",
      sql`${table.type} <> 'github_review' OR ${table.state} IN (${sql.raw(sqlList(GITHUB_REVIEW_OUTCOME_STATE_VALUES))})`,
    ),
    check(
      "session_outcomes_check_error_check",
      sql`${table.checkError} IS NULL OR ${table.checkError} IN (${sql.raw(sqlList(SESSION_OUTCOME_CHECK_ERROR_VALUES))})`,
    ),
    check(
      "session_outcomes_lease_check",
      sql`(${table.leaseToken} IS NULL) = (${table.leaseExpiresAt} IS NULL)`,
    ),
  ],
);

export const events = pgTable(
  "events",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    type: text().notNull(),
    payload: jsonb().notNull(),
    // The engine-neutral fields the control plane derived from payload,
    // kept apart so payload stays what the worker sent (a resend is compared
    // against it). Null until derived; read merged under payload's own keys.
    neutral: jsonb(),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    attemptId: text("attempt_id"),
    sourceSequence: integer("source_sequence"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("events_session_id_idx").on(table.sessionId, table.id),
    uniqueIndex("events_attempt_sequence_uniq")
      .on(table.sessionId, table.attemptId, table.sourceSequence)
      .where(sql`${table.attemptId} IS NOT NULL`),
    // The ends of what an engine said on its own after a turn: few per
    // session, each owed one follow-up post (afterTurnReplies).
    index("events_after_turn_result_idx")
      .on(table.sessionId, table.id)
      .where(
        sql`${table.type} = 'result' AND (${table.neutral} ->> 'after_turn') IS NOT NULL`,
      ),
    // The wakeup notices a worker writes, a few per attempt, which every
    // session list reads (session-wakeups.ts, whose filter must match).
    index("events_wakeup_idx")
      .on(table.sessionId, table.attemptId, table.id)
      .where(
        sql`${table.type} = 'system' AND (${table.payload} ->> 'subtype') IN ('wakeup_set', 'wakeup_dropped', 'wakeup_fired')`,
      ),
  ],
);

/**
 * One archived chunk of a session's events: the rows with ids from
 * `from_id` through `through_id` now live only in the checkpoint bucket
 * object at `object_key`, version `version_id`, held, as one JSON line per row
 * with the events columns as stored (session-event-archives.ts). A session's
 * chunks never overlap and every event row left for it is past the last one.
 */
export const sessionEventArchives = pgTable(
  "session_event_archives",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    fromId: bigint("from_id", { mode: "number" }).notNull(),
    throughId: bigint("through_id", { mode: "number" }).notNull(),
    objectKey: text("object_key").notNull(),
    versionId: text("version_id").notNull(),
    // Of the gzip object as stored.
    sha256: text().notNull(),
    eventCount: integer("event_count").notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    // The chunk's last row, for readers that took them from the newest event.
    lastCreatedAt: timestamp("last_created_at", {
      withTimezone: true,
    }).notNull(),
    lastOccurredAt: timestamp("last_occurred_at", {
      withTimezone: true,
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.fromId] }),
    check(
      "session_event_archives_range_check",
      sql`${table.fromId} <= ${table.throughId} AND ${table.eventCount} > 0`,
    ),
  ],
);

/**
 * One row per tool call, projected from the tool_use and tool_result events by
 * the reconciler (`projectToolCalls`), paired as the run tree pairs them. A
 * read of the usage API never parses events. No foreign keys: a key on
 * session_id would take KEY SHARE on the session row, which a worker append
 * holds FOR UPDATE, so each projection batch and the appends of its sessions
 * would wait on each other. Nothing deletes sessions; event rows leave only
 * once archived, their content kept in the object a `session_event_archives`
 * row names.
 */
export const toolCalls = pgTable(
  "tool_calls",
  {
    useEventId: bigint("use_event_id", { mode: "number" }).notNull(),
    // The tool_use block's place in its event's content.
    ord: integer().notNull(),
    sessionId: uuid("session_id").notNull(),
    // attempt_id, '' for none: a null attempt pairs with null.
    attemptKey: text("attempt_key").notNull(),
    // null when the block's id is no string: such a call pairs with nothing.
    toolUseId: text("tool_use_id"),
    name: text().notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    // used_at, else created_at: when the call shows as made.
    at: timestamp({ withTimezone: true }).notNull(),
    // The tool_use event's created_at, which the period cuts on.
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    resultEventId: bigint("result_event_id", { mode: "number" }),
    resultAt: timestamp("result_at", { withTimezone: true }),
    outcome: text().notNull().default("unknown"),
    // Both times known only; a result stamped before its call is 0.
    ms: bigint({ mode: "number" }),
  },
  (table) => [
    primaryKey({ columns: [table.useEventId, table.ord] }),
    check(
      "tool_calls_outcome_check",
      sql`${table.outcome} IN (${sqlLiterals(USAGE_TOOL_CALL_OUTCOME_VALUES)})`,
    ),
    check("tool_calls_ms_check", sql`${table.ms} >= 0`),
    // tool_use id before attempt, so a denied permission request, which may
    // have been answered under another attempt, finds its call by the pair.
    uniqueIndex("tool_calls_session_tool_use_uniq")
      .on(table.sessionId, table.toolUseId, table.attemptKey)
      .where(sql`${table.toolUseId} IS NOT NULL`),
    index("tool_calls_recent_idx").on(
      table.name,
      table.at.desc(),
      table.useEventId.desc(),
      table.ord.desc(),
    ),
    index("tool_calls_slowest_idx").on(
      table.name,
      table.ms.desc().nullsLast(),
      table.useEventId.desc(),
      table.ord.desc(),
    ),
    index("tool_calls_created_at_idx").on(table.createdAt),
    // A scope with few sessions reads its calls from them; the name-led
    // indexes above would walk every call of the tool in the period.
    index("tool_calls_session_name_idx").on(table.sessionId, table.name),
  ],
);

/**
 * A tool's description as a session's engine declared it at init, projected
 * with tool_calls. Only MCP tools have one; the adapter has already redacted it
 * and cut it to one line. A usage read takes the newest one among the sessions
 * it may see, so a description never crosses into a scope whose sessions did
 * not declare it.
 */
export const toolDescriptions = pgTable(
  "tool_descriptions",
  {
    sessionId: uuid("session_id").notNull(),
    name: text().notNull(),
    description: text().notNull(),
    // The init event's id: of two inits in a session the later one wins.
    eventId: bigint("event_id", { mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.name] }),
    check(
      "tool_descriptions_description_check",
      sql`char_length(${table.description}) BETWEEN 1 AND 200`,
    ),
    // Without event_id, which every newer init moves: an update then leaves
    // the index alone.
    index("tool_descriptions_by_name_idx").on(table.name),
  ],
);

/**
 * How far `projectToolCalls` has read events: every event with an id at or
 * below `applied_through` is in tool_calls. One row.
 */
export const toolCallProgress = pgTable(
  "tool_call_progress",
  {
    id: integer().primaryKey(),
    appliedThrough: bigint("applied_through", { mode: "number" })
      .notNull()
      .default(0),
    // The batch size a statement timeout cut it down to, kept across passes;
    // null is the reconciler's configured size.
    batchSize: integer("batch_size"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("tool_call_progress_one_row", sql`${table.id} = 1`)],
);

/**
 * How far `fillNeutralFields` has read events: every event at or below
 * `filled_through` carries the engine-neutral fields its session's codec
 * gives it, where one could be told. `history_through` is the newest event
 * stored before the control plane wrote those fields itself; until the fill
 * passes it, `projectToolCalls` reads no further than the fill. Once
 * everything is filled, `finishNeutralFill` puts `filled_through` past every
 * id. One row.
 */
export const neutralFieldProgress = pgTable(
  "neutral_field_progress",
  {
    id: integer().primaryKey(),
    filledThrough: bigint("filled_through", { mode: "number" })
      .notNull()
      .default(0),
    historyThrough: bigint("history_through", { mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("neutral_field_progress_one_row", sql`${table.id} = 1`)],
);

/**
 * tool_calls summed per UTC day of created_at and tool name, once for each
 * scope a usage read can ask for, so a read touches days × tools rows
 * whatever the volume. A session's calls count under scope_key '' (the
 * installation) and `user:<user_id>:<owner_id>`
 * for whoever started it, each once with agent_key '' and once more with its
 * agent's id. `hist` counts timed calls per duration bucket
 * (`tool_ms_bucket`), the only way to a median across rows.
 */
export const toolCallDays = pgTable(
  "tool_call_days",
  {
    scopeKey: text("scope_key").notNull(),
    agentKey: text("agent_key").notNull(),
    day: date({ mode: "string" }).notNull(),
    name: text().notNull(),
    calls: integer().notNull(),
    failed: integer().notNull(),
    timed: integer().notNull(),
    totalMs: bigint("total_ms", { mode: "number" }).notNull(),
    // Never lowered when an earlier result replaces a call's time.
    maxMs: bigint("max_ms", { mode: "number" }).notNull(),
    hist: integer().array().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.scopeKey, table.agentKey, table.day, table.name],
    }),
    check(
      "tool_call_days_hist_check",
      sql`array_length(${table.hist}, 1) = 161`,
    ),
  ],
);

/**
 * tool_calls counted per name and stored outcome by its insert, update,
 * delete and truncate triggers (migration session_data_rollups), so the
 * platform metrics read a row per pair instead of every call. `first_at` is
 * the earliest created_at that entered the row; the least over a name's rows
 * is the name's first call. A denied call still counts under its stored
 * outcome here: the metrics read moves it to `denied`.
 */
export const toolCallOutcomes = pgTable(
  "tool_call_outcomes",
  {
    name: text().notNull(),
    outcome: text().notNull(),
    calls: bigint({ mode: "number" }).notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.name, table.outcome] })],
);

export const queueMessages = pgTable(
  "queue_messages",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    kind: text().notNull(),
    payload: jsonb().notNull(),
    visibleAt: timestamp("visible_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    claimedBy: text("claimed_by"),
    claimToken: uuid("claim_token"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("queue_messages_pick_idx")
      .on(table.sessionId, table.id)
      .where(sql`${table.claimedBy} IS NULL`),
    // nextInput polls for a session's head every few hundred milliseconds and
    // looks at claimed rows too, which the partial index above cannot serve.
    index("queue_messages_head_idx").on(table.sessionId, table.kind, table.id),
  ],
);

export const unassignedSessions = pgTable("unassigned_sessions", {
  sessionId: uuid("session_id")
    .primaryKey()
    .references(() => sessions.id),
  signaledAt: timestamp("signaled_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  partition: text().notNull().default("default"),
});

export const receipts = pgTable(
  "receipts",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    operation: text().notNull(),
    targetRef: jsonb("target_ref").notNull(),
    status: receiptStatus().notNull().default("accepted"),
    result: jsonb(),
    error: jsonb(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** `receiptActorSchema`: principal plus the human behind it. */
    actor: jsonb(),
    requestId: text("request_id"),
  },
  (table) => [
    index("receipts_owner_created_at_idx").on(table.ownerId, table.createdAt),
    index("receipts_request_idx").on(table.requestId),
    // A session's receipts and a turn's own, open or ended: both are named in
    // target_ref alone.
    index("receipts_target_turn_idx").on(
      sql`(${table.targetRef} ->> 'session_id')`,
      sql`(${table.targetRef} ->> 'turn_id')`,
    ),
    ...receiptOperationIndexes(table),
    // The terminate deadline sweep runs every scheduler and reconciler pass
    // and must not read the whole receipt history to find the few open ones.
    // An execution revocation is swept the same way.
    index("receipts_open_terminate_idx")
      .on(table.createdAt)
      .where(
        sql`${table.operation} IN (${sqlLiterals(KILL_RECEIPT_OPERATIONS)}) AND ${table.status} = 'accepted'`,
      ),
  ],
);

export const toolCallAudits = pgTable(
  "tool_call_audits",
  {
    id: uuid().primaryKey().defaultRandom(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    workspaceId: uuid("workspace_id"),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    turnId: bigint("turn_id", { mode: "number" }).notNull(),
    attemptId: text("attempt_id").notNull(),
    callKey: text("call_key").notNull(),
    phase: text().notNull(),
    toolUseId: text("tool_use_id"),
    parentToolUseId: text("parent_tool_use_id"),
    toolName: text("tool_name").notNull(),
    mcpServer: text("mcp_server"),
    inputSha256: text("input_sha256"),
    inputBytes: integer("input_bytes"),
    decision: text().notNull(),
    basis: text().notNull(),
    agentId: uuid("agent_id"),
    agentReleaseId: text("agent_release_id"),
    actorUserId: uuid("actor_user_id"),
    principalKind: text("principal_kind"),
    principalId: text("principal_id"),
    // The running turn's requester (turns.requester_kind/id). Null on rows
    // from before it was recorded.
    requesterKind: text("requester_kind"),
    requesterId: text("requester_id"),
    surface: text().$type<SurfaceKind>(),
    pendingRequestId: text("pending_request_id"),
    answeredBy: jsonb("answered_by"),
    answerSurface: text("answer_surface").$type<SurfaceKind>(),
    answerDecisionId: uuid("answer_decision_id"),
    source: text().notNull(),
    recordVersion: integer("record_version").notNull(),
  },
  (table) => [
    uniqueIndex("tool_call_audits_call_idx").on(
      table.sessionId,
      table.attemptId,
      table.turnId,
      table.callKey,
      table.phase,
    ),
    uniqueIndex("tool_call_audits_approval_once_idx")
      .on(table.pendingRequestId)
      .where(sql`${table.phase} = 'decided' AND ${table.basis} = 'approval'`),
    index("tool_call_audits_at_idx").on(table.at),
    check(
      "tool_call_audits_phase_check",
      sql`${table.phase} IN (${sqlLiterals(TOOL_AUDIT_PHASE_VALUES)})`,
    ),
    check(
      "tool_call_audits_decision_check",
      sql`${table.decision} IN (${sqlLiterals(TOOL_AUDIT_DECISION_VALUES)})`,
    ),
    check(
      "tool_call_audits_phase_decision_check",
      sql`(${table.phase} = 'asked') = (${table.decision} = 'require_approval')`,
    ),
    check(
      "tool_call_audits_source_check",
      sql`${table.source} IN (${sqlLiterals(TOOL_AUDIT_SOURCE_VALUES)})`,
    ),
    check(
      "tool_call_audits_principal_check",
      sql`(${table.principalKind} IS NULL) = (${table.principalId} IS NULL)`,
    ),
    check(
      "tool_call_audits_input_check",
      sql`(${table.inputSha256} IS NULL) = (${table.inputBytes} IS NULL)`,
    ),
    check(
      "tool_call_audits_surface_check",
      sql`${table.surface} IS NULL OR ${table.surface} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    principal: text().notNull(),
    operation: text().notNull(),
    resource: text().notNull(),
    key: text().notNull(),
    payloadHash: text("payload_hash").notNull(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.principal, table.operation, table.resource, table.key],
    }),
  ],
);

export const pendingRequests = pgTable(
  "pending_requests",
  {
    requestId: text("request_id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    turnId: bigint("turn_id", { mode: "number" })
      .notNull()
      .references(() => turns.id),
    attemptId: text("attempt_id").notNull(),
    kind: text().notNull(),
    payload: jsonb().notNull(),
    inputHash: text("input_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Closed to clients: answered, given up on by the worker, or invalidated
    // with its attempt. The worker's own acknowledgement is `settled_at`.
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    answer: jsonb(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    // Per session, allocated under the session row lock, so commit order is
    // sequence order and the worker's answers_after cursor never skips one.
    answerSequence: integer("answer_sequence"),
    answerReceiptId: uuid("answer_receipt_id").references(() => receipts.id),
    // Who answered, where, and the session.approve decision that let them:
    // the answer receipt's actor shape, so a key with no person is still
    // named. No FK on the decision: audit retention prunes authz_decisions
    // and the approval row outlives it. Null on rows answered before 0137.
    answeredBy: jsonb("answered_by"),
    // Who that person was to the workspace then. Null on an answer from
    // before it was kept.
    answeredByKind: text("answered_by_kind").$type<PersonKind>(),
    answerSurface: text("answer_surface"),
    answerDecisionId: uuid("answer_decision_id"),
    // The authorization subject of whoever allowed this request for the
    // session, judged again before each later call the allow covers. Null
    // for every other answer, and for allows given before the column, which then
    // cover nothing.
    sessionAllowSubject: jsonb("session_allow_subject"),
    // The authorization subject of whoever allowed this permission request,
    // for the session or not. A parked allow's grant is judged again on it
    // before the call it allows runs. Null for a deny or a question, and for
    // allows given before the column, whose grants then allow nothing: the
    // call is asked again.
    allowSubject: jsonb("allow_subject"),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    // answered | expired | cancelled from the worker; lost when the
    // execution went away before it said.
    settledOutcome: text("settled_outcome"),
    // Why the worker cancelled it (park | shutdown | interrupt | refused),
    // and what its run said of a delivered answer (applied | stale |
    // unknown). Null from a worker older than them and where it did not say.
    settledReason: text("settled_reason"),
    settledAnswerResult: text("settled_answer_result"),
    // Set when the worker handed the `question` event to the gateway
    // a replay must carry the same pair. Null for a worker that
    // publishes the event itself.
    toolUseId: text("tool_use_id"),
    tool: text(),
    // When the worker should park the turn on this request. Null on rows
    // from before it and for a wait that never parks.
    parkAt: timestamp("park_at", { withTimezone: true }),
    // The expiry the row takes when its turn parks, in place of the live one
    // in expires_at. Null for a wait without a park time.
    parkedExpiresAt: timestamp("parked_expires_at", { withTimezone: true }),
    // Written by the transaction that finalizes the parked turn with its
    // checkpoint. From then the row stays answerable whatever happens to
    // the attempt that asked, until it is answered, expires or is closed.
    parkedAt: timestamp("parked_at", { withTimezone: true }),
    // When pendingControl first handed the answer to a worker. An answer
    // with none never reached an engine.
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    // The approval-wait checkpoint taken while the engine waited on this
    // row; a later one of the same turn takes over every row still waiting.
    checkpointRef: text("checkpoint_ref").references(
      () => approvalCheckpoints.manifestRef,
    ),
  },
  (table) => [
    index("pending_requests_unresolved_session_idx")
      .on(table.sessionId)
      .where(sql`${table.resolvedAt} IS NULL`),
    index("pending_requests_park_due")
      .on(table.parkAt)
      .where(
        sql`${table.parkedAt} IS NULL AND ${table.resolvedAt} IS NULL AND ${table.parkAt} IS NOT NULL`,
      ),
    uniqueIndex("pending_requests_session_answer_sequence_idx").on(
      table.sessionId,
      table.answerSequence,
    ),
    // What pendingControl hands out: answered, not yet acknowledged.
    index("pending_requests_undelivered_attempt_idx")
      .on(table.attemptId, table.answerSequence)
      .where(
        sql`${table.answeredAt} IS NOT NULL AND ${table.settledAt} IS NULL`,
      ),
    // The calls the platform metrics count as denied.
    index("pending_requests_denied_tool_use_idx")
      .on(table.sessionId, table.toolUseId)
      .where(
        sql`${table.kind} = 'permission' AND (${table.answer} ->> 'decision') = 'deny' AND ${table.toolUseId} IS NOT NULL`,
      ),
    // The home timeline's window over asked inputs.
    index("pending_requests_created_at_idx").on(table.createdAt),
    check(
      "pending_requests_answer_surface_check",
      sql`${table.answerSurface} IN (${sqlLiterals(SURFACE_KIND_VALUES)})`,
    ),
    check(
      "pending_requests_approval_check",
      sql`(${table.answerSurface} IS NULL) = (${table.answerDecisionId} IS NULL) AND (${table.answerSurface} IS NULL OR ${table.answeredAt} IS NOT NULL) AND (${table.answeredBy} IS NULL OR ${table.answerSurface} IS NOT NULL)`,
    ),
  ],
);

// A checkpoint captured while a turn waited on a person, committed with the
// request it covers. It reaches the session pointer only when the execution
// goes with that wait intact (confirmExecutionGoneAtomic); otherwise the turn's
// own checkpoint takes its revision and garbage collection removes its objects.
export const approvalCheckpoints = pgTable("approval_checkpoints", {
  manifestRef: text("manifest_ref").primaryKey(),
  sessionId: uuid("session_id")
    .notNull()
    .references(() => sessions.id),
  revision: integer().notNull(),
  manifestSha256: text("manifest_sha256").notNull(),
  manifestVersion: text("manifest_version"),
  versionsHeld: boolean("versions_held").notNull(),
  transcriptBytes: bigint("transcript_bytes", { mode: "number" }),
  remoteBaseCommit: text("remote_base_commit"),
  remoteBaseAttached: text("remote_base_attached").array(),
  runtimeEngine: text("runtime_engine"),
  runtimeSdkVersion: text("runtime_sdk_version"),
  runtimeCliVersion: text("runtime_cli_version"),
  runtimeProfileSha256: text("runtime_profile_sha256"),
  attemptId: text("attempt_id")
    .notNull()
    .references(() => attempts.id),
  turnId: bigint("turn_id", { mode: "number" })
    .notNull()
    .references(() => turns.id),
  // The last answer sequence the worker had applied when it captured.
  answersThrough: integer("answers_through").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  // A tool was admitted after the capture.
  invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  promotedAt: timestamp("promoted_at", { withTimezone: true }),
});

// An invalidation that came before the registration carrying its checkpoint
// committed: that registration still may, and must find it void. Keyed by the
// attempt too: another attempt naming the same ref voids nothing of this one's.
export const approvalCheckpointVoids = pgTable(
  "approval_checkpoint_voids",
  {
    manifestRef: text("manifest_ref").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    voidedAt: timestamp("voided_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.manifestRef, table.sessionId, table.attemptId],
    }),
  ],
);

// An answer to a parked permission request, to be spent once by the turn
// that resumes it. The tool, input hash and who answered stay on the
// request row; copying them here would let the two disagree.
export const permissionGrants = pgTable(
  "permission_grants",
  {
    requestId: text("request_id")
      .primaryKey()
      .references(() => pendingRequests.requestId, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    turnId: bigint("turn_id", { mode: "number" })
      .notNull()
      .references(() => turns.id),
    // The attempt whose claim last carried it; null until one has.
    attemptId: text("attempt_id").references(() => attempts.id),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [index("permission_grants_session_idx").on(table.sessionId)],
);

// The turn that carries a parked one on with its answers, delivered ahead of
// the session's other queued turns. Its own table, so turns rows stay as
// narrow as the plans over them were tuned for.
export const turnContinuations = pgTable("turn_continuations", {
  turnId: bigint("turn_id", { mode: "number" })
    .primaryKey()
    .references(() => turns.id, { onDelete: "cascade" }),
  parkedTurnId: bigint("parked_turn_id", { mode: "number" })
    .notNull()
    .unique()
    .references(() => turns.id, { onDelete: "cascade" }),
});
