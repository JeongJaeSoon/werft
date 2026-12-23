import {
  ACHIEVEMENT_EVIDENCE_KIND_VALUES,
  ACHIEVEMENT_JUDGE_BACKEND_VALUES,
  ACHIEVEMENT_JUDGMENT_ERROR_VALUES,
  ACHIEVEMENT_JUDGMENT_STATUS_VALUES,
  ACHIEVEMENT_JUDGMENT_TRIGGER_VALUES,
  ACHIEVEMENT_REVIEW_STATE_VALUES,
  ACHIEVEMENT_RULE_JUDGE_VALUES,
  AUTO_REVIEWED_EVIDENCE_KIND_VALUES,
  PENDING_ACHIEVEMENT_JUDGMENT_STATUSES,
  UNFINISHED_ACHIEVEMENT_JUDGMENT_STATUSES,
} from "@werft-ai/contracts";
import type { ProviderUsage } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users, workspaces } from "../schema.ts";
import { bytea, sqlList } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { sessions } from "./schema.ts";

// What a workspace counts as an achievement. Categories group rules; a type is what a rule counts.
export const achievementCategories = pgTable(
  "achievement_categories",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    position: integer().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id),
  },
  (table) => [
    uniqueIndex("achievement_categories_live_name_uniq")
      .on(table.workspaceId, table.name)
      .where(sql`${table.archivedAt} IS NULL`),
    check(
      "achievement_categories_name_check",
      sql`char_length(${table.name}) BETWEEN 1 AND 32`,
    ),
    check("achievement_categories_position_check", sql`${table.position} >= 0`),
    check(
      "achievement_categories_archived_check",
      sql`(${table.archivedAt} IS NULL) = (${table.archivedBy} IS NULL)`,
    ),
  ],
);

export const achievementTypes = pgTable(
  "achievement_types",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    key: text().notNull(),
    name: text().notNull(),
    evidenceKind: text("evidence_kind").notNull(),
    builtin: boolean().notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: uuid("archived_by").references(() => users.id),
  },
  (table) => [
    unique("achievement_types_key_uniq").on(table.workspaceId, table.key),
    check(
      "achievement_types_key_check",
      sql`${table.key} ~ '^[a-z][a-z0-9_]{1,40}$'`,
    ),
    check(
      "achievement_types_name_check",
      sql`char_length(${table.name}) BETWEEN 1 AND 40`,
    ),
    check(
      "achievement_types_evidence_kind_check",
      sql`${table.evidenceKind} IN (${sql.raw(sqlList(ACHIEVEMENT_EVIDENCE_KIND_VALUES))})`,
    ),
    // Built-in types come from the platform, not from a person.
    check(
      "achievement_types_builtin_check",
      sql`${table.builtin} = (${table.createdBy} IS NULL)`,
    ),
    check(
      "achievement_types_archived_check",
      sql`(${table.archivedAt} IS NULL) = (${table.archivedBy} IS NULL) AND (NOT ${table.builtin} OR ${table.archivedAt} IS NULL)`,
    ),
  ],
);

// A row never changes but `superseded_by` and its disable; an edit is the
// family's next version. `superseded_by` has no foreign key: it is set
// before the next version exists, so the old version leaves the type-in-use
// index before the new one enters it.
export const achievementRules = pgTable(
  "achievement_rules",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    familyId: uuid("family_id").notNull(),
    version: integer().notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => achievementCategories.id),
    title: text().notNull(),
    typeId: uuid("type_id")
      .notNull()
      .references(() => achievementTypes.id),
    definition: text().notNull(),
    judge: text().notNull(),
    agentIds: uuid("agent_ids").array(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    supersededBy: uuid("superseded_by"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledBy: uuid("disabled_by").references(() => users.id),
  },
  (table) => [
    unique("achievement_rules_family_version_uniq").on(
      table.familyId,
      table.version,
    ),
    // One rule in use per type, so a type's achievements share one definition.
    uniqueIndex("achievement_rules_type_in_use_uniq")
      .on(table.typeId)
      .where(
        sql`${table.supersededBy} IS NULL AND ${table.disabledAt} IS NULL`,
      ),
    index("achievement_rules_workspace_idx").on(table.workspaceId),
    check("achievement_rules_version_check", sql`${table.version} >= 1`),
    check(
      "achievement_rules_title_check",
      sql`char_length(${table.title}) BETWEEN 1 AND 80`,
    ),
    check(
      "achievement_rules_definition_check",
      sql`char_length(${table.definition}) BETWEEN 1 AND 2000`,
    ),
    check(
      "achievement_rules_judge_check",
      sql`${table.judge} IN (${sql.raw(sqlList(ACHIEVEMENT_RULE_JUDGE_VALUES))})`,
    ),
    check(
      "achievement_rules_disabled_check",
      sql`(${table.disabledAt} IS NULL) = (${table.disabledBy} IS NULL)`,
    ),
  ],
);

// One judgment of a session's evidence against the workspace's rules. A session has at most one queued; another
// trigger moves its `next_attempt_at`, so the judge picks it once triggers
// have stopped for a while.
export const achievementJudgments = pgTable(
  "achievement_judgments",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    trigger: text().notNull(),
    status: text().notNull(),
    rules: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    evidenceIds: text("evidence_ids").array().notNull().default(sql`'{}'`),
    inputDigest: text("input_digest"),
    backend: text(),
    connectionId: text("connection_id"),
    calls: integer().notNull().default(0),
    inputTokens: bigint("input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    /** Of `calls`, those no report settled: charged at an estimate. */
    estimatedCalls: integer("estimated_calls").notNull().default(0),
    /** The workspace threshold the luna pairs were asked against. */
    threshold: doublePrecision(),
    errorCode: text("error_code"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", {
      withTimezone: true,
    }).notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    /** sha256 of the judgment's egress token; good while the lease holds. */
    tokenHash: bytea("token_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "achievement_judgments_session_fk",
      columns: [table.sessionId, table.ownerId, table.workspaceId],
      foreignColumns: [sessions.id, sessions.ownerId, sessions.workspaceId],
    }),
    uniqueIndex("achievement_judgments_pending_uniq")
      .on(table.sessionId)
      .where(
        sql`${table.status} IN (${sqlLiterals(PENDING_ACHIEVEMENT_JUDGMENT_STATUSES)})`,
      ),
    index("achievement_judgments_pending_due_idx")
      .on(table.nextAttemptAt)
      .where(
        sql`${table.status} IN (${sqlLiterals(UNFINISHED_ACHIEVEMENT_JUDGMENT_STATUSES)})`,
      ),
    uniqueIndex("achievement_judgments_token_uniq")
      .on(table.tokenHash)
      .where(sql`${table.tokenHash} IS NOT NULL`),
    index("achievement_judgments_session_idx").on(
      table.sessionId,
      table.createdAt,
    ),
    check(
      "achievement_judgments_trigger_check",
      sql`${table.trigger} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGMENT_TRIGGER_VALUES))})`,
    ),
    check(
      "achievement_judgments_status_check",
      sql`${table.status} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGMENT_STATUS_VALUES))})`,
    ),
    check(
      "achievement_judgments_backend_check",
      sql`${table.backend} IS NULL OR ${table.backend} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGE_BACKEND_VALUES))})`,
    ),
    check(
      "achievement_judgments_error_code_check",
      sql`${table.errorCode} IS NULL OR ${table.errorCode} IN (${sql.raw(sqlList(ACHIEVEMENT_JUDGMENT_ERROR_VALUES))})`,
    ),
    check(
      "achievement_judgments_cost_check",
      sql`${table.calls} >= 0 AND ${table.inputTokens} >= 0 AND ${table.costUsd} >= 0 AND ${table.attempts} >= 0`,
    ),
    check(
      "achievement_judgments_threshold_check",
      sql`${table.threshold} IS NULL OR ${table.threshold} BETWEEN 0 AND 1`,
    ),
    check(
      "achievement_judgments_lease_check",
      sql`(${table.leaseToken} IS NULL) = (${table.leaseExpiresAt} IS NULL)`,
    ),
  ],
);

// One call a judgment made through the judgment route, as the proxy
// reported it: what the judgment's totals and the workspace's daily spend
// add up, once per exchange however often the report is retried.
export const achievementJudgmentUsage = pgTable(
  "achievement_judgment_usage",
  {
    exchangeId: text("exchange_id").primaryKey(),
    judgmentId: uuid("judgment_id")
      .notNull()
      .references(() => achievementJudgments.id),
    workspaceId: uuid("workspace_id").notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    // Rounded up to the micro-dollar, as the judgment's total adds it.
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("achievement_judgment_usage_workspace_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    check(
      "achievement_judgment_usage_amounts_check",
      sql`${table.inputTokens} >= 0 AND ${table.costUsd} >= 0`,
    ),
  ],
);

// A judgment's call the egress proxy opened before calling upstream and that
// no usage report has settled yet, as provider_exchanges is for a session's:
// a report deletes the row in its own transaction, and one whose lease ran
// out unreported is settled at an estimate. No limit reads it. No foreign
// key, so an open takes no lock on the judgment row the judge holds; the
// open reads it instead, and nothing deletes judgments.
export const achievementJudgmentExchanges = pgTable(
  "achievement_judgment_exchanges",
  {
    exchangeId: text("exchange_id").primaryKey(),
    judgmentId: uuid("judgment_id").notNull(),
    // The judge's connection as the call opened: the workspace may choose
    // another while it runs. Null on a row an older API wrote.
    connectionId: text("connection_id"),
    // What the request alone says the call may use; the estimate is a
    // quarter of its input.
    reserve: jsonb().$type<ProviderUsage>().notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    leaseExpiresAt: timestamp("lease_expires_at", {
      withTimezone: true,
    }).notNull(),
    // Set when the proxy said the provider never billed the call: the row
    // stays so a late open cannot hold it again, then is deleted.
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    index("achievement_judgment_exchanges_lease_idx").on(table.leaseExpiresAt),
  ],
);

// What a rule counted. Only the judge writes a row; a person only confirms
// or rejects one, and a row a person decided is never judged again.
export const sessionAchievements = pgTable(
  "session_achievements",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    ownerId: text("owner_id").notNull(),
    sessionId: uuid("session_id").notNull(),
    agentId: uuid("agent_id"),
    agentReleaseId: text("agent_release_id"),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => achievementRules.id),
    ruleFamilyId: uuid("rule_family_id").notNull(),
    typeId: uuid("type_id")
      .notNull()
      .references(() => achievementTypes.id),
    title: text().notNull(),
    link: text().notNull(),
    evidenceKind: text("evidence_kind").notNull(),
    // A session_outcomes id, or an out/ path; null for the conversation.
    evidenceId: text("evidence_id"),
    payload: jsonb().$type<Record<string, unknown>>(),
    judge: text().notNull(),
    probability: doublePrecision(),
    judgmentId: uuid("judgment_id")
      .notNull()
      .references(() => achievementJudgments.id),
    reviewState: text("review_state").notNull(),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    supersededBy: uuid("superseded_by"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "session_achievements_session_fk",
      columns: [table.sessionId, table.ownerId, table.workspaceId],
      foreignColumns: [sessions.id, sessions.ownerId, sessions.workspaceId],
    }),
    // An out/ path names a file of one session only.
    uniqueIndex("session_achievements_evidence_uniq")
      .on(table.ruleFamilyId, table.sessionId, table.evidenceId)
      .where(
        sql`${table.evidenceId} IS NOT NULL AND ${table.supersededAt} IS NULL`,
      ),
    uniqueIndex("session_achievements_conversation_uniq")
      .on(table.ruleFamilyId, table.sessionId)
      .where(
        sql`${table.evidenceId} IS NULL AND ${table.supersededAt} IS NULL`,
      ),
    index("session_achievements_session_idx").on(table.sessionId),
    check(
      "session_achievements_evidence_kind_check",
      sql`${table.evidenceKind} IN (${sql.raw(sqlList(ACHIEVEMENT_EVIDENCE_KIND_VALUES))})`,
    ),
    check(
      "session_achievements_evidence_id_check",
      sql`(${table.evidenceId} IS NULL) = (${table.evidenceKind} = 'conversation')`,
    ),
    check(
      "session_achievements_judge_check",
      sql`${table.judge} IN (${sql.raw(sqlList(ACHIEVEMENT_RULE_JUDGE_VALUES))})`,
    ),
    check(
      "session_achievements_probability_check",
      sql`(${table.probability} IS NULL) = (${table.judge} = 'always') AND (${table.probability} IS NULL OR ${table.probability} BETWEEN 0 AND 1)`,
    ),
    check(
      "session_achievements_review_state_check",
      sql`${table.reviewState} IN (${sql.raw(sqlList(ACHIEVEMENT_REVIEW_STATE_VALUES))})`,
    ),
    // Evidence an agent wrote counts only once a person confirms it.
    check(
      "session_achievements_auto_check",
      sql`${table.reviewState} <> 'auto' OR ${table.evidenceKind} IN (${sqlLiterals(AUTO_REVIEWED_EVIDENCE_KIND_VALUES)})`,
    ),
    check(
      "session_achievements_reviewed_check",
      sql`(${table.reviewedBy} IS NULL) = (${table.reviewedAt} IS NULL)`,
    ),
  ],
);
