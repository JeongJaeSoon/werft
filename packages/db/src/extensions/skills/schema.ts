import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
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
import { githubApps, users, workspaces } from "../../schema.ts";

// A skill registered from GitHub: its source
// is fixed by the first registration, and its later versions come only from
// the sync's check, at most one of which runs for a skill at a time.
export const skillGitSources = pgTable(
  "skill_git_sources",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    // The author App connection that reads it; a removed connection leaves
    // its row soft-deleted, so the id stays and the check reports it gone.
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => githubApps.id),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    // `installation`: that installation covers the repository. `public`: the
    // App is not installed there, and the installation is another of its own
    // whose token reads the public repository.
    access: text().notNull().default("installation"),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    repository: text().notNull(),
    path: text().notNull(),
    ref: text().notNull(),
    syncEnabled: boolean("sync_enabled").notNull().default(true),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastCheck: jsonb("last_check"),
    // A check holds the skill until then; a replica that died mid-check
    // lets it go when it passes.
    checkingUntil: timestamp("checking_until", { withTimezone: true }),
    // Which check holds it: one whose lease was taken over writes nothing.
    checkingToken: uuid("checking_token"),
    // The trigger that arrived while a check ran: it runs once more after.
    checkAgain: jsonb("check_again"),
    // Auto-approve: one manager turns it on and fills both user columns;
    // `requested` is from when a second manager consented.
    autoApprove: text("auto_approve").notNull().default("off"),
    autoApproveRequestedBy: uuid("auto_approve_requested_by").references(
      () => users.id,
    ),
    autoApproveConsentedBy: uuid("auto_approve_consented_by").references(
      () => users.id,
    ),
    // The receipt that last changed settings while on (turning it on, a
    // pause, a resume): a check that read them under another approves nothing.
    autoApproveGrantId: uuid("auto_approve_grant_id"),
    // The grant again, written only by a host that approves on the fixed-rule
    // checks alone. A host from before writes the grant and not this, so
    // what it turned on, or paused and resumed, reads as off.
    autoApproveChecksGrantId: uuid("auto_approve_checks_grant_id"),
    // The skill repository this skill was switched on in. A skill registered on
    // its own by path is gone: a host from before that writes one fails here.
    repositorySourceId: uuid("repository_source_id")
      .notNull()
      .references(() => skillRepositories.id),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.name] }),
    index("skill_git_sources_push_idx").on(
      table.installationId,
      table.repositoryId,
    ),
    index("skill_git_sources_due_idx").on(table.lastCheckedAt),
    check(
      "skill_git_sources_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
    // A registered repository's skill is named `<source>:<name>`, a skill
    // registered on its own never is: a host from before that computes a
    // bare name for a repository's directory fails here.
    check(
      "skill_git_sources_repository_name_check",
      sql`(${table.repositorySourceId} IS NULL) = (strpos(${table.name}, ':') = 0)`,
    ),
    check(
      "skill_git_sources_ids_check",
      sql`${table.installationId} > 0 AND ${table.repositoryId} > 0`,
    ),
    check(
      "skill_git_sources_access_check",
      sql`${table.access} IN ('installation', 'public')`,
    ),
    // A registered repository's skill never syncs on its own: its repository's
    // pass checks it. In the database, so a host from before repositories,
    // whose daily pass and auto-approve read this column, cannot turn it on.
    check(
      "skill_git_sources_repository_sync_check",
      sql`${table.repositorySourceId} IS NULL OR NOT ${table.syncEnabled}`,
    ),
    check(
      "skill_git_sources_auto_approve_check",
      sql`${table.autoApprove} IN ('off', 'requested', 'on') AND (${table.autoApprove} = 'off') = (${table.autoApproveRequestedBy} IS NULL) AND (${table.autoApprove} = 'on') = (${table.autoApproveConsentedBy} IS NOT NULL) AND (${table.autoApprove} = 'on') = (${table.autoApproveGrantId} IS NOT NULL)`,
    ),
  ],
);

// A public GitHub repository a workspace registered for its skills.
// Registering is the approval: every SKILL.md directory in it is listed in
// `skill_repository_skills`, each switched off. A removed row stays, so
// registering the same repository again brings it back.
export const skillRepositories = pgTable(
  "skill_repositories",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    // `owner/name` when it was registered; the id is what is matched.
    repository: text().notNull(),
    // Its skills are named `<source>:<name>`. Taken once, kept through a
    // rename upstream and a removal: removed versions and pins hold it too.
    sourceName: text("source_name").notNull(),
    ref: text().notNull(),
    // 'installation': read with the installation of its App that covers it;
    // 'public': a public repository read with any installation of the App.
    access: text().notNull().default("public"),
    // The author App connection and the installation whose access reads it;
    // the installation need not cover the repository.
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => githubApps.id),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    // The owning account when it was registered: a transfer changes it.
    ownerId: bigint("owner_id", { mode: "number" }).notNull(),
    // The license as GitHub named it at the last listing, an SPDX id.
    license: text(),
    // Raised by a removal, a restore and a ref change: a listing or a check
    // that read GitHub under another generation writes nothing.
    generation: bigint({ mode: "number" }).notNull().default(1),
    lastCommit: text("last_commit"),
    lastSync: jsonb("last_sync"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    // The listing's lease, as a skill's check holds its source row.
    checkingUntil: timestamp("checking_until", { withTimezone: true }),
    checkingToken: uuid("checking_token"),
    checkAgain: jsonb("check_again"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by").references(() => users.id),
  },
  (table) => [
    uniqueIndex("skill_repositories_workspace_repository_uniq").on(
      table.workspaceId,
      table.repositoryId,
    ),
    uniqueIndex("skill_repositories_workspace_source_name_uniq").on(
      table.workspaceId,
      table.sourceName,
    ),
    check(
      "skill_repositories_source_name_check",
      sql`${table.sourceName} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`,
    ),
    check(
      "skill_repositories_access_check",
      sql`${table.access} IN ('public', 'installation')`,
    ),
    check(
      "skill_repositories_ids_check",
      sql`${table.installationId} > 0 AND ${table.repositoryId} > 0 AND ${table.ownerId} > 0 AND ${table.generation} > 0`,
    ),
    check(
      "skill_repositories_removed_check",
      sql`(${table.removedAt} IS NULL) = (${table.removedBy} IS NULL)`,
    ),
  ],
);

// A skill an agent created from now on starts with, by name: a skill has no
// row of its own, only its versions (extension_bundles).
export const skillDefaultInstalls = pgTable(
  "skill_default_installs",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** No foreign key: the row outlives the account. */
    setBy: uuid("set_by"),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "skill_default_installs_pk",
      columns: [table.workspaceId, table.name],
    }),
    check(
      "skill_default_installs_name_check",
      sql`${table.name} ~ '^([a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
  ],
);

// One SKILL.md directory of a skill repository, as its last listing read it.
// The switch is off until an admin turns it on.
export const skillRepositorySkills = pgTable(
  "skill_repository_skills",
  {
    id: uuid().primaryKey(),
    skillRepositoryId: uuid("skill_repository_id")
      .notNull()
      .references(() => skillRepositories.id),
    // The directory; empty for the repository root.
    path: text().notNull(),
    // The SKILL.md frontmatter name; null when it could not be read. A
    // name is unique per workspace through the skill's source row, not here.
    name: text(),
    description: text(),
    license: text(),
    // The directory's git tree as the listing saw it, and as it was when its
    // content last passed the gate: a failed check is run again.
    treeSha: text("tree_sha").notNull(),
    passedTreeSha: text("passed_tree_sha"),
    fileCount: integer("file_count").notNull(),
    totalBytes: bigint("total_bytes", { mode: "number" }).notNull(),
    hasScripts: boolean("has_scripts").notNull(),
    // Why the listing check refuses it; empty when it does not.
    listingIssues: jsonb("listing_issues").notNull().default([]),
    // False once the directory is gone from the repository.
    present: boolean().notNull().default(true),
    enabled: boolean().notNull().default(false),
    enabledBy: uuid("enabled_by").references(() => users.id),
    enabledAt: timestamp("enabled_at", { withTimezone: true }),
    // New each time the switch is turned on: a check that read the switch
    // under another grant writes nothing.
    enableGrantId: uuid("enable_grant_id"),
    // The last check of the content since the switch was last turned on.
    lastGate: jsonb("last_gate"),
    notice: jsonb(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: uuid("acknowledged_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("skill_repository_skills_path_uniq").on(
      table.skillRepositoryId,
      table.path,
    ),
    check(
      "skill_repository_skills_name_check",
      sql`${table.name} IS NULL OR ${table.name} ~ '^[a-z0-9][a-z0-9-]{0,63}$'`,
    ),
    check(
      "skill_repository_skills_enabled_check",
      sql`NOT ${table.enabled} OR ${table.enableGrantId} IS NOT NULL`,
    ),
  ],
);
