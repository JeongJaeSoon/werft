import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, users, workspaces } from "../../schema.ts";
import { sqlList } from "../../schema-shared.ts";

// Kept equal to the platform port's lists by extension-bundles.integration.test.ts.
export const EXTENSION_BUNDLE_REVIEWS = [
  "pending",
  "approved",
  "rejected",
  "superseded",
] as const;
export const EXTENSION_BUNDLE_SOURCES = ["upload", "github"] as const;

// A skill-only extension bundle, registered once per workspace and digest.
// `digest` is the sha256 of the validator's canonical file list; every other
// column is bookkeeping, so a review or a label never moves it. The files are
// in the object store at workspaces/<id>/bundles/<digest>.tar. Workspace-owned
// bundles only.
export const extensionBundles = pgTable(
  "extension_bundles",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    digest: text().notNull(),
    label: text().notNull(),
    source: text().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    manifest: jsonb().notNull(),
    review: text().notNull().default("pending"),
    // Null on a version the Git sync made; `git.trigger` says what started it.
    registeredBy: uuid("registered_by").references(() => users.id),
    // Where a GitHub version was read: repository id, path, ref, commit and
    // what started the check.
    git: jsonb(),
    registeredAt: timestamp("registered_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    // A skill's registration order within its name (1, 2, …). Null on a
    // bundle from before skills, whose name is its slug.
    version: integer(),
    archivedBy: uuid("archived_by").references(() => users.id),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    // The skill's current version: what a following attachment resolves to.
    current: boolean().notNull().default(false),
    // A registered repository's version: what its gate passed it against, kept
    // with the version so an approval reads the pass of the bytes it approves.
    gate: jsonb(),
    // Approved by a gate with no person, before a manager's approval was
    // asked of a repository's version: it stays in use while it is current.
    gateAutoApproved: boolean("gate_auto_approved").notNull().default(false),
  },
  (table) => [
    uniqueIndex("extension_bundles_workspace_digest_idx").on(
      table.workspaceId,
      table.digest,
    ),
    uniqueIndex("extension_bundles_workspace_name_version_idx")
      .on(table.workspaceId, table.name, table.version)
      .where(sql`${table.version} IS NOT NULL`),
    uniqueIndex("extension_bundles_workspace_name_current_idx")
      .on(table.workspaceId, table.name)
      .where(sql`${table.current}`),
    check(
      "extension_bundles_current_check",
      sql`NOT ${table.current} OR (${table.review} = 'approved' AND ${table.archivedAt} IS NULL AND ${table.version} IS NOT NULL)`,
    ),
    // A GitHub version is current by a person's approval; a host that makes
    // one current with no one behind it fails here instead.
    check(
      "extension_bundles_git_approval_check",
      sql`NOT ${table.current} OR ${table.git} IS NULL OR ${table.reviewedBy} IS NOT NULL OR ${table.gateAutoApproved}`,
    ),
    check(
      "extension_bundles_version_check",
      sql`${table.version} IS NULL OR ${table.version} >= 1`,
    ),
    check(
      "extension_bundles_archive_actor_check",
      sql`(${table.archivedBy} IS NULL) = (${table.archivedAt} IS NULL)`,
    ),
    check(
      "extension_bundles_digest_check",
      sql`${table.digest} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      "extension_bundles_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
    check(
      "extension_bundles_label_check",
      sql`char_length(${table.label}) BETWEEN 1 AND 200`,
    ),
    check(
      "extension_bundles_source_check",
      sql`${table.source} IN (${sql.raw(sqlList(EXTENSION_BUNDLE_SOURCES))})`,
    ),
    check(
      "extension_bundles_review_check",
      sql`${table.review} IN (${sql.raw(sqlList(EXTENSION_BUNDLE_REVIEWS))})`,
    ),
    check(
      "extension_bundles_review_actor_check",
      sql`(${table.review} = 'pending') = (${table.reviewedAt} IS NULL) AND (${table.reviewedBy} IS NULL OR ${table.reviewedAt} IS NOT NULL)`,
    ),
    // Only the sync approves without a person: under auto-approve. A version
    // the sync's approval superseded has no person either.
    check(
      "extension_bundles_auto_review_check",
      sql`${table.reviewedAt} IS NULL OR ${table.reviewedBy} IS NOT NULL OR (${table.review} = 'approved' AND ${table.git} IS NOT NULL) OR ${table.review} = 'superseded'`,
    ),
    check("extension_bundles_size_check", sql`${table.sizeBytes} > 0`),
    check(
      "extension_bundles_manifest_check",
      sql`jsonb_typeof(${table.manifest}) = 'object'`,
    ),
    check(
      "extension_bundles_git_check",
      sql`(${table.git} IS NULL OR ${table.source} = 'github') AND (${table.registeredBy} IS NOT NULL OR ${table.git} IS NOT NULL)`,
    ),
  ],
);

export const extensionAttachments = pgTable(
  "extension_attachments",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    scope: text().notNull(),
    agentId: uuid("agent_id"),
    // Null when the row follows the skill's current version.
    bundleId: uuid("bundle_id").references(() => extensionBundles.id),
    follows: boolean().notNull().default(false),
    // Pinned, before a manager's approval was asked of a repository's
    // version, to one its gate approved alone: that pin keeps it in use.
    pinnedBeforeApproval: boolean("pinned_before_approval")
      .notNull()
      .default(false),
    name: text().notNull(),
    mode: text().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "extension_attachments_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    uniqueIndex("extension_attachments_workspace_name_idx")
      .on(table.workspaceId, table.name)
      .where(sql`${table.scope} = 'workspace'`),
    uniqueIndex("extension_attachments_agent_name_idx")
      .on(table.agentId, table.name)
      .where(sql`${table.scope} = 'agent'`),
    check(
      "extension_attachments_scope_check",
      sql`${table.scope} IN ('workspace', 'agent') AND (${table.scope} = 'agent') = (${table.agentId} IS NOT NULL)`,
    ),
    check(
      "extension_attachments_mode_check",
      sql`${table.mode} IN ('required', 'forbidden')`,
    ),
    check(
      "extension_attachments_follows_check",
      sql`(${table.bundleId} IS NULL) = ${table.follows} AND (NOT ${table.follows} OR ${table.mode} <> 'forbidden')`,
    ),
    check(
      "extension_attachments_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
  ],
);
