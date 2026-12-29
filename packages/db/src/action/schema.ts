import {
  OPEN_PUSH_REQUEST_STATES,
  PULL_REQUEST_STAGE_VALUES,
  PUSH_APPROVAL_BASIS_VALUES,
  PUSH_INTENT_REFUSAL_VALUES,
  PUSH_INTENT_STATUS_VALUES,
  PUSH_REQUEST_FLOW_VALUES,
  PUSH_REQUEST_ORIGIN_VALUES,
  PUSH_REQUEST_STATE_VALUES,
  SESSION_PUSH_STATE_VALUES,
  WAITING_PUSH_INTENT_STATUSES,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, receipts, sessions, turns } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

// A row opened from a push request names it; the alpha columns stay as
// they were.
export const pullRequests = pgTable(
  "pull_requests",
  {
    sessionId: uuid("session_id").references(() => sessions.id),
    url: text().notNull(),
    pushRequestId: uuid("push_request_id").references(() => pushRequests.id),
    ownerId: text("owner_id"),
    repositoryId: text("repository_id"),
    number: integer(),
    head: text(),
    base: text(),
    receiptId: uuid("receipt_id").references(() => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.url] }),
    uniqueIndex("pull_requests_push_request_idx").on(table.pushRequestId),
  ],
);

// The branches and tags a session's pushes sent to GitHub, each written ahead
// of its send. It says the session pushed the branch and who had asked for it.
export const sessionPushes = pgTable(
  "session_pushes",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    // Null for a push an earlier version made.
    turnSequence: integer("turn_sequence"),
    // The `git push` it was a part of, which its receipt names too.
    requestId: text("request_id").notNull(),
    actor: jsonb().notNull(),
    repositoryId: text("repository_id").notNull(),
    // `refs/heads/<branch>` or `refs/tags/<tag>`.
    ref: text().notNull(),
    // Null when the ref was new.
    previousCommit: text("previous_commit"),
    // Null when the push deleted the ref.
    commit: text(),
    // `sent` until its end is known: from the answer, or else from GitHub
    // asked later (push-looks.ts) or a person who looked.
    state: text().notNull().default("sent"),
    reason: text(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // Set ahead of asking GitHub to open a pull request of this push, and
    // cleared once it is known whether one was.
    pullRequestSentAt: timestamp("pull_request_sent_at", {
      withTimezone: true,
    }),
    // When GitHub was last asked what became of either.
    askedAt: timestamp("asked_at", { withTimezone: true }),
    // Set again and again while it is being sent (push-state.ts).
    sendingAt: timestamp("sending_at", { withTimezone: true }),
    // `pushed` or `refused`: what GitHub answered after `state` had been
    // written, where that says otherwise. The state and its receipt stay. It
    // is `unconfirmed` for `pushed` until GitHub says the ref has the commit.
    laterAnswer: text("later_answer"),
  },
  (table) => [
    index("session_pushes_session_idx").on(table.sessionId, table.sentAt),
    index("session_pushes_ref_idx").on(
      table.sessionId,
      table.repositoryId,
      table.ref,
    ),
    index("session_pushes_look_idx")
      .on(table.sentAt)
      .where(
        sql`${table.state} = 'sent' OR ${table.pullRequestSentAt} IS NOT NULL OR ${table.laterAnswer} = 'unconfirmed'`,
      ),
    check(
      "session_pushes_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(SESSION_PUSH_STATE_VALUES))}) AND (${table.state} = 'sent') = (${table.endedAt} IS NULL)`,
    ),
  ],
);

// contract: the three tables below are of push approval, which an earlier
// version had. What they recorded is in `session_pushes`; no code reads them,
// and only a session's purge writes them, to delete its rows. v0.7.0 is their
// last user, so a later release drops them.

// A Slack push approval's follow-up turn, held while the session had a turn
// running.
export const pushFollowUps = pgTable("push_follow_ups", {
  pushRequestId: uuid("push_request_id")
    .primaryKey()
    .references((): AnyPgColumn => pushRequests.id, { onDelete: "cascade" }),
  sessionId: uuid("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" }),
  message: text().notNull(),
});

// A session result the platform may push to `agent/<session-id>` once a human
// approves it. The commit is pinned when the request is made, so what is
// approved is what is pushed, however far the session moves on.
export const pushRequests = pgTable(
  "push_requests",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    repositoryId: text("repository_id").notNull(),
    checkpointRevision: integer("checkpoint_revision").notNull(),
    gitCommit: text("git_commit").notNull(),
    targetBranch: text("target_branch").notNull(),
    state: text().notNull().default("requested"),
    requestedBy: jsonb("requested_by").notNull(),
    requestReceiptId: uuid("request_receipt_id")
      .notNull()
      .references(() => receipts.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    decidedBy: jsonb("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionReason: text("decision_reason"),
    decisionReceiptId: uuid("decision_receipt_id").references(
      () => receipts.id,
    ),
    pushStartedAt: timestamp("push_started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    pushError: jsonb("push_error"),
    pushReceiptId: uuid("push_receipt_id").references(() => receipts.id),
    repositoryBinding: text("repository_binding"),
    pushAttempts: integer("push_attempts").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    // Null on rows from before these and while undecided. A `policy`
    // approval is judged again before it runs; a person's stands.
    approvalBasis: text("approval_basis"),
    approvalSettingsRevision: integer("approval_settings_revision"),
    // `intent`: made by the intent runner from a revision a finished turn
    // pinned, so the latest-checkpoint rules do not apply to it.
    origin: text().notNull().default("direct"),
    // Fixed at creation; the install setting never decides it later.
    flow: text().notNull().default("legacy"),
    // Filled and run by the pull-request drain; the same-target check reads
    // `pr_state` here so a later push waits for an unfinished PR stage.
    pullRequestIntent: jsonb("pull_request_intent"),
    prState: text("pr_state"),
    // The pull-request drain's claim: the token fences every write of a
    // dropped claim; `pr_next_attempt_at` is the backoff after a forge error.
    prClaimToken: uuid("pr_claim_token"),
    prLeaseExpiresAt: timestamp("pr_lease_expires_at", { withTimezone: true }),
    prAttempts: integer("pr_attempts").notNull().default(0),
    prNextAttemptAt: timestamp("pr_next_attempt_at", { withTimezone: true }),
    // A public code and detail for the stage's end (`head_moved`, ...).
    prError: text("pr_error"),
    prErrorDetails: jsonb("pr_error_details"),
    // When the stage ended without a pull request: the session's next turn is
    // told of what failed since the one before it began.
    prEndedAt: timestamp("pr_ended_at", { withTimezone: true }),
    // Which pull request, at which head commit, the drain verified. Only the
    // drain's path writes these; a row saved by the public open is unverified.
    prVerifiedNumber: integer("pr_verified_number"),
    prVerifiedHeadSha: text("pr_verified_head_sha"),
  },
  (table) => [
    index("push_requests_pr_drain_idx")
      .on(table.prState, table.prNextAttemptAt)
      .where(sql`${table.prState} IN ('due','opening')`),
    check(
      "push_requests_origin_check",
      sql`${table.origin} IN (${sql.raw(sqlList(PUSH_REQUEST_ORIGIN_VALUES))})`,
    ),
    check(
      "push_requests_flow_check",
      sql`${table.flow} IN (${sql.raw(sqlList(PUSH_REQUEST_FLOW_VALUES))})`,
    ),
    check(
      "push_requests_pr_state_check",
      sql`${table.prState} IS NULL OR ${table.prState} IN (${sql.raw(sqlList(PULL_REQUEST_STAGE_VALUES))})`,
    ),
    index("push_requests_pr_open_idx")
      .on(table.sessionId, table.repositoryId, table.targetBranch)
      .where(sql`${table.prState} IN ('due','opening')`),
    check(
      "push_requests_approval_basis_check",
      sql`${table.approvalBasis} IS NULL OR ${table.approvalBasis} IN (${sql.raw(sqlList(PUSH_APPROVAL_BASIS_VALUES))})`,
    ),
    check(
      "push_requests_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(PUSH_REQUEST_STATE_VALUES))})`,
    ),
    check(
      "push_requests_git_commit_check",
      sql`${table.gitCommit} ~ '^[0-9a-f]{40}$'`,
    ),
    check(
      "push_requests_checkpoint_revision_check",
      sql`${table.checkpointRevision} >= 0`,
    ),
    check(
      "push_requests_target_branch_check",
      sql`${table.targetBranch} = 'agent/' || ${table.sessionId}::text OR ${table.targetBranch} ~ ('^agent/' || ${table.sessionId}::text || '-[a-z0-9][a-z0-9-]{0,39}$')`,
    ),
    check(
      "push_requests_decision_check",
      sql`(${table.state} = 'requested') = (${table.decidedAt} IS NULL) AND (${table.decidedAt} IS NULL) = (${table.decidedBy} IS NULL) AND (${table.decidedAt} IS NULL) = (${table.decisionReceiptId} IS NULL)`,
    ),
    // One open request per target: other repositories and branches of the
    // session may each have their own.
    uniqueIndex("push_requests_open_target_idx")
      .on(table.sessionId, table.repositoryId, table.targetBranch)
      .where(
        sql`${table.state} IN (${sql.raw(sqlList(OPEN_PUSH_REQUEST_STATES))})`,
      ),
    index("push_requests_session_created_idx").on(
      table.sessionId,
      table.createdAt,
    ),
    index("push_requests_approved_idx")
      .on(table.createdAt)
      .where(sql`${table.state} = 'approved'`),
    index("push_requests_pushing_lease_idx")
      .on(table.leaseExpiresAt)
      .where(sql`${table.state} = 'pushing'`),
  ],
);

// What a `request_push` made inside a running turn asked for: "push what this
// turn ends with". The control-host's action-broker pins the turn's final
// checkpoint revision in the finalize transaction; the intent runner then
// makes the push request from that revision. The actor, approval basis and
// policy source are stored so the runner acts with the requester's authority
// and judges the gates again, never with more.
export const pushIntents = pgTable(
  "push_intents",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    turnId: bigint("turn_id", { mode: "number" })
      .notNull()
      .references(() => turns.id, { onDelete: "cascade" }),
    attemptId: text("attempt_id").notNull(),
    repositoryId: text("repository_id").notNull(),
    targetBranch: text("target_branch").notNull(),
    // null is the checkpoint's snapshot (HEAD).
    sourceRef: text("source_ref"),
    status: text().notNull().default("deferred"),
    pinnedRevision: integer("pinned_revision"),
    pushRequestId: uuid("push_request_id").references(() => pushRequests.id),
    refusalCode: text("refusal_code"),
    actor: jsonb().notNull(),
    // `push`, or `push.primary` / `push.attached` from before the classes were
    // one; audit only, never read as a permission.
    approvalBasis: text("approval_basis"),
    policySource: text("policy_source"),
    pullRequest: jsonb("pull_request"),
    // The runner's lease: a claim token fences writes of a dropped claim.
    claimToken: uuid("claim_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "push_intents_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(PUSH_INTENT_STATUS_VALUES))})`,
    ),
    check(
      "push_intents_refusal_check",
      sql`${table.refusalCode} IS NULL OR ${table.refusalCode} IN (${sql.raw(sqlList(PUSH_INTENT_REFUSAL_VALUES))})`,
    ),
    check(
      "push_intents_shape_check",
      sql`(${table.status} NOT IN ('pinned','requested') OR ${table.pinnedRevision} IS NOT NULL) AND ((${table.status} = 'requested') = (${table.pushRequestId} IS NOT NULL)) AND ((${table.status} IN ('failed','cancelled')) = (${table.refusalCode} IS NOT NULL))`,
    ),
    // One intent per turn and target: the same call again is the same row.
    // One target per turn and repository is enforced by `createDeferred`
    // under the session row lock, not by this index.
    uniqueIndex("push_intents_turn_target_idx").on(
      table.turnId,
      table.repositoryId,
      table.targetBranch,
    ),
    index("push_intents_session_idx").on(table.sessionId, table.createdAt),
    // The runner and the keep-set read the unfinished ones only.
    index("push_intents_open_idx")
      .on(table.status, table.createdAt)
      .where(
        sql`${table.status} IN (${sql.raw(sqlList(WAITING_PUSH_INTENT_STATUSES))})`,
      ),
  ],
);

// contract: no code reads or writes this table since the release after
// v0.6.6, its last user. A later release drops it.
export const agentPullRequestSettings = pgTable(
  "agent_pull_request_settings",
  {
    agentId: uuid("agent_id").primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    formatting: text().notNull(),
    template: text(),
    templateName: text("template_name"),
    revision: integer().notNull().default(1),
    /** No foreign key: the row outlives the account. */
    updatedBy: uuid("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_pull_request_settings_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "agent_pull_request_settings_formatting_check",
      sql`${table.formatting} IN (${sqlLiterals(["inherit", "on", "off"])})`,
    ),
  ],
);
