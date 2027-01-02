import {
  type BuiltinToolPermissions,
  CHECKPOINT_CHANGE_FILES_MAX,
  CHECKPOINT_CHANGE_PATH_MAX,
  EGRESS_ACCESS_ROUTES,
  EGRESS_CONNECTION_DENIAL_REASONS,
  EGRESS_DENIAL_HINTS,
  EGRESS_DENIAL_REASONS,
  EGRESS_PURPOSE_VALUES,
  type EgressAccessRoute,
  type EgressConnectionDenialReason,
  type EgressDenialHint,
  type EgressDenialReason,
  ENDED_ATTEMPT_STATES,
  EXECUTION_SEATS_BASIS_VALUES,
  type ExecutionSeatsBasis,
  type ImagePackages,
  WERFT_CONFIG_MOMENTS,
  type WerftConfigMoment,
} from "@werft-ai/contracts";
import type {
  QueueOwnerKey,
  QueueSourceKey,
} from "@werft-ai/contracts/queue-keys";
import type { PricedBy, StoredModelBilling } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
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
  agents,
  checkpoints,
  launchPlans,
  type SettingsCredentialSource,
  users,
  workspaces,
} from "../schema.ts";
import { bytea, retireColumns } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { receipts, sessions, turns } from "./schema.ts";

// Metadata only. Neither commands, variable values nor tool output belong in the history.
export const sessionRepositoryCommands = pgTable(
  "session_repository_commands",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    repositoryId: text("repository_id").notNull(),
    turnId: bigint("turn_id", { mode: "number" })
      .notNull()
      .references(() => turns.id),
    attemptId: text("attempt_id").notNull(),
    moment: text().$type<WerftConfigMoment>().notNull(),
    configCommit: text("config_commit").notNull(),
    configHash: text("config_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    canReport: boolean("can_report").notNull().default(false),
    outcome: text().$type<
      "succeeded" | "refused" | "command_failed" | "no_result"
    >(),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    // The agent's own words on a refusal, masked before it is stored.
    reason: text(),
  },
  (table) => [
    primaryKey({
      name: "session_repository_commands_pk",
      columns: [table.sessionId, table.repositoryId, table.turnId],
    }),
    check(
      "session_repository_commands_moment_check",
      sql`${table.moment} IN (${sqlLiterals(WERFT_CONFIG_MOMENTS)})`,
    ),
    check(
      "session_repository_commands_outcome_check",
      sql`(${table.outcome} IS NULL) = (${table.reportedAt} IS NULL) AND ${table.outcome} IN ('succeeded','refused','command_failed','no_result')`,
    ),
  ],
);

// A repository the session's agent attached mid-session, one row per repository: a
// second call reads the row instead of attaching again. `pending` until a
// worker of the session reports the fetch; a failed one goes back to
// `pending` when asked again, with a new receipt.
export const sessionRepositoryAttachments = pgTable(
  "session_repository_attachments",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    repositoryId: text("repository_id").notNull(),
    // The attempt whose agent asked last.
    attemptId: text("attempt_id").notNull(),
    branch: text().notNull(),
    status: text().notNull(),
    gitCommit: text("git_commit"),
    failure: text(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.repositoryId] }),
    check(
      "session_repository_attachments_status_check",
      sql`${table.status} IN ('pending','attached','failed')`,
    ),
    check(
      "session_repository_attachments_settled_check",
      sql`(${table.status} = 'attached') = (${table.gitCommit} IS NOT NULL) AND (${table.status} = 'failed') = (${table.failure} IS NOT NULL) AND (${table.status} = 'pending') = (${table.settledAt} IS NULL)`,
    ),
    index("session_repository_attachments_pending_idx")
      .on(table.sessionId)
      .where(sql`${table.status} = 'pending'`),
  ],
);

// The commit a session first fetched each attached repository at, written
// once and never moved: every later fetch of that repository in the session,
// a resume's included, takes this commit rather than the branch tip. Once a
// worker cannot fetch it again (`restore_failed_at`), the repository is not
// handed out until the agent attaches it anew, which drops this row, unless
// the session's checkpoint needs it: a worker then asks for it again, and what
// it fetched takes the row over.
export const sessionRepositoryPins = pgTable(
  "session_repository_pins",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    repositoryId: text("repository_id").notNull(),
    gitCommit: text("git_commit").notNull(),
    pinnedAt: timestamp("pinned_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    restoreFailedAt: timestamp("restore_failed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.repositoryId] }),
    check(
      "session_repository_pins_commit_check",
      sql`${table.gitCommit} ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'`,
    ),
  ],
);

// A control request the worker has to act on, kept apart from the input FIFO.
// An interrupt names its turn and the attempt that turn is bound to — a running
// turn never moves to another attempt — and stays unsettled until that turn
// reaches a terminal, which settles the receipt in the same transaction.
export const controlIntents = pgTable(
  "control_intents",
  {
    id: uuid().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    kind: text().notNull(),
    targetTurnId: bigint("target_turn_id", { mode: "number" }).references(
      () => turns.id,
    ),
    attemptId: text("attempt_id"),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => receipts.id),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    // Only interrupt rows are ever written. A pause travels as the session's
    // `pausing` admission state and a terminate as executions.desired_state;
    // the two stay allowed only because narrowing the CHECK would cost a
    // migration for no row that exists.
    check(
      "control_intents_kind_check",
      sql`${table.kind} IN ('interrupt', 'pause', 'terminate')`,
    ),
    check(
      "control_intents_interrupt_target_check",
      sql`${table.kind} <> 'interrupt' OR (${table.targetTurnId} IS NOT NULL AND ${table.attemptId} IS NOT NULL)`,
    ),
    uniqueIndex("control_intents_receipt_uniq").on(table.receiptId),
    // Whether a person asked a turn to stop, settled or not: the egress check.
    index("control_intents_interrupt_turn_idx")
      .on(table.targetTurnId)
      .where(sql`${table.kind} = 'interrupt'`),
    // What pendingControl hands the attempt, and what a turn's terminal settles.
    index("control_intents_open_attempt_idx")
      .on(table.attemptId, table.issuedAt)
      .where(sql`${table.settledAt} IS NULL`),
    index("control_intents_open_turn_idx")
      .on(table.targetTurnId)
      .where(sql`${table.settledAt} IS NULL`),
  ],
);

// Every output object a committed revision's manifest names, the ones it
// inherited included, so the bytes still kept are the distinct keys of the
// revisions garbage collection has not released.
export const checkpointOutputs = pgTable(
  "checkpoint_outputs",
  {
    sessionId: uuid("session_id").notNull(),
    revision: integer().notNull(),
    objectKey: text("object_key").notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.sessionId, table.revision, table.objectKey],
    }),
    foreignKey({
      name: "checkpoint_outputs_checkpoint_fk",
      columns: [table.sessionId, table.revision],
      foreignColumns: [checkpoints.sessionId, checkpoints.revision],
    }),
    check("checkpoint_outputs_bytes_nonneg", sql`${table.bytes} >= 0`),
  ],
);

// When an output object may be deleted: a row per path it was collected at
// while its workspace had a period for outputs (output-expiry.ts). An object
// with no row is never deleted for its age.
export const checkpointOutputExpiries = pgTable(
  "checkpoint_output_expiries",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    objectKey: text("object_key").notNull(),
    // A path itself may be longer than an index row takes.
    pathSha256: text("path_sha256").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Set before the object is deleted, and after which it is not given back.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Set once the object is gone from the store.
    purgedAt: timestamp("purged_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      columns: [table.sessionId, table.objectKey, table.pathSha256],
    }),
    index("checkpoint_output_expiries_due_idx")
      .on(table.expiresAt, table.sessionId)
      .where(sql`${table.purgedAt} IS NULL`),
    check(
      "checkpoint_output_expiries_purged_check",
      sql`${table.purgedAt} IS NULL OR ${table.deletedAt} IS NOT NULL`,
    ),
  ],
);

// The files a revision changed, as its checkpoints row counted them, in the
// order git listed them and at most CHECKPOINT_CHANGE_FILES_MAX of them. Only
// names and counts, never content. They live as long as the checkpoint row:
// collection deletes objects, not rows.
export const checkpointFileChanges = pgTable(
  "checkpoint_file_changes",
  {
    sessionId: uuid("session_id").notNull(),
    revision: integer().notNull(),
    position: integer().notNull(),
    path: text().notNull(),
    // The name before a rename git detected.
    previousPath: text("previous_path"),
    // Null for a binary file and an untracked one.
    additions: integer(),
    deletions: integer(),
    binary: boolean().notNull(),
    untracked: boolean().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.revision, table.position] }),
    foreignKey({
      name: "checkpoint_file_changes_checkpoint_fk",
      columns: [table.sessionId, table.revision],
      foreignColumns: [checkpoints.sessionId, checkpoints.revision],
    }).onDelete("cascade"),
    check(
      "checkpoint_file_changes_position_check",
      sql`${table.position} >= 0 AND ${table.position} < ${sql.raw(String(CHECKPOINT_CHANGE_FILES_MAX))}`,
    ),
    check(
      "checkpoint_file_changes_path_check",
      sql`char_length(${table.path}) BETWEEN 1 AND ${sql.raw(String(CHECKPOINT_CHANGE_PATH_MAX))} AND (${table.previousPath} IS NULL OR char_length(${table.previousPath}) BETWEEN 1 AND ${sql.raw(String(CHECKPOINT_CHANGE_PATH_MAX))})`,
    ),
    check(
      "checkpoint_file_changes_counts_check",
      sql`(${table.additions} IS NULL) = (${table.deletions} IS NULL) AND (${table.additions} IS NULL OR (${table.additions} >= 0 AND ${table.deletions} >= 0 AND NOT ${table.binary} AND NOT ${table.untracked}))`,
    ),
  ],
);

/**
 * checkpoint_outputs per object key, kept by the triggers on it and on
 * checkpoints (migration session_data_rollups): `bytes` the largest size
 * recorded, `live_refs` the revisions naming it whose objects are not purged
 * yet (kept while above 0), `first_at` the first naming revision's commit,
 * `released_at` the latest purge among them. Keys carry the session prefix.
 */
export const checkpointOutputObjects = pgTable(
  "checkpoint_output_objects",
  {
    sessionId: uuid("session_id").notNull(),
    objectKey: text("object_key").notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    liveRefs: integer("live_refs").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.objectKey] }),
    index("checkpoint_output_objects_first_at_idx").on(table.firstAt),
    index("checkpoint_output_objects_released_at_idx")
      .on(table.releasedAt)
      .where(sql`${table.liveRefs} = 0`),
  ],
);

// The bytes of the kept keys above, in one row ('installation'), kept by the
// same triggers.
export const checkpointOutputTotals = pgTable(
  "checkpoint_output_totals",
  {
    scope: text().primaryKey(),
    keptBytes: bigint("kept_bytes", { mode: "number" }).notNull(),
  },
  (table) => [
    check("checkpoint_output_totals_kept_nonneg", sql`${table.keptBytes} >= 0`),
  ],
);

export const executions = pgTable(
  "executions",
  {
    id: text().primaryKey(),
    // Null only on a warm launch no session was given yet (see
    // `worker_launches.warm`); the CHECK below ties it to generation 0, which
    // no session's launch ever has.
    sessionId: uuid("session_id").references(() => sessions.id),
    backend: text().notNull(),
    providerRef: text("provider_ref"),
    launchOperationId: text("launch_operation_id"),
    generation: integer().notNull(),
    desiredState: text("desired_state").notNull(),
    observedState: text("observed_state").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("executions_launch_operation_id_uniq")
      .on(table.launchOperationId)
      .where(sql`${table.launchOperationId} IS NOT NULL`),
    index("executions_session_generation_idx").on(
      table.sessionId,
      table.generation,
    ),
    check(
      "executions_session_generation_check",
      sql`(${table.sessionId} IS NULL) = (${table.generation} = 0)`,
    ),
  ],
);

// Nothing reads or sets it; v0.9.0 names it in every INSERT.
retireColumns(executions, "expiresAt");

// One worker binding to a session: the fenced identity every post-claim
// write carries (lease_epoch, execution_generation, auth_revision).
export const attempts = pgTable(
  "attempts",
  {
    id: text().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    executionId: text("execution_id").notNull(),
    leaseEpoch: integer("lease_epoch").notNull(),
    acceptsSessionEnvironment: boolean("accepts_session_environment")
      .notNull()
      .default(false),
    setsAttachedEnvironment: boolean("sets_attached_environment")
      .notNull()
      .default(false),
    reportsRepositoryCommands: boolean("reports_repository_commands")
      .notNull()
      .default(false),
    /** Its worker checks the files the agent picks to send (`file_check`). */
    checksFiles: boolean("checks_files").notNull().default(false),
    executionGeneration: integer("execution_generation").notNull(),
    authRevision: integer("auth_revision").notNull(),
    state: text().notNull(),
    leaseExpiresAt: timestamp("lease_expires_at", {
      withTimezone: true,
    }).notNull(),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
    retireAfterTurn: boolean("retire_after_turn").notNull().default(false),
    retireDeadline: timestamp("retire_deadline", { withTimezone: true }),
    // The session's model when this attempt claimed it. The attempt runs it
    // to the end, so a model move takes effect at the next claim.
    model: text(),
    // The session's agent release when this attempt claimed it, kept beside
    // the model for the same reason. Not a foreign key: the ALTER would lock
    // agent_releases too. Null on an attempt from before it was recorded.
    agentReleaseId: text("agent_release_id"),
    // The agent's `builtin_tools` as its claim handed them: its worker goes
    // before a turn once they are others. Null when the claim handed none.
    builtinTools:
      jsonb("builtin_tools").$type<Partial<BuiltinToolPermissions>>(),
    // When this attempt was handed its agent's memory folder to lay out, an
    // empty one too. Null for an attempt handed none: its turns hand nothing
    // in.
    memoryMountedAt: timestamp("memory_mounted_at", { withTimezone: true }),
    // The memory folders (`memory_folders`) it was handed then, as a record.
    // A turn that reads others is never handed to its worker.
    memoryFolderIds: uuid("memory_folder_ids").array(),
    // The package list digest this attempt's claim announced: the only list
    // its worker may hand in. Null when the image announced none.
    imagePackagesDigest: text("image_packages_digest"),
    // The fingerprints of the inspected-HTTPS authorities its claim handed
    // the worker: what its tools trust. Null when it handed none.
    egressCaFingerprints: text("egress_ca_fingerprints").array(),
    // When the egress authorizer first let a call of this attempt out to an
    // address the workspace allows, a turn open or not, written before that
    // allow is answered (forward-allowed-turn.ts); written once. A connection
    // stays open across turns, so a later turn of the attempt may use it
    // unmarked. Null when none was let out, and on attempts from before it.
    forwardAllowedAt: timestamp("forward_allowed_at", { withTimezone: true }),
    // The turn this attempt's worker was last asked to go over
    // (worker-change.ts): the queued one a new worker was to take, or, with
    // none in line, the last it ran. Null when none was, once the worker
    // stayed and was handed it, and on attempts from before it.
    stopAskedTurnId: bigint("stop_asked_turn_id", { mode: "number" }),
    // When it was first asked over that turn, or, with no turn above, since
    // when it is to save and go without having been told yet
    // (revoked-turns.ts). Null with none, and on an ask from before it, which
    // counts as heard.
    stopAskedAt: timestamp("stop_asked_at", { withTimezone: true }),
    // When this attempt's engine was first found to hold what it read at its
    // start past its use (attempt-relaunch.ts): the attempt ends the turn it
    // holds and is handed no next one, which the next claim's engine runs.
    // Null when none asked, and on attempts from before it.
    relaunchRequestedAt: timestamp("relaunch_requested_at", {
      withTimezone: true,
    }),
    // Since when this attempt's restore is long at fetching history from the
    // session's repositories (history-fetch.ts). Null while it is not.
    historyFetchSince: timestamp("history_fetch_since", { withTimezone: true }),
  },
  (table) => [
    index("attempts_session_started_idx").on(table.sessionId, table.startedAt),
    // The lease-expiry sweep only ever looks at attempts still open; ended
    // ones accumulate and stay out of the index. Every heartbeat moves
    // lease_expires_at, so it is no part of any index here: with the table's
    // fillfactor of 80 a beat then writes the row's page alone.
    index("attempts_open_idx")
      .on(table.id)
      .where(sql`${table.state} NOT IN (${sqlLiterals(ENDED_ATTEMPT_STATES)})`),
  ],
);

// One Messages call the egress proxy metered, priced when it was
// recorded. Its cost is added to the session's in the same transaction, and
// the proxy's own id for the exchange keys it, so a report sent again after
// a lost answer is not counted twice. The attempt is the one the proxy's
// grant named, which may have ended since: the call was still made.
export const providerUsage = pgTable(
  "provider_usage",
  {
    exchangeId: text("exchange_id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    model: text().notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    cacheCreationInputTokens: bigint("cache_creation_input_tokens", {
      mode: "number",
    }).notNull(),
    cacheCreation1hInputTokens: bigint("cache_creation_1h_input_tokens", {
      mode: "number",
    }).notNull(),
    cacheReadInputTokens: bigint("cache_read_input_tokens", {
      mode: "number",
    }).notNull(),
    // What else the price rests on. Rows from before it say
    // `unknown`, as a report from a proxy that predates it does; they were
    // priced as standard with no tool fee.
    speed: text().notNull().default("unknown"),
    webSearchRequests: bigint("web_search_requests", { mode: "number" })
      .notNull()
      .default(0),
    webFetchRequests: bigint("web_fetch_requests", { mode: "number" })
      .notNull()
      .default(0),
    codeExecutionRequests: bigint("code_execution_requests", {
      mode: "number",
    })
      .notNull()
      .default(0),
    // Rows from before say `unknown`, as a report from a proxy that
    // predates it does; they were priced with no geo multiplier.
    inferenceGeo: text("inference_geo").notNull().default("unknown"),
    // The proxy estimated the call high because its answer did not say what
    // it used: a stream cut short, a body it could not read, or a usage that
    // named no token count.
    estimated: boolean().notNull(),
    // What was charged: the priced amount rounded up to the micro-dollar,
    // clamped to what the column holds. Exactly what the session got. 0
    // beside `unknown` is no amount, not a price of nothing.
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    // Whose rates won: the platform's tables, the operator's own rates on
    // the connection (`admin`) or the LiteLLM snapshot (`litellm`).
    // `unknown`: none prices the model, and the call has
    // no amount. `fallback`: rows from before the snapshot, which charged
    // such a model the highest rates the tables had. `unmetered`: the call
    // cost nothing, its connection having declared `billing: none`, or
    // being inside the operator's network with neither model priced.
    pricedBy: text("priced_by").$type<PricedBy>().notNull(),
    // The model the request asked for, from the call's exchange row; null
    // when the report found none, and in rows from before. The call is
    // charged the dearer of it and `model`, the one that answered; on a
    // public endpoint nothing when either has no price, unless the operator
    // gave the model asked for rates.
    requestModel: text("request_model"),
    // The price data that settled the call: PRICE_VERSION, or
    // `admin@<when the rates were set>` when the operator's rates won; null
    // before.
    priceVersion: text("price_version"),
    // Nothing prices the model asked for or the one that answered (the row
    // says `unknown`): a metered session on a public endpoint calls no model
    // after it. False in every row from before.
    priceUnknown: boolean("price_unknown").notNull().default(false),
    // Charged nothing because the operator set the call's model to cost
    // nothing (a connection that declared `billing: none`), not because the
    // model has no list price. False in every row from before.
    adminZeroed: boolean("admin_zeroed").notNull().default(false),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("provider_usage_session_idx").on(table.sessionId),
    // What an open sums to judge that limit: these rows alone.
    index("provider_usage_session_price_unknown_idx")
      .on(table.sessionId)
      .where(sql`${table.priceUnknown}`),
    check(
      "provider_usage_priced_by_check",
      sql`${table.pricedBy} IN ('table', 'admin', 'litellm', 'unknown', 'fallback', 'unmetered')`,
    ),
    check("provider_usage_cost_usd_nonneg", sql`${table.costUsd} >= 0`),
  ],
);

// The one launch registry: a row is the reserved slot, and it carries the
// hash of the one-time nonce the worker trades for its binding. The row is
// written when the slot is taken; the nonce columns stay null until a
// container is actually created for it, so a reservation nobody launched
// hands out no credential at all.
export const workerLaunches = pgTable(
  "worker_launches",
  {
    executionId: text("execution_id").primaryKey(),
    generation: integer().notNull(),
    partition: text().notNull().default("default"),
    // Set when the launch was started for one particular session, which is
    // what a backend that mounts a session's workspace into the container
    // does. The claim is then pinned to it instead of taking the partition's
    // head, so an execution built for B can never run A.
    sessionId: uuid("session_id").references(() => sessions.id),
    backend: text().notNull(),
    // Null until the credential is issued. A null never matches a lookup by
    // hash, which is what makes an unlaunched reservation unclaimable.
    nonceHash: bytea("nonce_hash").unique(),
    nonceExpiresAt: timestamp("nonce_expires_at", { withTimezone: true }),
    claimedAttemptId: text("claimed_attempt_id").references(() => attempts.id),
    // Set before the scheduler tears the resource down to rebuild it from
    // the same intent; cleared once the rebuilt one is observed up. A
    // teardown that half happens, or a host that dies mid-way, leaves it
    // set, and that is what keeps the next pass from reading the stopped
    // resource as an ordinary exit.
    replacementReason: text("replacement_reason"),
    // Replacements ever requested for this launch; never reset, so the
    // scheduler's limit holds across settle-and-request-again cycles.
    replacementCount: integer("replacement_count").notNull().default(0),
    // What the launch runs for as long as it lives: the image pinned when it
    // was reserved and the limits it was reserved with. Null on a launch
    // reserved before they were stored, which runs on current settings.
    image: text(),
    resources: jsonb(),
    // The combination the scheduler was told `image` runs, which the claim
    // is held to. All null on a launch reserved without one.
    runtimeEngine: text("runtime_engine"),
    runtimeSdkVersion: text("runtime_sdk_version"),
    runtimeCliVersion: text("runtime_cli_version"),
    runtimeProfileScheme: integer("runtime_profile_scheme"),
    // Null on a launch reserved before it was kept; it runs standard.
    runtime: text(),
    // The launch plan the runtime was taken from; null on a launch reserved
    // without one.
    planId: uuid("plan_id").references(() => launchPlans.id),
    // Launch attempts that failed before any worker bound: a create or start
    // the provider refused, or a resource that exited unclaimed. Never reset,
    // so a launch that keeps failing reaches the scheduler's limit and gives
    // its slot back instead of holding it forever.
    launchFailureCount: integer("launch_failure_count").notNull().default(0),
    // Attempts whose outcome was recorded, success or failure. A failure is
    // fenced on it, so one reported by a pass that lost its lock mid-ensure
    // cannot revoke what a later pass has since launched.
    launchAttempts: integer("launch_attempts").notNull().default(0),
    // No attempt before this, on the database clock; null when none failed
    // or the launch was given up on.
    launchRetryAt: timestamp("launch_retry_at", { withTimezone: true }),
    lastLaunchError: text("last_launch_error"),
    // When a pass first found the launch's resource waiting for room no node
    // has (a Pod marked Unschedulable), on the database clock, and the
    // provider's latest words for it; both null while it is not waiting.
    capacityWaitSince: timestamp("capacity_wait_since", { withTimezone: true }),
    capacityWaitMessage: text("capacity_wait_message"),
    // When the scheduler first asked the worker this launch bound to drain,
    // because its resource no longer meets the isolation contract.
    // From then on the worker is handed no new turn; the replacement waits
    // for the one it runs, up to a deadline counted from here.
    drainRequestedAt: timestamp("drain_requested_at", { withTimezone: true }),
    // A seat handover: when the scheduler asked this launch's idle worker to
    // stop its background work for a waiting person, and when a poll last
    // told the worker so. The ask stands while the first is set, and was
    // delivered once the second is not before it. The first is cleared when
    // the ask is taken back; the second is kept, so a worker that stayed is
    // not asked again until its session ran another turn.
    handoverRequestedAt: timestamp("handover_requested_at", {
      withTimezone: true,
    }),
    handoverToldAt: timestamp("handover_told_at", { withTimezone: true }),
    // A worker started ahead of any session. Until a session is given it has
    // no session and generation 0 (the CHECK below), and holds no execution
    // slot. Giving it a session writes the session's generation, and moves
    // `slot_reserved_at` and `created_at` to then: what they time is the
    // session's launch. `warm` stays, since its resource keeps the name it
    // was started under. Its worker's first poll writes
    // `warm_first_polled_at`.
    warm: boolean().notNull().default(false),
    warmFirstPolledAt: timestamp("warm_first_polled_at", {
      withTimezone: true,
    }),
    slotReservedAt: timestamp("slot_reserved_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    slotReleasedAt: timestamp("slot_released_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Whose share and which line the launch was reserved for; null on a
    // launch reserved before it was kept.
    queueOwner: text("queue_owner").$type<QueueOwnerKey>(),
    queueSource: text("queue_source").$type<QueueSourceKey>(),
  },
  (table) => [
    // An owner's latest launch, and when the owner last gave a seat back.
    index("worker_launches_owner_reserved_idx").on(
      table.queueOwner,
      table.slotReservedAt.desc(),
    ),
    index("worker_launches_owner_released_idx").on(
      table.queueOwner,
      table.slotReleasedAt.desc(),
    ),
    index("worker_launches_open_slot_idx")
      .on(table.partition)
      .where(sql`${table.slotReleasedAt} IS NULL`),
    // The launches a seat handover was told to: the few whose slot came back
    // by one just now, and what the metrics count of them.
    index("worker_launches_handover_told_idx")
      .on(table.slotReleasedAt)
      .where(sql`${table.handoverToldAt} IS NOT NULL`),
    // The launches that ended since a given time: whose sessions saved since
    // then, while another's saves fail (`mayLeaveUnsaved`).
    index("worker_launches_released_idx")
      .on(table.slotReleasedAt)
      .where(sql`${table.slotReleasedAt} IS NOT NULL`),
    // Every reservation asks whether this session already holds a launch.
    index("worker_launches_open_session_idx")
      .on(table.sessionId)
      .where(
        sql`${table.slotReleasedAt} IS NULL AND ${table.sessionId} IS NOT NULL`,
      ),
    check(
      "worker_launches_replacement_reason_check",
      sql`${table.replacementReason} IS NULL OR ${table.replacementReason} IN ('credential_mismatch', 'nonce_expired', 'spec_mismatch', 'stale_isolation')`,
    ),
    check(
      "worker_launches_replacement_count_check",
      sql`${table.replacementCount} >= 0`,
    ),
    check(
      "worker_launches_launch_spec_check",
      sql`(${table.image} IS NULL) = (${table.resources} IS NULL)`,
    ),
    check(
      "worker_launches_launch_failure_count_check",
      sql`${table.launchFailureCount} >= 0`,
    ),
    check(
      "worker_launches_launch_attempts_check",
      sql`${table.launchAttempts} >= 0`,
    ),
    check(
      "worker_launches_runtime_check",
      sql`${table.runtime} IS NULL OR ${table.runtime} IN ('default', 'standard', 'highest')`,
    ),
    // A launch for a session has a generation past 0; one reserved for no
    // session is a warm one at generation 0, or an ordinary one from before
    // launches were pinned to a session, which keeps the generation it had.
    check(
      "worker_launches_warm_generation_check",
      sql`${table.generation} >= 0 AND ((${table.sessionId} IS NOT NULL AND ${table.generation} > 0) OR (${table.sessionId} IS NULL AND ((${table.generation} = 0) = ${table.warm})))`,
    ),
  ],
);

// The slot count each scheduler pass writes and the API reads, and why. One
// row (id always true); machine columns are null unless it came from them.
export const executionSeats = pgTable(
  "execution_seats",
  {
    id: boolean().primaryKey().default(true),
    seats: integer().notNull(),
    basis: text().$type<ExecutionSeatsBasis>().notNull(),
    memoryBytes: bigint("memory_bytes", { mode: "number" }),
    cpus: integer(),
    seatMemoryBytes: bigint("seat_memory_bytes", { mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("execution_seats_single_row_check", sql`${table.id}`),
    check("execution_seats_seats_check", sql`${table.seats} >= 0`),
    check(
      "execution_seats_basis_check",
      sql`${table.basis} IN (${sqlLiterals(EXECUTION_SEATS_BASIS_VALUES)})`,
    ),
  ],
);

// A pinned worker image whose worker claimed under another combination than
// its launch assumed: the configured runtime is wrong for it. The scheduler
// launches nothing on the image under that assumption again; correcting
// the configured runtime is the way out, so the key holds the assumption.
export const workerImageRefusals = pgTable(
  "worker_image_refusals",
  {
    image: text().notNull(),
    assumedEngine: text("assumed_engine").notNull(),
    assumedSdkVersion: text("assumed_sdk_version").notNull(),
    assumedCliVersion: text("assumed_cli_version").notNull(),
    assumedProfileScheme: integer("assumed_profile_scheme").notNull(),
    // What the worker said it runs, as it said it; for the operator only.
    claimed: jsonb().notNull(),
    executionId: text("execution_id").notNull(),
    refusedAt: timestamp("refused_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "worker_image_refusals_pkey",
      columns: [
        table.image,
        table.assumedEngine,
        table.assumedSdkVersion,
        table.assumedCliVersion,
        table.assumedProfileScheme,
      ],
    }),
  ],
);

// What a worker image can run, as the image wrote it, keyed by the digest of
// that file. The first list kept under a digest stays.
export const workerImagePackages = pgTable("worker_image_packages", {
  digest: text().primaryKey(),
  packages: jsonb().$type<ImagePackages>().notNull(),
  reportedAt: timestamp("reported_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Tokens handed out by bootstrapClaim; only their hashes are stored. Each
// attempt holds one live token per purpose: `gateway` authenticates the
// worker's own calls, each egress purpose its egress proxy route (`mcp` only
// for a session whose agent release names a server). `egress_report` is the
// egress trace ID, no credential: the forward proxy reads it to ask what the
// attempt may reach and to name what it turned away (`egress_denials`), held
// to the address its worker bound: another is refused. All are issued,
// extended and revoked together, and a token works for its own purpose only.
export const workerCredentials = pgTable(
  "worker_credentials",
  {
    tokenHash: bytea("token_hash").primaryKey(),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    purpose: text("purpose").notNull().default("gateway"),
    // What an egress token was issued against: the session's spec digest, the
    // repository binding or the session's object prefix at claim time. A catalog entry that moved since
    // (a restart with an edited config) no longer matches, and the proxy is
    // refused rather than sent somewhere the attempt never agreed to.
    binding: text("binding"),
    // When the worker's own bind (`egress_start_bind`) first held this
    // egress trace ID, written with its binding. A worker whose bind failed
    // hands its engine none, so the engine's calls go out unmarked.
    startBoundAt: timestamp("start_bound_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Every heartbeat extends the attempt's live credential, and ended rows
    // stay some days (purgeEndedWorkerCredentials): this one finds it by the
    // attempt alone too.
    uniqueIndex("worker_credentials_live_purpose_idx")
      .on(table.attemptId, table.purpose)
      .where(sql`${table.revokedAt} IS NULL`),
    // The forward proxy asks, for a request that carries no token, which
    // live attempts are bound to the address it came from. `expires_at` is
    // left out: every heartbeat moves it.
    index("worker_credentials_egress_address_idx")
      .on(table.binding)
      .where(
        sql`${table.purpose} = 'egress_report' AND ${table.revokedAt} IS NULL`,
      ),
    check(
      "worker_credentials_purpose_check",
      sql`${table.purpose} IN (${sqlLiterals(["gateway", ...EGRESS_PURPOSE_VALUES, "egress_report"])})`,
    ),
    check(
      "worker_credentials_binding_check",
      sql`(${table.purpose} = 'gateway') = (${table.binding} IS NULL)`,
    ),
  ],
);

// A destination the forward proxy refused an attempt's engine, reported with
// its egress trace ID:host and port only (no path seen in a tunnel),
// one row per turn (null outside one), host:port, method and reason, counting
// how often that refusal came again; as many rows as the attempt meets
// refusals, kept past the attempt and past audit retention: nothing deletes a
// row, and the apps' role may not.
export const egressDenials = pgTable(
  "egress_denials",
  {
    id: uuid().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    host: text().notNull(),
    port: integer().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Why, for a request to an address the workspace allows that was refused
    // all the same (EGRESS_DENIAL_REASONS); null for one off the lists, and
    // on rows from before it.
    reason:
      text().$type<
        Exclude<EgressDenialReason, "not_listed" | EgressConnectionDenialReason>
      >(),
    // Why, for an API connection's request, in the words an api from before
    // them would refuse its own answer over; `reason` is then null.
    connectionReason:
      text("connection_reason").$type<EgressConnectionDenialReason>(),
    // The method refused, of a request the proxy read; never its path.
    method: text(),
    // What the refused request's path said that an owner can act on.
    hint: text().$type<EgressDenialHint>(),
    // How often the proxy reported this same refusal, and when first and
    // last. A row from before these reads 1, and its two times, null, read
    // as created_at.
    count: integer().notNull().default(1),
    firstAt: timestamp("first_at", { withTimezone: true }),
    lastAt: timestamp("last_at", { withTimezone: true }),
    // As on egress_accesses: the host was longer than a DNS name may be and
    // is kept cut to 253. Not a reason, so a reader that knows only the
    // reasons reads the row as before.
    hostTruncated: boolean("host_truncated").notNull().default(false),
    // A credential is carried to the address, so no owner opens it.
    credentialRoute: boolean("credential_route").notNull().default(false),
  },
  (table) => [
    check(
      "egress_denials_reason_check",
      sql`(${table.reason} IS NULL OR ${table.reason} IN (${sqlLiterals(
        EGRESS_DENIAL_REASONS.filter(
          (reason) =>
            reason !== "not_listed" &&
            !(EGRESS_CONNECTION_DENIAL_REASONS as readonly string[]).includes(
              reason,
            ),
        ),
      )})) AND (${table.method} IS NULL OR ${table.method} ~ '^[A-Za-z]{1,32}$') AND (${table.hint} IS NULL OR ${table.hint} IN (${sqlLiterals(EGRESS_DENIAL_HINTS)}))`,
    ),
    check(
      "egress_denials_connection_reason_check",
      sql`${table.connectionReason} IS NULL OR (${table.reason} IS NULL AND ${table.connectionReason} IN (${sqlLiterals(EGRESS_CONNECTION_DENIAL_REASONS)}))`,
    ),
    // What makes a refusal the same one come again. Nulls match nulls: a
    // refusal outside a turn, of no known method, off the lists.
    unique("egress_denials_repeat_key")
      .on(
        table.attemptId,
        table.turnId,
        table.host,
        table.port,
        table.method,
        table.reason,
      )
      .nullsNotDistinct(),
    check("egress_denials_port_check", sql`${table.port} BETWEEN 1 AND 65535`),
    check("egress_denials_host_check", sql`char_length(${table.host}) <= 253`),
    index("egress_denials_created_at_idx").on(table.createdAt),
    index("egress_denials_session_idx").on(table.sessionId, table.createdAt),
  ],
);

// What an attempt reached outside, allowed: one row per turn (null outside
// one), route and host:port, written before the way out opens, with the
// proxy's connection and byte totals added after. Never a path, a query, a
// header or a body. The workspace and agent are copied off the session so a
// read by them needs no join. Kept past a session's purge.
export const egressAccesses = pgTable(
  "egress_accesses",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id"),
    agentId: uuid("agent_id"),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    route: text().$type<EgressAccessRoute>().notNull(),
    // The repository's catalog id or the registry's name; null for forward.
    routeRef: text("route_ref"),
    host: text().notNull(),
    // The host was longer than a DNS name may be and is kept cut to 253.
    hostTruncated: boolean("host_truncated").notNull().default(false),
    port: integer().notNull(),
    network: text().$type<"public" | "private">().notNull(),
    // What opened a forward address other than a row for its exact host:
    // the wildcard row's host. Null otherwise.
    allowedBy: text("allowed_by"),
    firstAllowedAt: timestamp("first_allowed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
    connections: bigint({ mode: "number" }).notNull().default(0),
    bytesSent: bigint("bytes_sent", { mode: "number" }).notNull().default(0),
    bytesReceived: bigint("bytes_received", { mode: "number" })
      .notNull()
      .default(0),
  },
  (table) => [
    unique("egress_accesses_turn_route_key")
      .on(
        table.attemptId,
        table.turnId,
        table.route,
        table.routeRef,
        table.host,
        table.port,
      )
      .nullsNotDistinct(),
    check(
      "egress_accesses_route_check",
      sql`${table.route} IN (${sqlLiterals(EGRESS_ACCESS_ROUTES)}) AND (${table.route} = 'forward') = (${table.routeRef} IS NULL)`,
    ),
    check(
      "egress_accesses_network_check",
      sql`${table.network} IN ('public', 'private')`,
    ),
    check("egress_accesses_port_check", sql`${table.port} BETWEEN 1 AND 65535`),
    check("egress_accesses_host_check", sql`char_length(${table.host}) <= 253`),
    check(
      "egress_accesses_totals_check",
      sql`${table.connections} >= 0 AND ${table.bytesSent} >= 0 AND ${table.bytesReceived} >= 0`,
    ),
    index("egress_accesses_agent_idx").on(
      table.workspaceId,
      table.agentId,
      table.lastAt,
    ),
    index("egress_accesses_session_idx").on(
      table.sessionId,
      table.firstAllowedAt,
    ),
  ],
);

// The last batch each egress proxy process added to egress_accesses: a batch
// numbered no higher is one already added, sent again, and adds nothing.
export const egressAccessReporters = pgTable("egress_access_reporters", {
  instanceId: uuid("instance_id").primaryKey(),
  lastSequence: bigint("last_sequence", { mode: "number" }).notNull(),
  reportedAt: timestamp("reported_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** The methods an entry may name; null names them all. */
export const EGRESS_ENTRY_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

// A named list of addresses that opens nothing until it is placed. The
// console's rows for the whole workspace live in the bundle named "default",
// one agent's in "agent:<agent id>".
export const egressBundles = pgTable(
  "egress_bundles",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    note: text(),
    createdByUserId: uuid("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("egress_bundles_name_key").on(table.workspaceId, table.name),
    unique("egress_bundles_workspace_id_key").on(table.workspaceId, table.id),
    check("egress_bundles_name_check", sql`${table.name} <> ''`),
  ],
);

// One address of a bundle. A block wins over every allow. `network` is the
// entry's own, so the proxy judges each address as it did one allowed row.
export const egressBundleEntries = pgTable(
  "egress_bundle_entries",
  {
    id: uuid().primaryKey(),
    bundleId: uuid("bundle_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    kind: text().$type<"allow" | "block">().notNull().default("allow"),
    host: text().notNull(),
    port: integer().notNull(),
    /** Null: every method. */
    methods: text().array().$type<(typeof EGRESS_ENTRY_METHODS)[number][]>(),
    /** Regular expressions; none: every path. */
    pathPatterns: text("path_patterns").array().notNull().default([]),
    /** An allow's; a block resolves no name, so it has none. */
    network: text().$type<"public" | "private">(),
    source: text()
      .$type<"console" | "env_import">()
      .notNull()
      .default("console"),
    createdByUserId: uuid("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "egress_bundle_entries_bundle_fk",
      columns: [table.workspaceId, table.bundleId],
      foreignColumns: [egressBundles.workspaceId, egressBundles.id],
    }).onDelete("cascade"),
    unique("egress_bundle_entries_key")
      .on(
        table.bundleId,
        table.kind,
        table.host,
        table.port,
        table.methods,
        table.pathPatterns,
      )
      .nullsNotDistinct(),
    index("egress_bundle_entries_address_idx").on(
      table.workspaceId,
      table.host,
      table.port,
    ),
    check(
      "egress_bundle_entries_value_check",
      sql`((${table.kind} = 'allow' AND ${table.network} IS NOT NULL AND ${table.network} IN ('public', 'private')) OR (${table.kind} = 'block' AND ${table.network} IS NULL)) AND ${table.port} BETWEEN 1 AND 65535 AND ${table.source} IN ('console', 'env_import') AND ${table.host} <> '' AND ${table.host} = lower(${table.host}) AND ${table.host} !~ '[/ ]' AND (${table.host} !~ '[*]' OR (${table.host} ~ '^[*][.][^*]+[.][^*]+$' AND ${table.network} = 'public')) AND (${table.methods} IS NULL OR (cardinality(${table.methods}) > 0 AND ${table.methods} <@ ARRAY['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']::text[])) AND (cardinality(${table.pathPatterns}) = 0 OR '' <> ALL(${table.pathPatterns}))`,
    ),
  ],
);

// Where a bundle is placed: the whole workspace (no agent) or one agent.
export const egressBundlePlaces = pgTable(
  "egress_bundle_places",
  {
    bundleId: uuid("bundle_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id"),
  },
  (table) => [
    foreignKey({
      name: "egress_bundle_places_bundle_fk",
      columns: [table.workspaceId, table.bundleId],
      foreignColumns: [egressBundles.workspaceId, egressBundles.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "egress_bundle_places_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    unique("egress_bundle_places_key")
      .on(table.bundleId, table.agentId)
      .nullsNotDistinct(),
    index("egress_bundle_places_agent_idx").on(
      table.workspaceId,
      table.agentId,
    ),
  ],
);

// A request to allow a host:port the workspace's agents were refused: one
// open request per address, whichever agents ask. Closed ones stay as the
// record of what was allowed or returned, and why; one is cancelled when the
// agent that asked goes to another managing team.
export const egressAllowRequests = pgTable(
  "egress_allow_requests",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    host: text().notNull(),
    port: integer().notNull(),
    state: text()
      .$type<"open" | "allowed" | "returned" | "cancelled">()
      .notNull(),
    decidedByUserId: uuid("decided_by_user_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Where an allowed request's addresses went. */
    scope: text().$type<"workspace" | "agent">(),
    /** Why it was returned. */
    reason: text(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("egress_allow_requests_open_key")
      .on(table.workspaceId, table.host, table.port)
      .where(sql`${table.state} = 'open'`),
    index("egress_allow_requests_address_idx").on(
      table.workspaceId,
      table.host,
      table.port,
    ),
    index("egress_allow_requests_workspace_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    check(
      "egress_allow_requests_value_check",
      sql`${table.port} BETWEEN 1 AND 65535 AND ${table.host} <> '' AND ${table.state} IN ('open', 'allowed', 'returned', 'cancelled') AND (${table.state} = 'open') = (${table.decidedAt} IS NULL) AND (${table.state} = 'allowed') = (${table.scope} IS NOT NULL) AND (${table.scope} IS NULL OR ${table.scope} IN ('workspace', 'agent')) AND (${table.reason} IS NULL OR ${table.state} = 'returned')`,
    ),
  ],
);

// One agent's ask on a request, with its refusals as recorded when it asked
// (copied: the refusals go with audit retention, the request stays).
export const egressAllowRequestAgents = pgTable(
  "egress_allow_request_agents",
  {
    requestId: uuid("request_id")
      .notNull()
      .references(() => egressAllowRequests.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    requestedByUserId: uuid("requested_by_user_id"),
    note: text(),
    firstDeniedAt: timestamp("first_denied_at", {
      withTimezone: true,
    }).notNull(),
    lastDeniedAt: timestamp("last_denied_at", { withTimezone: true }).notNull(),
    recordedDeniedTurns: integer("recorded_denied_turns").notNull(),
    // Null on an ask from before it was kept, and when no method was read.
    deniedMethods: text("denied_methods").array(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.requestId, table.agentId] }),
    index("egress_allow_request_agents_agent_idx").on(
      table.workspaceId,
      table.agentId,
    ),
    foreignKey({
      name: "egress_allow_request_agents_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    check(
      "egress_allow_request_agents_value_check",
      sql`${table.recordedDeniedTurns} >= 1 AND ${table.firstDeniedAt} <= ${table.lastDeniedAt}`,
    ),
  ],
);

// The installation's certificate authorities for the HTTPS the egress proxy
// opens: the one that signs (`current`), one made to take over (`next`), and
// those a rotation retired, whose public certificate stays while new sessions
// still trust it. The private key is sealed under the master key and is gone
// from a retired row. Read and written by sessions/egress-ca.ts alone.
export const egressCas = pgTable(
  "egress_cas",
  {
    id: uuid().primaryKey(),
    state: text().$type<"current" | "next" | "retired">().notNull(),
    /** DER, public. */
    certificate: bytea().notNull(),
    /** SHA-256 of the certificate, lower case hex. */
    fingerprint: text().notNull(),
    notAfter: timestamp("not_after", { withTimezone: true }).notNull(),
    keyVersion: integer("key_version"),
    keyNonce: bytea("key_nonce"),
    keyCiphertext: bytea("key_ciphertext"),
    /** As `secret_values.wrapped_key` and `key_ref`. */
    wrappedKey: text("wrapped_key"),
    keyRef: text("key_ref"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [
    // One `current` and one `next` at most, however many processes make one.
    uniqueIndex("egress_cas_state_key")
      .on(table.state)
      .where(sql`${table.state} <> 'retired'`),
    check(
      "egress_cas_value_check",
      sql`${table.state} IN ('current', 'next', 'retired') AND (${table.state} = 'retired') = (${table.retiredAt} IS NOT NULL) AND (${table.state} = 'retired') = (${table.keyCiphertext} IS NULL) AND (${table.keyCiphertext} IS NULL) = (${table.keyNonce} IS NULL) AND (${table.keyCiphertext} IS NULL) = (${table.keyVersion} IS NULL)`,
    ),
    check(
      "egress_cas_wrapped_key_check",
      sql`(${table.wrappedKey} IS NULL) = (${table.keyRef} IS NULL) AND (${table.keyCiphertext} IS NOT NULL OR ${table.wrappedKey} IS NULL)`,
    ),
  ],
);

// What a running component said its own interface addresses are: every one
// of them, on whatever network, where a name the API resolves answers with
// one. A row per process, replaced by that process alone and read for five
// minutes after its last report; nothing a report says takes another row
// away. Held off every upstream registered as on the internal network
// (apps/control-host/src/api/installation/installation-hosts.ts). `stopped_at` is set
// by a process on its way out: its addresses stay held off, and the row no
// longer stands for whatever answers at them. `inspected` is no process's
// own: what the scheduler read of the containers that report nothing.
export const installationComponentAddresses = pgTable(
  "installation_component_addresses",
  {
    instanceId: uuid("instance_id").primaryKey(),
    component: text().notNull(),
    addresses: text().array().notNull(),
    reportedAt: timestamp("reported_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "installation_component_addresses_component_check",
      sql`${table.component} IN ('api', 'egress-proxy', 'scheduler', 'reconciler', 'slack', 'inspected')`,
    ),
  ],
);

// What the installation's own host names answered the API processes with, and
// when each address last came. Held off every upstream registered as on the
// internal network for five minutes after, by every API process: one that just
// started has not asked before, and what a name answered another a moment ago
// may still be the installation's (installation-hosts.ts).
export const installationHostAddresses = pgTable(
  "installation_host_addresses",
  {
    host: text().notNull(),
    address: text().notNull(),
    answeredAt: timestamp("answered_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.host, table.address] })],
);

export type SettingsOrigin = "import" | "console";

/**
 * LLM provider connections a ceiling runs against. A row never changes what it points
 * at: another endpoint, kind, billing or credential source is a new id.
 * Disabling is the only way to stop one.
 */
export const providerConnections = pgTable(
  "provider_connections",
  {
    id: text().primaryKey(),
    definition: jsonb().$type<Record<string, unknown>>().notNull(),
    credentialSource: text("credential_source")
      .$type<SettingsCredentialSource>()
      .notNull(),
    origin: text().$type<SettingsOrigin>().notNull(),
    /**
     * The `auth` an older release's console replaced when it moved the row
     * from an env or Secrets Manager reference to a stored value. Nothing
     * reads it now; kept for a rollback to that release.
     */
    replacesAuth: jsonb("replaces_auth").$type<Record<string, unknown>>(),
    /**
     * The `auth` an env or Secrets Manager reference gave this row before
     * its credential moved to a stored value, on this table and the
     * repository and MCP tables alike. Only for putting the row back after
     * a rollback: nothing else reads it.
     */
    carriedAuth: jsonb("carried_auth").$type<Record<string, unknown>>(),
    /**
     * The models an agent may name on this connection. Beside `definition`,
     * never in it: this list changes over a connection's life where the
     * definition does not.
     */
    models: jsonb().$type<string[]>().notNull().default([]),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledBy: uuid("disabled_by").references(() => users.id),
    /**
     * An `openai_decisions` row's: since when the installation has had a
     * decision model without a break. Achievement judging reads only
     * evidence from then on (the earliest across the enabled rows). Set by
     * a trigger (0291) as the row is created or enabled again: the earliest
     * of the other enabled rows, or now when there are none, so a gap with
     * no decision model starts the window over.
     */
    judgingSince: timestamp("judging_since", { withTimezone: true }),
    /**
     * What the endpoint resolved to when the row was registered, or
     * `private` carried over from the operator's private allowlist. Null on
     * a row from before and on an imported one, which is judged as a public
     * one. Set once, like the definition.
     */
    network: text().$type<"public" | "private">(),
    /**
     * What the operator set a model's charge to, by model name, apart from
     * the definition, as `models` is: a model absent here is charged as the
     * definition and the price tables say. Older images never read it.
     */
    billingOverrides: jsonb("billing_overrides")
      .$type<Record<string, StoredModelBilling>>()
      .notNull()
      .default({}),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "provider_connections_network_check",
      sql`${table.network} IN ('public', 'private')`,
    ),
    // The credential is a stored value, never a reference to one held
    // elsewhere; a console row also has it from its first commit (0288's
    // constraint trigger).
    check(
      "provider_connections_credential_source_check",
      sql`${table.credentialSource} = 'stored' AND COALESCE(${table.definition}->'auth' ? 'stored' AND NOT ${table.definition}->'auth' ?| array['value_env', 'secret_id'], false)`,
    ),
    check(
      "provider_connections_origin_check",
      sql`${table.origin} IN ('import', 'console')`,
    ),
  ],
);

/**
 * One row per request refused at once because no one may answer it where it
 * was asked. Its notice to the people went out with the row, so the same
 * request registered again tells no one twice.
 */
export const noApproverNotices = pgTable(
  "no_approver_notices",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    requestId: text("request_id").notNull(),
    notedAt: timestamp("noted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.requestId] })],
);

/**
 * What the agent's managers are told of when it comes often in one session, as
 * counted since the session's window opened (signal-windows.ts). One row a
 * session, started over by the first signal after the window ends. Counts
 * alone: what was refused or masked is never here.
 */
export const sessionSignalWindows = pgTable("session_signal_windows", {
  sessionId: uuid("session_id")
    .primaryKey()
    .references(() => sessions.id),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
  /** Requests the egress proxy or an API connection refused. */
  egress: integer().notNull(),
  /** Tool calls refused by the auto mode or for not being permitted. */
  refused: integer().notNull(),
  /** Values shaped like a credential masked out of what the engine wrote. */
  masked: integer().notNull(),
});

/**
 * The sessions whose event stream says their retired catalog server was left
 * out: one row, so a claim again records the line no second time.
 */
export const retiredCatalogMcpNotices = pgTable("retired_catalog_mcp_notices", {
  sessionId: uuid("session_id")
    .primaryKey()
    .references(() => sessions.id),
  server: text().notNull(),
  notedAt: timestamp("noted_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row whose `generation` rises with every write to the installation's
 * settings (a trigger on each settings table). A replica that read an older
 * generation than a claim sees may not know a row the session was made
 * with, so it leaves the session for a newer read instead of failing it.
 */
export const settingsGeneration = pgTable(
  "settings_generation",
  {
    id: integer().primaryKey().default(1),
    generation: bigint({ mode: "number" }).notNull().default(0),
    // When migrate's automatic seed decided, once: it seeded an empty
    // installation, or found one that already held settings. It never runs
    // again after, so the console owns what is there.
    seedDecidedAt: timestamp("seed_decided_at", { withTimezone: true }),
  },
  (table) => [check("settings_generation_single_check", sql`${table.id} = 1`)],
);
