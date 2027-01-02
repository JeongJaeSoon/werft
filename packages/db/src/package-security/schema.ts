import type {
  DependabotAlertsState,
  DependabotPackage,
  EarlyPackageWay,
  PackageAdvisoryNote,
  PackageHoldReason,
  PullRequestChecks,
  RepositoryLockedVersion,
} from "@werft-ai/platform";
import type { FlawSeverity } from "@werft-ai/system/package-advisories";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { catalogRepositories, sessions, users, workspaces } from "../schema.ts";
import { bytea } from "../schema-shared.ts";

// The one list of known-malicious packages and of fixes that the egress
// proxies judge by, and how the last try at a newer one went.
export const packageAdvisoryList = pgTable(
  "package_advisory_list",
  {
    id: boolean().primaryKey().default(true),
    // The packed file as it was fetched. Null until one was taken.
    content: bytea(),
    sha256: text(),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    triedAt: timestamp("tried_at", { withTimezone: true }),
    failing: boolean().notNull().default(false),
    // The list every version taken before it was last checked against.
    checkedSha256: text("checked_sha256"),
  },
  (table) => [
    check("package_advisory_list_one_row_check", sql`${table.id}`),
    check(
      "package_advisory_list_content_check",
      sql`(${table.content} IS NULL) = (${table.sha256} IS NULL) AND (${table.content} IS NULL) = (${table.generatedAt} IS NULL)`,
    ),
  ],
);

// The one list of the tool versions a session may be given, kept as the list
// above is.
export const toolVersionList = pgTable(
  "tool_version_list",
  {
    id: boolean().primaryKey().default(true),
    content: bytea(),
    sha256: text(),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    triedAt: timestamp("tried_at", { withTimezone: true }),
    failing: boolean().notNull().default(false),
  },
  (table) => [
    check("tool_version_list_one_row_check", sql`${table.id}`),
    check(
      "tool_version_list_content_check",
      sql`(${table.content} IS NULL) = (${table.sha256} IS NULL) AND (${table.content} IS NULL) = (${table.generatedAt} IS NULL)`,
    ),
  ],
);

// The files installs download from beside the package registries, kept as the
// list of tool versions is.
export const fetchedFileList = pgTable(
  "fetched_file_list",
  {
    id: boolean().primaryKey().default(true),
    content: bytea(),
    sha256: text(),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    triedAt: timestamp("tried_at", { withTimezone: true }),
    failing: boolean().notNull().default(false),
  },
  (table) => [
    check("fetched_file_list_one_row_check", sql`${table.id}`),
    check(
      "fetched_file_list_content_check",
      sql`(${table.content} IS NULL) = (${table.sha256} IS NULL) AND (${table.content} IS NULL) = (${table.generatedAt} IS NULL)`,
    ),
  ],
);

// Every version of a public package any session took. Names no session, so
// it stays as sessions go.
export const packageVersions = pgTable(
  "package_versions",
  {
    registry: text().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    firstInstalledAt: timestamp("first_installed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Moved at most once an hour.
    lastInstalledAt: timestamp("last_installed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "package_versions_pk",
      columns: [table.registry, table.name, table.version],
    }),
  ],
);

// Which session took which version, once per session. Goes with the session.
export const sessionPackageVersions = pgTable(
  "session_package_versions",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    registry: text().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    // Set when it was younger than the release age: what let it in.
    early: text().$type<EarlyPackageWay>(),
    installedAt: timestamp("installed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "session_package_versions_pk",
      columns: [table.sessionId, table.registry, table.name, table.version],
    }),
    check(
      "session_package_versions_early_check",
      sql`${table.early} IN ('fix','lockfile')`,
    ),
    index("session_package_versions_version_idx").on(
      table.registry,
      table.name,
      table.version,
    ),
  ],
);

// A version an owner lets in though it is refused, until `until` or until
// someone takes that back. `*` is every version of the package.
export const packageAllowances = pgTable(
  "package_allowances",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    registry: text().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    // What it was refused for: one for its age lets in no malicious version.
    reason: text().$type<PackageHoldReason>().notNull(),
    allowedByUserId: uuid("allowed_by_user_id")
      .notNull()
      .references(() => users.id),
    allowedAt: timestamp("allowed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    until: timestamp({ withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "package_allowances_reason_check",
      sql`${table.reason} IN ('known_malware','release_too_new')`,
    ),
    index("package_allowances_package_idx").on(
      table.workspaceId,
      table.registry,
      table.name,
    ),
  ],
);

// A version that sessions of the workspace had taken before it was known to
// be malicious. Open until a person says its secrets were replaced.
export const packageAlerts = pgTable(
  "package_alerts",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    registry: text().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    advisoryId: text("advisory_id").notNull(),
    // The sessions may go before the alert does.
    installedAt: timestamp("installed_at", { withTimezone: true }).notNull(),
    foundAt: timestamp("found_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    unique("package_alerts_version_key").on(
      table.workspaceId,
      table.registry,
      table.name,
      table.version,
    ),
    check(
      "package_alerts_resolved_check",
      sql`(${table.resolvedAt} IS NULL) = (${table.resolvedByUserId} IS NULL)`,
    ),
  ],
);

// What the lockfiles on a repository's default branch held when they were
// last read.
export const repositoryLockfiles = pgTable(
  "repository_lockfiles",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id),
    // Null until they were read once.
    commitSha: text("commit_sha"),
    versions: jsonb()
      .$type<RepositoryLockedVersion[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    // False while one of them could not be read, so `versions` is not all.
    whole: boolean().notNull().default(true),
    readAt: timestamp("read_at", { withTimezone: true }),
    triedAt: timestamp("tried_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // The advisory list its vulnerable packages were worked out from.
    checkedSha256: text("checked_sha256"),
    // Set while a person's start of an update is on its way.
    updateClaimedAt: timestamp("update_claimed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "repository_lockfiles_pk",
      columns: [table.workspaceId, table.repositoryId],
    }),
  ],
);

// The versions among them with a known serious vulnerability that has a fix,
// worked out anew as the lockfiles or the advisory list change.
export const repositoryVulnerablePackages = pgTable(
  "repository_vulnerable_packages",
  {
    workspaceId: uuid("workspace_id").notNull(),
    repositoryId: text("repository_id").notNull(),
    registry: text().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    severity: text().$type<FlawSeverity>().notNull(),
    // The version that fixes all of `advisories`.
    fixed: text().notNull(),
    advisories: jsonb().$type<PackageAdvisoryNote[]>().notNull(),
  },
  (table) => [
    primaryKey({
      name: "repository_vulnerable_packages_pk",
      columns: [
        table.workspaceId,
        table.repositoryId,
        table.registry,
        table.name,
        table.version,
      ],
    }),
    foreignKey({
      name: "repository_vulnerable_packages_repository_fk",
      columns: [table.workspaceId, table.repositoryId],
      foreignColumns: [
        repositoryLockfiles.workspaceId,
        repositoryLockfiles.repositoryId,
      ],
    }).onDelete("cascade"),
    check(
      "repository_vulnerable_packages_severity_check",
      sql`${table.severity} IN ('critical','high')`,
    ),
  ],
);

// What GitHub's Dependabot last said of a repository that the workspace's
// agents or sessions use.
export const repositoryDependabotAlerts = pgTable(
  "repository_dependabot_alerts",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id),
    // Null until the first answer.
    state: text().$type<DependabotAlertsState>(),
    // Kept as they were while the latest read failed.
    packages: jsonb()
      .$type<DependabotPackage[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    // When `packages` was read; null where there is no such read to go by.
    readAt: timestamp("read_at", { withTimezone: true }),
    // `epoch` where a read is asked for now.
    triedAt: timestamp("tried_at", { withTimezone: true }).notNull(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "repository_dependabot_alerts_pk",
      columns: [table.workspaceId, table.repositoryId],
    }),
    check(
      "repository_dependabot_alerts_state_check",
      sql`${table.state} IN ('read','off','not_permitted','failed')`,
    ),
  ],
);

// A session someone, or a routine, started to update a repository's packages.
export const packageUpdateSessions = pgTable(
  "package_update_sessions",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // How the checks of its open pull request stood when GitHub last said.
    checks: text().$type<PullRequestChecks>(),
    checksAt: timestamp("checks_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "package_update_sessions_checks_check",
      sql`${table.checks} IN ('failing','running','passing')`,
    ),
    index("package_update_sessions_repository_idx").on(
      table.repositoryId,
      table.startedAt,
    ),
  ],
);

// What a session's agent is told of a vulnerable version it added, once a
// package.
export const sessionPackageNotices = pgTable(
  "session_package_notices",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    registry: text().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    severity: text().$type<FlawSeverity>().notNull(),
    advisoryId: text("advisory_id").notNull(),
    fixed: text().notNull(),
    // The attempt whose heartbeat took it, and when.
    toldAttemptId: text("told_attempt_id"),
    toldAt: timestamp("told_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "session_package_notices_pk",
      columns: [table.sessionId, table.registry, table.name],
    }),
    check(
      "session_package_notices_severity_check",
      sql`${table.severity} IN ('critical','high')`,
    ),
  ],
);
