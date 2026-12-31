import {
  ANSWER_RESUME_VALUES,
  type AnswerResume,
  BINDING_LISTEN_VALUES,
  BINDING_MODE_VALUES,
  type ConversationCallKey,
  type ConversationId,
  type ConversationInputId,
  type ConversationJudgmentId,
  type ConversationTurnId,
  DELETED_SOURCE_REASON_VALUES,
  type DeletedSourceReason,
  JUDGMENT_ANSWER_VALUES,
  JUDGMENT_FAILED_REASON_VALUES,
  JUDGMENT_GRADE_VALUES,
  JUDGMENT_NOT_CALLED_REASON_VALUES,
  JUDGMENT_RULE_DECISION_VALUES,
  JUDGMENT_RULE_REASON_VALUES,
  JUDGMENT_TARGET_REASON_VALUES,
  JUDGMENT_VOIDED_REASON_VALUES,
  type JudgmentAnswer,
  type JudgmentGrade,
  type JudgmentRecordOutcome,
  type JudgmentRecordReason,
  type JudgmentRuleDecision,
  type JudgmentRuleReason,
  M1_DECISION_VALUES,
  M1_JUDGMENTS_PER_HOUR_DEFAULT,
  M1_JUDGMENTS_PER_HOUR_MAX,
  M1_MODEL_REASON_VALUES,
  M1_SUMMARY_OUTCOME_VALUES,
  type M1Decision,
  type M1SummaryOutcome,
  MEMORY_WRITE_POLICY_VALUES,
  REPORT_MODE_CHOICES,
  type ReportModeChoice,
  SESSION_LINK_REPORT_MODE_VALUES,
  SESSION_LINK_ROLE_VALUES,
  type SessionLinkReportMode,
  SLACK_APP_KIND_VALUES,
  SLACK_APP_STATE_VALUES,
  SLACK_INBOUND_DROP_REASON_VALUES,
  SLACK_INBOUND_EVENT_STATUS_VALUES,
  SLACK_MANIFEST_SYNC_ERROR_VALUES,
  SLACK_SURFACE_ACTION_VALUES,
  type SlackAppKind,
  type SlackAppState,
  type SlackInboundDropFields,
  type SlackInboundDropReason,
  type SlackInboundEventStatus,
  type SlackManifestSyncError,
  type SlackMirrorCorrelationId,
  SURFACE_BINDING_STATUS_VALUES,
  SURFACE_CHANNEL_KIND_VALUES,
  SURFACE_DISCLOSURE_VALUES,
  SURFACE_KIND_VALUES,
  SURFACE_MEMBERSHIP_STATE_VALUES,
  type SurfaceMembershipState,
  TASK_PROPOSAL_START_RESULT_VALUES,
  TASK_REPLY_KIND_VALUES,
  type TaskProposalStartResult,
  type TaskReplyKind,
} from "@werft-ai/contracts";
import {
  type StoredSourceSet,
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceOutboxBody,
  type SurfaceOutboxKind,
  type SurfaceOutboxStatus,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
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
  agents,
  conversationInputs,
  conversations,
  conversationTurns,
  judgmentBatches,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import {
  bytea,
  retireColumns,
  sqlList,
  storedReason,
  textArrayLiteral,
} from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

/**
 * The installation's Slack settings. No row until an owner saves one or an
 * upgrade carries SLACK_EVENTS_PUBLIC_URL in, which it does only then.
 */
export const slackSettings = pgTable(
  "slack_settings",
  {
    /** Always true; with the check, what keeps the table to one row. */
    id: boolean().primaryKey().default(true),
    /** Null: computed from CONSOLE_ORIGIN. */
    eventsPublicUrl: text("events_public_url"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("slack_settings_single_row_check", sql`${table.id}`)],
);

// The shared Slack app installed in one Slack team, owned by one workspace.
// A row is registered `pending` from config, turns `verified` once
// `auth.test` confirms the app, team and bot user, and is `revoked` rather
// than deleted so that rows pointing at it keep their target. No secret is
// stored here; credentials stay in the config's references.
export const slackInstallations = pgTable(
  "slack_installations",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    appId: text("app_id").notNull(),
    teamId: text("team_id").notNull(),
    /** Known only once `auth.test` has answered. */
    botUserId: text("bot_user_id"),
    status: text()
      .$type<"pending" | "verified" | "revoked">()
      .notNull()
      .default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** The latest check that found it working; moves with each one. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /**
     * When it last became `verified` from anything else. Null on installs
     * made before it was recorded.
     */
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    /** Who installed the workspace's own app; null on an agent's app. */
    connectedBy: uuid("connected_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    unique("slack_installations_app_team_uniq").on(table.appId, table.teamId),
    // What agent_identities references, so an identity cannot pin another
    // workspace's install.
    unique("slack_installations_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    check(
      "slack_installations_status_check",
      sql`${table.status} IN ('pending', 'verified', 'revoked')`,
    ),
    check(
      "slack_installations_verified_check",
      sql`${table.status} <> 'verified' OR (${table.botUserId} IS NOT NULL AND ${table.verifiedAt} IS NOT NULL)`,
    ),
    check(
      "slack_installations_revoked_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),
  ],
);

// Read and written by this release nowhere: an earlier release in the
// support window still counts a thread's bot-started turns here. Dropped
// once no supported release does.
export const slackThreadBotTurns = pgTable(
  "slack_thread_bot_turns",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    /**
     * The turns counted since `human_ts`, each "<message ts> <agent id>", so
     * a message Slack sends one agent twice counts once.
     */
    countedTurns: text("counted_turns").array().notNull().default([]),
    /** The person's latest message in the thread. */
    humanTs: text("human_ts"),
    /** The turn the limit first stopped; it says the stop line. */
    stopTurn: text("stop_turn"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "slack_thread_bot_turns_pkey",
      columns: [
        table.workspaceId,
        table.teamId,
        table.channelId,
        table.threadTs,
      ],
    }),
  ],
);

// What the console and the rotator know about a workspace's App
// Configuration Token without opening it; the token pair itself is the
// workspace's `slack_config_token` secret. A deleted one stays; the
// workspace's next token is a new row.
export const slackConfigTokens = pgTable(
  "slack_config_tokens",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    state: text().$type<"active" | "needs_reentry">().notNull(),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    issuerUserId: text("issuer_user_id"),
    issuerTeamId: text("issuer_team_id"),
    previousIssuerUserId: text("previous_issuer_user_id"),
    issuerChangedAt: timestamp("issuer_changed_at", { withTimezone: true }),
    leaseId: uuid("lease_id"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    uniqueIndex("slack_config_tokens_workspace_uniq")
      .on(table.workspaceId)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "slack_config_tokens_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    check(
      "slack_config_tokens_state_check",
      sql`${table.state} IN ('active', 'needs_reentry')`,
    ),
    check(
      "slack_config_tokens_lease_check",
      sql`(${table.leaseId} IS NULL) = (${table.leaseUntil} IS NULL)`,
    ),
  ],
);

export const slackApps = pgTable(
  "slack_apps",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: text().$type<SlackAppKind>().notNull(),
    agentId: uuid("agent_id"),
    state: text().$type<SlackAppState>().notNull(),
    appId: text("app_id"),
    clientId: text("client_id"),
    redirectUrl: text("redirect_url").notNull(),
    eventsState: text("events_state")
      .$type<"pending" | "verified" | "failed">()
      .notNull()
      .default("pending"),
    eventsCheckedAt: timestamp("events_checked_at", { withTimezone: true }),
    eventsError: text("events_error"),
    /** The Request URL last sent to Slack; null until one is. */
    eventsUrl: text("events_url"),
    /**
     * When a request signed by this app last arrived, kept to within a
     * minute; null before any. Unlike events_state it also falls behind when Slack stops.
     */
    eventsReceivedAt: timestamp("events_received_at", { withTimezone: true }),
    /**
     * Why the app's manifest lacks what this build sends, from the last
     * check (a start of the API, a recheck or Finalize); null when it was
     * current or was never checked.
     */
    manifestSyncError: text(
      "manifest_sync_error",
    ).$type<SlackManifestSyncError>(),
    /** When Werft last compared or sent the manifest; null before any. */
    manifestSyncCheckedAt: timestamp("manifest_sync_checked_at", {
      withTimezone: true,
    }),
    /**
     * The scopes Slack granted the stored bot token (the install's answer,
     * refreshed by each start's manifest check); null when not known.
     */
    botScopes: text("bot_scopes").array(),
    /**
     * Who last went to Slack to approve the app, and who last came back with
     * it approved. No foreign key, as `created_by`; null before either, and on
     * an app last approved before these columns.
     */
    approvalStartedBy: uuid("approval_started_by"),
    approvalStartedAt: timestamp("approval_started_at", { withTimezone: true }),
    approvedBy: uuid("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdByTokenUser: text("created_by_token_user"),
    /** No foreign key: the row outlives the account; null for the CLI. */
    createdBy: uuid("created_by"),
    signingSecretRef: text("signing_secret_ref"),
    clientSecretRef: text("client_secret_ref"),
    botTokenRef: text("bot_token_ref"),
    /**
     * Why the agent's publish notice waits on its team's channel: `invite_needed`,
     * the app cannot join it and a person must invite it. Written with the
     * channel it was found for, and null with it; the agent list counts it
     * only while the team's channel is still that one.
     */
    noticeHold: text("notice_hold").$type<"invite_needed">(),
    noticeHoldChannelId: text("notice_hold_channel_id"),
    /**
     * Dedupe key of the introduction post that carries the publish notice.
     * Read across every app the agent has had, a deleted one included, so a
     * recreated app does not owe the notice again.
     */
    noticeOutboxKey: text("notice_outbox_key"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("slack_apps_app_id_key").on(table.appId),
    check(
      "slack_apps_notice_hold_check",
      sql`(${table.noticeHold} IS NULL) = (${table.noticeHoldChannelId} IS NULL) AND (${table.noticeHold} IS NULL OR ${table.noticeHold} = 'invite_needed')`,
    ),
    check(
      "slack_apps_events_state_check",
      sql`${table.eventsState} IN ('pending', 'verified', 'failed')`,
    ),
    uniqueIndex("slack_apps_live_agent_idx")
      .on(table.workspaceId, table.agentId)
      .where(
        sql`${table.kind} = 'agent' AND ${table.state} IN ('creating', 'created', 'deleting')`,
      ),
    uniqueIndex("slack_apps_live_link_idx")
      .on(table.workspaceId)
      .where(
        sql`${table.kind} = 'link' AND ${table.state} IN ('creating', 'created', 'deleting')`,
      ),
    foreignKey({
      name: "slack_apps_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    // `manual`, an app a person made, is a kind no release reads or writes any
    // more: a row of it stays as it is.
    check(
      "slack_apps_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList([...SLACK_APP_KIND_VALUES, "manual"]))})`,
    ),
    check(
      "slack_apps_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(SLACK_APP_STATE_VALUES))})`,
    ),
    check(
      "slack_apps_agent_check",
      sql`(${table.kind} = 'agent') = (${table.agentId} IS NOT NULL)`,
    ),
    check(
      "slack_apps_manifest_sync_error_check",
      sql`${table.manifestSyncError} IS NULL OR ${table.manifestSyncError} IN (${sql.raw(sqlList(SLACK_MANIFEST_SYNC_ERROR_VALUES))})`,
    ),
    check(
      "slack_apps_created_check",
      sql`${table.state} NOT IN ('created', 'deleting', 'deleted') OR (${table.appId} IS NOT NULL AND ${table.clientId} IS NOT NULL)`,
    ),
  ],
);

// One row per (team_id, event_id): Slack keeps `event_id` across its retries.
export const slackInboundEvents = pgTable(
  "slack_inbound_events",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id").notNull(),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    teamId: text("team_id").notNull(),
    appId: text("app_id").notNull(),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    eventSubtype: text("event_subtype"),
    eventTime: timestamp("event_time", { withTimezone: true }),
    status: text().$type<SlackInboundEventStatus>().notNull(),
    dropReason: text("drop_reason").$type<SlackInboundDropReason>(),
    payload: jsonb().$type<Record<string, unknown>>(),
    /**
     * A row dropped at the door: who posted it (bot_id, app_id, user) and its
     * subtypes, never its text, blocks or files. Null on rows that predate
     * it and on rows the `slack` role dropped.
     */
    dropFields: jsonb("drop_fields").$type<SlackInboundDropFields>(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * `<slack_app_id>:<channel>:<thread_ts ?? ts>`: the thread a message
     * belongs to. Null on dropped rows and on events outside a channel
     * message. The claim lines rows up by the channel in their payload
     * instead, one event of a channel at a time.
     */
    conversationKey: text("conversation_key"),
    /**
     * The event is a bot's (its payload names a bot_id), kept after the
     * payload is cleared. Null on rows intake dropped and on edits or deletes
     * marked where they arrived (none keeps a thread key; a worker's drop keeps
     * the flag and clears the key), and on rows an image before it wrote,
     * which the task clock reads as a person's.
     */
    fromBot: boolean("from_bot"),
    /** The Slack id of its writer; null as `fromBot` is, or if it names none. */
    authorUserId: text("author_user_id"),
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    /** Claims so far, lease expiries included. */
    attempts: integer().notNull().default(0),
    /** A failed attempt's backoff; unclaimable before it. */
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    /** A stop word alone, as intake read it; null from an older image. */
    stopWord: boolean("stop_word"),
    /** The next_attempt_at of a wait for a By The Way turn's end. */
    answerWaitUntil: timestamp("answer_wait_until", { withTimezone: true }),
    /**
     * The traceparent of the request that delivered the event, carried as
     * text to the session turn it becomes so the turn's trace links back to
     * it. Null without a request span, and on rows an older image wrote.
     */
    traceContext: text("trace_context"),
  },
  (table) => [
    // Per app: the event_id two apps of one team receive for one message is
    // not documented to differ, and each app's copy is its own work.
    unique("slack_inbound_events_app_event_key").on(table.appId, table.eventId),
    foreignKey({
      name: "slack_inbound_events_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "slack_inbound_events_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(SLACK_INBOUND_EVENT_STATUS_VALUES))})`,
    ),
    check(
      "slack_inbound_events_drop_reason_check",
      sql`${table.dropReason} IS NULL OR ${table.dropReason} IN (${sql.raw(sqlList(SLACK_INBOUND_DROP_REASON_VALUES))})`,
    ),
    // A received row keeps its payload for the handler; a settled one may
    // have it cleared (processed at once, failed after
    // SLACK_INBOUND_FAILED_PAYLOAD_RETENTION_MS); a dropped one never has it.
    check(
      "slack_inbound_events_payload_check",
      sql`(${table.status} = 'dropped') = (${table.dropReason} IS NOT NULL) AND (${table.status} <> 'received' OR ${table.payload} IS NOT NULL) AND (${table.status} <> 'dropped' OR ${table.payload} IS NULL)`,
    ),
    check(
      "slack_inbound_events_drop_fields_check",
      sql`${table.status} = 'dropped' OR ${table.dropFields} IS NULL`,
    ),
    check(
      "slack_inbound_events_conversation_check",
      sql`${table.status} <> 'dropped' OR ${table.conversationKey} IS NULL`,
    ),
    check(
      "slack_inbound_events_claim_check",
      sql`(${table.claimToken} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND (${table.status} = 'received' OR ${table.claimToken} IS NULL)`,
    ),
    index("slack_inbound_events_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'received'`),
    index("slack_inbound_events_conversation_idx")
      .on(table.conversationKey, table.eventTime, table.receivedAt)
      .where(sql`${table.status} = 'received'`),
    // A thread's events not from a bot, newest last: a task's clock.
    index("slack_inbound_events_thread_received_idx")
      .on(table.conversationKey, table.receivedAt)
      .where(
        sql`${table.conversationKey} IS NOT NULL AND ${table.fromBot} IS NOT TRUE`,
      ),
    index("slack_inbound_events_failed_payload_idx")
      .on(table.receivedAt)
      .where(sql`${table.status} = 'failed' AND ${table.payload} IS NOT NULL`),
  ],
);

// A Slack message someone deleted: where it was and when, never its text. A
// mark of a message nothing Werft keeps points at (knownSlackSource), and that
// is no post of an agent's, is removed SLACK_SOURCE_MARK_UNKNOWN_RETENTION_MS
// after `marked_at`, long enough for the message itself to arrive after its
// delete. An owner's mark (`admin_deleted`) is never removed: Slack still gives
// its message.
export const deletedSources = pgTable(
  "deleted_sources",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull(),
    markedAt: timestamp("marked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** `DELETED_SOURCE_REASON_VALUES`: kept for the audit, never checked. */
    reason: text()
      .$type<DeletedSourceReason>()
      .notNull()
      .default("slack_deleted"),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.teamId, table.channelId, table.ts],
    }),
    index("deleted_sources_marked_idx").on(table.markedAt),
    check(
      "deleted_sources_reason_check",
      sql`${table.reason} IN (${sql.raw(sqlList(DELETED_SOURCE_REASON_VALUES))})`,
    ),
  ],
);

// A Slack message someone edited, kept like a delete mark; a delete of the
// same message replaces it. Each edit moves both times on. The text of the
// last edit is held sealed only while the message itself may still come
// (edited-texts.ts).
export const editedSources = pgTable(
  "edited_sources",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }).notNull(),
    markedAt: timestamp("marked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    editedNonce: bytea("edited_nonce"),
    editedCiphertext: bytea("edited_ciphertext"),
  },
  (table) => [
    primaryKey({
      columns: [table.workspaceId, table.teamId, table.channelId, table.ts],
    }),
    index("edited_sources_marked_idx").on(table.markedAt),
    index("edited_sources_text_idx")
      .on(table.markedAt)
      .where(sql`${table.editedCiphertext} IS NOT NULL`),
    check(
      "edited_sources_text_check",
      sql`(${table.editedNonce} IS NULL) = (${table.editedCiphertext} IS NULL)`,
    ),
  ],
);

// How an agent answers in one place of a chat surface: a Slack channel of its
// app's install, or that install's DMs, which share one row with no channel id.
// Rows are revoked, never deleted; a write replaces the row and bumps
// `revision`. The install is the agent's own: the store takes it from the
// agent's live identity.
export const surfaceBindings = pgTable(
  "surface_bindings",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    surface: text().$type<"web" | "slack" | "api">().notNull().default("slack"),
    installationId: uuid("installation_id"),
    externalSurfaceId: text("external_surface_id"),
    surfaceKind: text("surface_kind").$type<
      "public_channel" | "private_channel" | "dm"
    >(),
    mode: text().$type<"off" | "on">().notNull(),
    /** `BINDING_LISTEN_VALUES`: a new channel listens to every message. */
    listen: text()
      .$type<"free" | "mention" | "off">()
      .notNull()
      .default("free"),
    /** M1's judgments per hour in the channel (`m1JudgmentsPerHourSchema`). */
    m1JudgmentsPerHour: integer("m1_judgments_per_hour")
      .notNull()
      .default(M1_JUDGMENTS_PER_HOUR_DEFAULT),
    /** The channel's ceiling; `surfaceCeilingSchema` split in two columns. */
    ceilingActions: text("ceiling_actions").array().notNull(),
    ceilingDisclosure: text("ceiling_disclosure")
      .$type<"full" | "summary">()
      .notNull(),
    home: boolean().notNull().default(false),
    /**
     * How the channel's threads hear of their turns, unless a link says.
     * Null: none picked, so its agent's rollout says (`reportModeOf`).
     */
    reportMode: text("report_mode").$type<ReportModeChoice>(),
    memoryWritePolicy: text("memory_write_policy")
      .$type<"deny" | "allow_explicit">()
      .notNull()
      .default("deny"),
    /**
     * Whether the channel's MCP calls may use the agent's own account, as a
     * manager of the agent set this channel. Null: no one set it, so the agent's
     * `agent_account_public_channels` says (`agentAccountOn`).
     */
    agentAccount: boolean("agent_account"),
    /**
     * When a guest in the channel paused the agent's account. Guests leaving do
     * not end it; only a manager of the agent turning the switch on does.
     */
    agentAccountGuestPausedAt: timestamp("agent_account_guest_paused_at", {
      withTimezone: true,
    }),
    status: text()
      .$type<
        | "ready"
        | "pending_approval"
        | "left"
        | "gone"
        | "partial"
        | "failed"
        | "revoked"
      >()
      .notNull()
      .default("ready"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /**
     * The newest join/leave of the channel (`slack_channel_lifecycle`, Slack's
     * own clock) the approval already knew of; 0 when there was none. A later
     * leave voids the approval, an earlier or equal one cannot. Null until
     * approved, and for an approval made before this column existed.
     */
    approvedLifecycleUs: bigint("approved_lifecycle_us", { mode: "number" }),
    muted: boolean().notNull().default(false),
    /** `surfaceMembershipSchema`; null until Slack was asked. */
    membership: text().$type<SurfaceMembershipState>(),
    membershipError: text("membership_error"),
    /**
     * Whether Slack last said another organization shares the channel (Slack
     * Connect), as of `externalSharedAt`. Observed, not set: no revision, no
     * receipt. While true, no post of the channel is held, whatever `listen`
     * says.
     */
    externalShared: boolean("external_shared").notNull().default(false),
    externalSharedAt: timestamp("external_shared_at", { withTimezone: true }),
    /**
     * The organizations Slack named on the channel then
     * (`SlackChannelShares`); null until it named them.
     */
    sharedOrganizations: text("shared_organizations").array(),
    /**
     * When the channel was last heard newly shared, or shared with one
     * organization more: work begun before it does not post there. Null on one
     * shared since before this was kept.
     */
    sharedSince: timestamp("shared_since", { withTimezone: true }),
    /**
     * Whether a manager of the agent turned on connected tools, and posting
     * files, here while another organization shares the channel.
     */
    sharedTools: boolean("shared_tools").notNull().default(false),
    sharedFiles: boolean("shared_files").notNull().default(false),
    /** A stop over the channel, `mode` off: when, by whom, why; until on. */
    emergencyStoppedAt: timestamp("emergency_stopped_at", {
      withTimezone: true,
    }),
    emergencyStoppedBy: uuid("emergency_stopped_by").references(() => users.id),
    emergencyStopReason: text("emergency_stop_reason"),
    /** `mode` as the stop found it; a member's turn-on goes back only to on. */
    emergencyStopPriorMode: text("emergency_stop_prior_mode"),
    /** When, by whom and where `listen` last changed; null until it did. */
    listenChangedAt: timestamp("listen_changed_at", { withTimezone: true }),
    listenChangedBy: uuid("listen_changed_by").references(() => users.id),
    listenChangedVia: text("listen_changed_via").$type<"slack" | "web">(),
    revision: integer().notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "surface_bindings_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "surface_bindings_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    // One live binding per channel of an install, and one DM row.
    uniqueIndex("surface_bindings_channel_live_uniq")
      .on(table.installationId, table.externalSurfaceId)
      .where(sql`${table.revokedAt} IS NULL`),
    uniqueIndex("surface_bindings_dm_live_uniq")
      .on(table.installationId)
      .where(sql`${table.surfaceKind} = 'dm' AND ${table.revokedAt} IS NULL`),
    uniqueIndex("surface_bindings_home_live_uniq")
      .on(table.agentId)
      .where(sql`${table.home} AND ${table.revokedAt} IS NULL`),
    index("surface_bindings_agent_idx").on(table.agentId),
    // A stopped channel is off, its stop says when and why, and the mode it
    // found is one a channel has (null on a row stopped before it was kept).
    check(
      "surface_bindings_emergency_stop_check",
      sql`(${table.emergencyStoppedAt} IS NULL) = (${table.emergencyStopReason} IS NULL) AND (${table.emergencyStoppedAt} IS NULL OR ${table.mode} = 'off') AND (${table.emergencyStopPriorMode} IS NULL OR ${table.emergencyStopPriorMode} IN ('off', 'on'))`,
    ),
    check(
      "surface_bindings_listen_changed_check",
      sql`num_nulls(${table.listenChangedAt}, ${table.listenChangedBy}, ${table.listenChangedVia}) IN (0, 3) AND ${table.listenChangedVia} IN ('slack', 'web')`,
    ),
    check(
      "surface_bindings_surface_check",
      sql`${table.surface} IN (${sql.raw(sqlList(SURFACE_KIND_VALUES))})`,
    ),
    check(
      "surface_bindings_surface_kind_check",
      sql`${table.surfaceKind} IN (${sql.raw(sqlList(SURFACE_CHANNEL_KIND_VALUES))})`,
    ),
    check(
      "surface_bindings_mode_check",
      sql`${table.mode} IN (${sql.raw(sqlList(BINDING_MODE_VALUES))})`,
    ),
    check(
      "surface_bindings_listen_check",
      sql`${table.listen} IN (${sql.raw(sqlList(BINDING_LISTEN_VALUES))})`,
    ),
    // `none` is a moved link's value only: no channel picks it.
    check(
      "surface_bindings_report_mode_check",
      sql`${table.reportMode} IN (${sql.raw(sqlList(REPORT_MODE_CHOICES))})`,
    ),
    check(
      "surface_bindings_ceiling_check",
      sql`${table.ceilingActions} <@ ${textArrayLiteral(SLACK_SURFACE_ACTION_VALUES)} AND ${table.ceilingDisclosure} IN (${sql.raw(sqlList(SURFACE_DISCLOSURE_VALUES))})`,
    ),
    check(
      "surface_bindings_memory_write_policy_check",
      sql`${table.memoryWritePolicy} IN (${sql.raw(sqlList(MEMORY_WRITE_POLICY_VALUES))})`,
    ),
    check(
      "surface_bindings_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(SURFACE_BINDING_STATUS_VALUES))})`,
    ),
    check(
      "surface_bindings_membership_check",
      sql`(${table.membership} IS NULL OR ${table.membership} IN (${sql.raw(sqlList(SURFACE_MEMBERSHIP_STATE_VALUES))})) AND (${table.membershipError} IS NULL OR ${table.membership} IS NOT NULL)`,
    ),
    check(
      "surface_bindings_revoked_check",
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`,
    ),
    // The DM row covers every DM, so it names no channel; a DM is never home.
    check(
      "surface_bindings_dm_check",
      sql`${table.surfaceKind} IS DISTINCT FROM 'dm' OR (${table.externalSurfaceId} IS NULL AND NOT ${table.home})`,
    ),
    // `ready` claims routing works: a slack row then has what routing reads.
    check(
      "surface_bindings_ready_check",
      sql`${table.surface} <> 'slack' OR ${table.status} <> 'ready' OR (${table.installationId} IS NOT NULL AND ${table.surfaceKind} IS NOT NULL AND (${table.externalSurfaceId} IS NOT NULL OR ${table.surfaceKind} = 'dm'))`,
    ),
    check(
      "surface_bindings_pending_check",
      sql`${table.status} <> 'pending_approval' OR (${table.surface} = 'slack' AND ${table.installationId} IS NOT NULL AND ${table.externalSurfaceId} IS NOT NULL AND ${table.surfaceKind} = 'private_channel' AND NOT ${table.home})`,
    ),
    // A channel Slack deleted is inactive and holds no approval or home; it
    // keeps its kind, which a join that brings it back reads.
    check(
      "surface_bindings_gone_check",
      sql`${table.status} <> 'gone' OR (${table.surface} = 'slack' AND ${table.installationId} IS NOT NULL AND ${table.externalSurfaceId} IS NOT NULL AND COALESCE(${table.surfaceKind} IN ('public_channel', 'private_channel'), false) AND NOT ${table.home} AND ${table.approvedAt} IS NULL AND ${table.approvedLifecycleUs} IS NULL)`,
    ),
    // A channel the bot left is inactive and holds no approval; COALESCE keeps
    // a NULL kind from passing the check as an unknown.
    check(
      "surface_bindings_left_check",
      sql`${table.status} <> 'left' OR (${table.surface} = 'slack' AND ${table.installationId} IS NOT NULL AND ${table.externalSurfaceId} IS NOT NULL AND COALESCE(${table.surfaceKind} = 'private_channel', false) AND NOT ${table.home} AND ${table.approvedAt} IS NULL AND ${table.approvedLifecycleUs} IS NULL)`,
    ),
    check("surface_bindings_revision_check", sql`${table.revision} >= 1`),
    check(
      "surface_bindings_m1_judgments_per_hour_check",
      sql`${table.m1JudgmentsPerHour} BETWEEN 1 AND ${sql.raw(String(M1_JUDGMENTS_PER_HOUR_MAX))}`,
    ),
  ],
);

/**
 * The newest join/leave Slack told us of per channel of an install, as
 * microseconds since the epoch (Slack's `event_ts` has no finer unit, and a
 * millisecond would tie two events). Kept apart from `surface_bindings` so
 * it outlives a revoked binding: those events carry no `ts`, so an old one
 * arriving late is told apart by this.
 */
export const slackChannelLifecycle = pgTable(
  "slack_channel_lifecycle",
  {
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    lastEventUs: bigint("last_event_us", { mode: "number" }).notNull(),
    /** The newest join and leave seen, whether or not Slack answered after. */
    lastJoinUs: bigint("last_join_us", { mode: "number" }),
    lastLeaveUs: bigint("last_leave_us", { mode: "number" }),
  },
  (table) => [
    primaryKey({
      name: "slack_channel_lifecycle_pk",
      columns: [table.installationId, table.channelId],
    }),
    foreignKey({
      name: "slack_channel_lifecycle_installation_fk",
      columns: [table.installationId],
      foreignColumns: [slackInstallations.id],
    }),
  ],
);

/**
 * When the scheduled check last looked at an agent's channel, so every replica
 * takes the one longest unseen next, also after a restart.
 */
export const slackChannelKindChecks = pgTable(
  "slack_channel_kind_checks",
  {
    installationId: uuid("installation_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    channelId: text("channel_id").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "slack_channel_kind_checks_pk",
      columns: [table.installationId, table.agentId, table.channelId],
    }),
  ],
);

/**
 * Temporary cache for the channel member check, kept 5 minutes
 * (`SLACK_MEMBER_CACHE_TTL_MS`): the Slack user ids `conversations.members`
 * answered and when, nothing a member wrote. A member event voids the list
 * (`invalidated_at`), and a read that began before that cannot write it back.
 */
export const slackChannelMemberCache = pgTable(
  "slack_channel_member_cache",
  {
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    memberIds: text("member_ids").array().notNull().default(sql`'{}'`),
    /** When the read that wrote `member_ids` ended; null after a void alone. */
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "slack_channel_member_cache_pk",
      columns: [table.installationId, table.channelId],
    }),
    foreignKey({
      name: "slack_channel_member_cache_installation_fk",
      columns: [table.installationId],
      foreignColumns: [slackInstallations.id],
    }).onDelete("cascade"),
    check(
      "slack_channel_member_cache_time_check",
      sql`${table.fetchedAt} IS NOT NULL OR ${table.invalidatedAt} IS NOT NULL`,
    ),
  ],
);

/**
 * One M1 judgment: a batch's, or one unmentioned reply's with what
 * the current path did with it beside. Slack ts, codes and ids only, never
 * a message's text, a reason in words or the model's answer, so a deleted
 * message's mark never waits for it. A reply's row is written with its
 * turn (or its hold, for one with no turn) and judged after: `outcome` empty
 * until then. Its calls are the conversation_calls rows of `call_key`.
 */
export const conversationJudgments = pgTable(
  "conversation_judgments",
  {
    id: uuid().$type<ConversationJudgmentId>().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").$type<ConversationId>().notNull(),
    grade: text().$type<JudgmentGrade>().notNull(),
    slackTeamId: text("slack_team_id").notNull(),
    slackChannelId: text("slack_channel_id").notNull(),
    // The ts of each message judged, oldest first; none once voided. The one a
    // `speak` answers is `target_ts`, never a place in this list.
    refs: text().array().notNull(),
    // What the judgment read, set when judged. On a reply still waiting: that of
    // its judgment that could not be read (`keepUnread`).
    sources: jsonb().$type<StoredSourceSet>(),
    // A batch's, emptied when the batch is purged; the record stays.
    judgmentBatchId: uuid("judgment_batch_id"),
    // A reply's input, emptied when a held one is removed.
    inputId: uuid("input_id").$type<ConversationInputId>(),
    releaseId: text("release_id"),
    callKey: text("call_key").$type<ConversationCallKey>(),
    /** Calls issued for it, each reserved and settled on its own. */
    attempts: integer().notNull().default(0),
    promptVersion: integer("prompt_version").notNull(),
    outcome: text().$type<JudgmentRecordOutcome>(),
    decision: text().$type<M1Decision>(),
    reason: text().$type<JudgmentRecordReason>(),
    ruleDecision: text("rule_decision").$type<JudgmentRuleDecision>(),
    ruleReason: text("rule_reason").$type<JudgmentRuleReason>(),
    // What became of the summary line a batch's judgment gave; null: none.
    summary: text().$type<M1SummaryOutcome>(),
    // The one message of refs a `speak` answers; null otherwise and before it.
    targetTs: text("target_ts"),
    // An `m1_to_task` speak's alone; null otherwise, and before it (`tell`).
    taskReplyKind: text("task_reply_kind").$type<TaskReplyKind>(),
    // What starting the thread's proposal came to, for a `start` reply; null
    // before the start is tried.
    startResult: text("start_result").$type<TaskProposalStartResult>(),
    // The agent's unasked turn made of it once the rollout was on: at most one.
    turnId: uuid("turn_id").$type<ConversationTurnId>(),
    // What became of it then: the turn's end, or why no turn was made.
    answer: text().$type<JudgmentAnswer>(),
    // The session whose work an `m1_to_task` reply was held for, as the
    // receive path read its thread; null on other grades and on records
    // written before it, read by the thread's links then.
    workSessionId: uuid("work_session_id"),
    // A reply's judge took it; one taken too long ago is given up.
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    // Till then its judge waits out a 429, holding no slot and no call place.
    waitingUntil: timestamp("waiting_until", { withTimezone: true }),
    // While the answer it decided on has not started: when it is taken for
    // lost, to be judged again. A judgment being made again keeps it.
    answerDueAt: timestamp("answer_due_at", { withTimezone: true }),
    // What became of an answer taken for lost; null: none was.
    answerResume: text("answer_resume").$type<AnswerResume>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    judgedAt: timestamp("judged_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "conversation_judgments_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "conversation_judgments_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_judgments_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "conversation_judgments_batch_fk",
      columns: [table.judgmentBatchId],
      foreignColumns: [judgmentBatches.id],
    }).onDelete("set null"),
    foreignKey({
      name: "conversation_judgments_input_fk",
      columns: [table.inputId],
      foreignColumns: [conversationInputs.id],
    }).onDelete("set null"),
    // A delete of the conversation's records takes the turn and keeps the
    // judgment's record, as it keeps a batch's.
    foreignKey({
      name: "conversation_judgments_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("set null"),
    check(
      "conversation_judgments_grade_check",
      sql`${table.grade} IN (${sql.raw(sqlList(JUDGMENT_GRADE_VALUES))})`,
    ),
    check(
      "conversation_judgments_slack_check",
      sql`${table.slackTeamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND CASE WHEN ${table.outcome} = 'voided' THEN cardinality(${table.refs}) = 0 AND ${table.sources} IS NULL AND ${table.inputId} IS NULL ELSE cardinality(${table.refs}) >= 1 END`,
    ),
    // Judged all at once, and a reason of the outcome's own set: the model's
    // six for a judged one, or a target reason for a judged `quiet`. Of the
    // rest only a reply whose judgment could not be read may speak. A voided one keeps no decision and, above, no place of
    // what it read.
    check(
      "conversation_judgments_verdict_check",
      sql`CASE ${table.outcome}
        WHEN 'judged' THEN ${table.decision} IN (${sql.raw(sqlList(M1_DECISION_VALUES))}) AND (${table.reason} IN (${sql.raw(sqlList(M1_MODEL_REASON_VALUES))}) OR (${table.decision} = 'quiet' AND ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_TARGET_REASON_VALUES))})))
        WHEN 'not_called' THEN ${table.decision} = 'quiet' AND ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_NOT_CALLED_REASON_VALUES.map(storedReason)))})
        WHEN 'failed' THEN ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_FAILED_REASON_VALUES))}) AND (${table.decision} = 'quiet' OR (${table.decision} = 'speak' AND ${table.reason} = 'malformed' AND ${table.grade} IN ('m1', 'm1_engaged')))
        WHEN 'voided' THEN ${table.decision} IS NULL AND ${table.reason} IN (${sql.raw(sqlList(JUDGMENT_VOIDED_REASON_VALUES))})
        ELSE ${table.outcome} IS NULL AND ${table.decision} IS NULL AND ${table.reason} IS NULL
      END AND (${table.outcome} IS NULL) = (${table.judgedAt} IS NULL)`,
    ),
    // A batch is written judged and has no current path beside it; a reply
    // has the rule's answer, or none when it makes no turn.
    check(
      "conversation_judgments_rule_check",
      sql`CASE WHEN ${table.grade} = 'buffer_m1'
        THEN ${table.ruleDecision} IS NULL AND ${table.ruleReason} IS NULL AND ${table.outcome} IS NOT NULL
        ELSE ${table.ruleDecision} IN (${sql.raw(sqlList(JUDGMENT_RULE_DECISION_VALUES))}) AND ${table.ruleReason} IN (${sql.raw(sqlList(JUDGMENT_RULE_REASON_VALUES))}) AND (${table.ruleDecision} = 'none') = (${table.grade} = 'm1_engaged')
      END`,
    ),
    check(
      "conversation_judgments_call_check",
      sql`${table.attempts} >= 0 AND (${table.callKey} IS NULL OR ${table.callKey} ~ '^[A-Za-z0-9_-]{1,128}:m1$') AND (${table.attempts} = 0 OR ${table.callKey} IS NOT NULL)`,
    ),
    // Only a batch's answered judgment gives a summary line.
    check(
      "conversation_judgments_summary_check",
      sql`${table.summary} IS NULL OR (${table.summary} IN (${sql.raw(sqlList(M1_SUMMARY_OUTCOME_VALUES))}) AND ${table.grade} = 'buffer_m1' AND ${table.outcome} = 'judged')`,
    ),
    // Only a judgment that spoke names what it answers, one it judged; a
    // turn and its end follow from that alone.
    check(
      "conversation_judgments_answer_check",
      sql`(${table.targetTs} IS NULL OR (${table.outcome} IN ('judged', 'failed') AND ${table.decision} = 'speak' AND ${table.targetTs} = ANY(${table.refs})) IS TRUE) AND (${table.turnId} IS NULL OR ${table.targetTs} IS NOT NULL) AND (${table.answer} IS NULL OR (${table.targetTs} IS NOT NULL AND ${table.answer} IN (${sql.raw(sqlList(JUDGMENT_ANSWER_VALUES))})))`,
    ),
    // `btw` and `tell` are a reply of work going on's; `start`, a reply of a
    // thread with an open proposal, the agent's took-part grade.
    check(
      "conversation_judgments_task_reply_kind_check",
      sql`${table.taskReplyKind} IS NULL OR (${table.taskReplyKind} IN (${sql.raw(sqlList(TASK_REPLY_KIND_VALUES))}) AND (${table.taskReplyKind} = 'start') = (${table.grade} = 'm1_engaged') AND ${table.grade} IN ('m1_to_task', 'm1_engaged') AND ${table.outcome} = 'judged' AND ${table.decision} = 'speak')`,
    ),
    check(
      "conversation_judgments_start_result_check",
      sql`${table.startResult} IS NULL OR (${table.startResult} IN (${sql.raw(sqlList(TASK_PROPOSAL_START_RESULT_VALUES))}) AND ${table.taskReplyKind} IS NOT DISTINCT FROM 'start')`,
    ),
    check(
      "conversation_judgments_answer_resume_check",
      sql`${table.answerResume} IN (${sql.raw(sqlList(ANSWER_RESUME_VALUES))})`,
    ),
    index("conversation_judgments_answer_due_idx")
      .on(table.answerDueAt)
      .where(sql`${table.answerDueAt} IS NOT NULL`),
    // One unasked turn per judgment.
    uniqueIndex("conversation_judgments_turn_uniq")
      .on(table.turnId)
      .where(sql`${table.turnId} IS NOT NULL`),
    // A reply is judged once.
    uniqueIndex("conversation_judgments_input_uniq")
      .on(table.inputId)
      .where(sql`${table.inputId} IS NOT NULL`),
    // The replies waiting for their judge.
    index("conversation_judgments_waiting_idx")
      .on(table.createdAt)
      .where(sql`${table.outcome} IS NULL`),
    // A channel's records, newest last: its counts and the M1 cap's window.
    index("conversation_judgments_channel_idx").on(
      table.agentId,
      table.slackTeamId,
      table.slackChannelId,
      table.createdAt,
    ),
    index("conversation_judgments_batch_idx")
      .on(table.judgmentBatchId)
      .where(sql`${table.judgmentBatchId} IS NOT NULL`),
    index("conversation_judgments_conversation_idx").on(table.conversationId),
  ],
);

/** Why a session link closed: done, cancelled, failed, or left idle. */
export const SESSION_LINK_CLOSED_REASONS = [
  "completed",
  "cancelled",
  "failed",
  "abandoned",
] as const;
export type SessionLinkClosedReason =
  (typeof SESSION_LINK_CLOSED_REASONS)[number];

export const sessionLinks = pgTable(
  "session_links",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").references(() => sessions.id),
    surface: text().$type<"slack">().notNull().default("slack"),
    installationId: uuid("installation_id").notNull(),
    surfaceBindingId: uuid("surface_binding_id")
      .notNull()
      .references(() => surfaceBindings.id),
    surfaceRef: text("surface_ref").notNull(),
    channelId: text("channel_id").notNull(),
    threadId: text("thread_id").notNull(),
    /**
     * The message whose turn opens the session: its other event (Slack sends
     * a mention as `app_mention` and as `message`) replays that turn.
     */
    openedByTs: text("opened_by_ts").notNull(),
    agentId: uuid("agent_id").notNull(),
    releaseId: text("release_id").notNull(),
    role: text().$type<"primary" | "mirror">().notNull().default("primary"),
    /** Retired: v0.6.21 still reads it. The three columns below say it. */
    visibility: text().$type<"full" | "summary">().notNull().default("full"),
    /** Null: the binding's `report_mode`. Gates replies, failures and notices. */
    reportMode: text("report_mode").$type<SessionLinkReportMode>(),
    /** Whether an input asked from the web or the API shows in the thread. */
    mirrorInstructions: boolean("mirror_instructions").notNull().default(true),
    /** Whether approval cards and questions go to the thread. */
    postPrompts: boolean("post_prompts").notNull().default(true),
    muted: boolean().notNull().default(false),
    revision: integer().notNull().default(1),
    /**
     * The Slack outbox's mark: every turn up to this sequence needs nothing
     * more from it, so its pass reads only the turns after.
     */
    answeredThrough: integer("answered_through").notNull().default(0),
    /**
     * A thread that hears only of its work's ends takes what the engine says
     * after a turn from here on: for one older than the column, when that was
     * added, so no answer from before is posted late.
     */
    afterTurnSince: timestamp("after_turn_since", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /**
     * Set when the link's work ends; the row stays as the thread's history.
     * Null while open. `revoked_at` is not a close: it keeps the thread blocked.
     */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedReason: text("closed_reason").$type<SessionLinkClosedReason>(),
  },
  (table) => [
    foreignKey({
      name: "session_links_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "session_links_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "session_links_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    // One open link per thread and per session; closed ones are history.
    uniqueIndex("session_links_open_surface_ref_uniq")
      .on(table.installationId, table.surfaceRef)
      .where(sql`${table.closedAt} IS NULL`),
    uniqueIndex("session_links_open_session_uniq")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL AND ${table.closedAt} IS NULL`),
    // Links closed lately, which still take the follow-ups of answers
    // stored before they closed (afterTurnReplies).
    index("session_links_recent_closed_idx")
      .on(table.closedAt)
      .where(sql`${table.closedAt} IS NOT NULL`),
    // A thread's closed links, where a stop's message replayed after its
    // link closed is found done.
    index("session_links_closed_surface_ref_idx")
      .on(table.installationId, table.surfaceRef)
      .where(sql`${table.closedAt} IS NOT NULL`),
    // A thread's open task session, which the turn list reads per turn.
    index("session_links_open_thread_idx")
      .on(table.workspaceId, table.agentId, table.channelId, table.threadId)
      .where(
        sql`${table.sessionId} IS NOT NULL AND ${table.closedAt} IS NULL AND ${table.revokedAt} IS NULL`,
      ),
    check(
      "session_links_closed_check",
      sql`(${table.closedAt} IS NULL) = (${table.closedReason} IS NULL)`,
    ),
    check(
      "session_links_closed_reason_check",
      sql`${table.closedReason} IN (${sqlLiterals(SESSION_LINK_CLOSED_REASONS)})`,
    ),
    check("session_links_surface_check", sql`${table.surface} = 'slack'`),
    check(
      "session_links_role_check",
      sql`${table.role} IN (${sqlLiterals(SESSION_LINK_ROLE_VALUES)})`,
    ),
    check(
      "session_links_visibility_check",
      sql`${table.visibility} IN ('full', 'summary')`,
    ),
    check(
      "session_links_report_mode_check",
      sql`${table.reportMode} IS NULL OR ${table.reportMode} IN (${sqlLiterals(SESSION_LINK_REPORT_MODE_VALUES)})`,
    ),
    check("session_links_revision_check", sql`${table.revision} >= 1`),
  ],
);
retireColumns(sessionLinks, "visibility");

// What the `slack` role sends: a linked turn's answer, its failure or input
// notice, and refusals. A row whose send was under way when its lease ran out
// becomes `uncertain` and is never sent again.
export const slackOutbox = pgTable(
  "slack_outbox",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id").notNull(),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    installationId: uuid("installation_id").notNull(),
    kind: text().$type<SurfaceOutboxKind>().notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    slackUserId: text("slack_user_id"),
    sessionId: uuid("session_id").references(() => sessions.id),
    /** The session link this row reports to; null on rows written before it. */
    sessionLinkId: uuid("session_link_id"),
    /** The text before Slack controls are escaped, and the link it carries. */
    body: jsonb().$type<SurfaceOutboxBody>().notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: text().$type<SurfaceOutboxStatus>().notNull().default("pending"),
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    /** Claims so far. */
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    slackTs: text("slack_ts"),
    errorCode: text("error_code"),
    /** The first of the row's own errors since a try ended without one. */
    rowErrorSince: timestamp("row_error_since", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Send order: rows enqueued within one clock tick still go in order.
    seq: bigserial({ mode: "number" }).notNull(),
    // A sent card's redraws once its request moves on:
    // `due` to redraw, `settled` once an end state went out, `abandoned` when
    // Slack will take no more edits.
    settleState: text("settle_state"),
    /** What the posted card shows now: `open`, `reject_only` or an end state. */
    settleRendered: text("settle_rendered"),
    /** Set just before an edit; left behind, its outcome is unknown. */
    settleInflightAt: timestamp("settle_inflight_at", { withTimezone: true }),
    settleUncertainRev: integer("settle_uncertain_rev").notNull().default(0),
    settleUncertainLatestAt: timestamp("settle_uncertain_latest_at", {
      withTimezone: true,
    }),
    settleClaimToken: uuid("settle_claim_token"),
    settleLeaseExpiresAt: timestamp("settle_lease_expires_at", {
      withTimezone: true,
    }),
    settleAttempts: integer("settle_attempts").notNull().default(0),
    settleNextAt: timestamp("settle_next_at", { withTimezone: true }),
    settleError: text("settle_error"),
    /** The sources of the turn the row answers or tells of; null for none. */
    sources: jsonb().$type<StoredSourceSet>(),
    /** That turn's public id; null for none, and on rows written before it. */
    sourcesTurn: integer("sources_turn"),
    /** The web input an `input_mirror` row shows in Slack; set on it alone. */
    inputId: uuid("input_id").$type<ConversationInputId>(),
    /**
     * An `input_mirror` row's own value, sent as its post's message
     * metadata; a send again is a new row with a new one.
     */
    correlationId: uuid("correlation_id").$type<SlackMirrorCorrelationId>(),
    /**
     * Set while the row waits for this web input's Slack post: it goes into
     * the thread that post is in, which has no ts yet. Cleared when the post
     * is known, the thread written in; left on a row closed unsent.
     */
    heldForInputId: uuid("held_for_input_id").$type<ConversationInputId>(),
    /** The message a `progress` or `handoff_line` row updates; set on those alone. */
    progressKey: text("progress_key"),
    /**
     * The post such a row's send edits, read as it began; null when it
     * posts. A sent row whose `slack_ts` differs put the message up again.
     */
    progressTs: text("progress_ts"),
    /**
     * The conversation turn a `conversation_reply` row answers, or a
     * `task_proposal` row's proposal was made in; set on those alone. No
     * foreign key: deleting conversation records takes a row whose turn is gone.
     */
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
  },
  (table) => [
    unique("slack_outbox_dedupe_key").on(table.dedupeKey),
    index("slack_outbox_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
    check(
      "slack_outbox_settle_state_check",
      sql`${table.settleState} IN ('due', 'settled', 'abandoned')`,
    ),
    check(
      "slack_outbox_settle_claim_check",
      sql`(${table.settleClaimToken} IS NULL) = (${table.settleLeaseExpiresAt} IS NULL)`,
    ),
    // The cards a redraw may still be owed: few, as an end state leaves it.
    index("slack_outbox_settle_idx")
      .on(table.settleNextAt)
      .where(
        sql`(${table.kind} IN ('input_notice', 'task_proposal', 'routine_proposal', 'channel_introduction', 'look_around_proposal') OR ${table.body} ->> 'wait_id' IS NOT NULL OR ${table.body} ->> 'called' IS NOT NULL OR (${table.body} ? 'tells' AND ${table.progressKey} IS NULL AND ${table.kind} <> 'reply' AND (${table.kind} <> 'notice' OR ${table.body} ? 'by_dm'))) AND ${table.status} = 'sent' AND ${table.settleState} IS DISTINCT FROM 'abandoned' AND (${table.settleState} IS DISTINCT FROM 'settled' OR ${table.settleUncertainLatestAt} IS NOT NULL)`,
      ),
    foreignKey({
      name: "slack_outbox_session_link_fk",
      columns: [table.sessionLinkId],
      foreignColumns: [sessionLinks.id],
    }),
    foreignKey({
      name: "slack_outbox_input_fk",
      columns: [table.inputId],
      foreignColumns: [conversationInputs.id],
    }),
    check(
      "slack_outbox_input_check",
      sql`(${table.kind} = 'input_mirror') = (${table.inputId} IS NOT NULL)`,
    ),
    foreignKey({
      name: "slack_outbox_held_for_input_fk",
      columns: [table.heldForInputId],
      foreignColumns: [conversationInputs.id],
    }),
    // A mirror is never held for itself or another input.
    check(
      "slack_outbox_correlation_check",
      sql`(${table.correlationId} IS NULL OR ${table.kind} = 'input_mirror') AND (${table.heldForInputId} IS NULL OR ${table.kind} <> 'input_mirror')`,
    ),
    // The replies that name who is waited for, or are owed a redraw.
    index("slack_outbox_foot_idx")
      .on(table.settleNextAt)
      .where(
        sql`${table.kind} = 'reply' AND ${table.status} = 'sent' AND (${table.settleState} = 'due' OR ${table.settleUncertainLatestAt} IS NOT NULL OR ${table.settleRendered} LIKE 'foot:wait:%')`,
      ),
    // The rows waiting for an input's post, which its settle releases.
    index("slack_outbox_held_idx")
      .on(table.heldForInputId)
      .where(sql`${table.heldForInputId} IS NOT NULL`),
    // The mirrors in flight or uncertain a post Slack sends back may name.
    index("slack_outbox_correlation_idx")
      .on(table.correlationId)
      .where(
        sql`${table.correlationId} IS NOT NULL AND ${table.status} IN ('sending', 'uncertain')`,
      ),
    foreignKey({
      name: "slack_outbox_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "slack_outbox_kind_check",
      sql`${table.kind} IN (${sqlLiterals(SURFACE_OUTBOX_KIND_VALUES)})`,
    ),
    // A conversation's answer and a task or routine proposed in one have a
    // turn, no session, and go in a thread, or say they are of a DM's own
    // talk, which is in none; an introduction to a channel goes
    // at the top of it, with the turn that wrote it, or none for the fixed
    // greeting of a team with no budget.
    check(
      "slack_outbox_conversation_reply_check",
      sql`((${table.kind} IN ('conversation_reply', 'task_proposal', 'routine_proposal', 'channel_introduction')) = (${table.conversationTurnId} IS NOT NULL) OR ${table.kind} = 'channel_introduction') AND (${table.kind} NOT IN ('conversation_reply', 'task_proposal', 'routine_proposal') OR (${table.sessionId} IS NULL AND ${table.sessionLinkId} IS NULL AND (${table.threadTs} <> '' OR ${table.body} @> '{"in_talk": true}'::jsonb))) AND (${table.kind} <> 'channel_introduction' OR (${table.sessionId} IS NULL AND ${table.sessionLinkId} IS NULL AND ${table.threadTs} = ''))`,
    ),
    check(
      "slack_outbox_progress_check",
      sql`(${table.kind} IN ('progress', 'handoff_line')) = (${table.progressKey} IS NOT NULL) AND (${table.progressTs} IS NULL OR ${table.progressKey} IS NOT NULL)`,
    ),
    // A progress message's rows, read whenever one of them is claimed.
    index("slack_outbox_progress_idx")
      .on(table.installationId, table.progressKey, table.seq)
      .where(sql`${table.progressKey} IS NOT NULL`),
    check(
      "slack_outbox_status_check",
      sql`${table.status} IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'voided_by_delete')`,
    ),
    // slackOutboxChannelRefused: no row names a Slack user as its channel
    // but an approval wait's, an agent manager's and a publisher's direct
    // message (and a model notice's, which fails at send).
    check(
      "slack_outbox_channel_check",
      sql`${table.channelId} !~ '^[UW]' OR ${table.kind} IN ('model_notice', 'approval_dm', 'agent_admin_dm', 'publish_dm', 'finish_dm')`,
    ),
    check(
      "slack_outbox_user_check",
      sql`(${table.kind} = 'notice') = (${table.slackUserId} IS NOT NULL)`,
    ),
    check(
      "slack_outbox_claim_check",
      // A claimed row stays `pending` until its send begins.
      sql`(${table.claimToken} IS NULL) = (${table.leaseExpiresAt} IS NULL) AND (${table.status} IN ('pending', 'sending') OR ${table.claimToken} IS NULL) AND (${table.status} <> 'sending' OR ${table.claimToken} IS NOT NULL)`,
    ),
    index("slack_outbox_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    index("slack_outbox_sending_idx")
      .on(table.leaseExpiresAt)
      .where(sql`${table.status} = 'sending'`),
    index("slack_outbox_session_idx").on(table.sessionId),
    index("slack_outbox_installation_idx").on(table.installationId),
    // Which post a Slack delete was of (ownPost).
    index("slack_outbox_post_idx")
      .on(table.channelId, table.slackTs)
      .where(sql`${table.slackTs} IS NOT NULL`),
    // The input_fk check on every conversation_inputs delete (the judgment
    // buffer's purge) reads this rather than the whole outbox.
    index("slack_outbox_input_idx")
      .on(table.inputId)
      .where(sql`${table.inputId} IS NOT NULL`),
    index("slack_outbox_uncertain_idx")
      .on(table.seq)
      .where(sql`${table.status} = 'uncertain' AND ${table.kind} = 'reply'`),
    // The conversation answers Slack never confirmed.
    index("slack_outbox_unsure_idx")
      .on(table.seq)
      .where(
        sql`${table.status} = 'uncertain' AND ${table.kind} = 'conversation_reply'`,
      ),
    index("slack_outbox_row_error_idx")
      .on(table.status)
      .where(sql`${table.errorCode} = 'row_error'`),
    // A post of a session attached to a thread, or a line to its requester,
    // that did not go: told of, or sent after all (attached-outbox-rows.ts).
    index("slack_outbox_attached_end_idx")
      .on(table.createdAt)
      .where(
        sql`${table.sessionLinkId} IS NULL AND ${table.kind} IN ('thread_post', 'notice') AND ${table.status} IN ('failed', 'uncertain')`,
      ),
  ],
);

// The thread status the `slack` role last sent for a session link, and what
// changed since. Writes that change a session's state raise dirty_rev from
// triggers (migration 0225); one writer at a time, under the lease, sends the
// status computed after the last change.
export const slackThreadStatus = pgTable(
  "slack_thread_status",
  {
    sessionLinkId: uuid("session_link_id")
      .primaryKey()
      .references(() => sessionLinks.id, { onDelete: "cascade" }),
    dirtyRev: bigint("dirty_rev", { mode: "number" }).notNull().default(1),
    sentRev: bigint("sent_rev", { mode: "number" }).notNull().default(0),
    /** Null until a send succeeds; differs from every computed status. */
    sentStatus: text("sent_status"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    nextAt: timestamp("next_at", { withTimezone: true }),
    /** Set just before a send; left behind, its outcome is unknown. */
    inflightAt: timestamp("inflight_at", { withTimezone: true }),
    uncertainRev: integer("uncertain_rev").notNull().default(0),
    uncertainLatestAt: timestamp("uncertain_latest_at", { withTimezone: true }),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    disabledReason: text("disabled_reason"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "slack_thread_status_claim_check",
      sql`(${table.claimToken} IS NULL) = (${table.leaseExpiresAt} IS NULL)`,
    ),
    check(
      "slack_thread_status_disabled_check",
      sql`(${table.disabledReason} IS NULL) = (${table.disabledAt} IS NULL)`,
    ),
    index("slack_thread_status_reconciled_idx").on(table.reconciledAt),
  ],
);
