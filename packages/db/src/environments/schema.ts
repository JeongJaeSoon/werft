import type {
  BlockedPackage,
  EnvironmentBuildState,
  EnvironmentFile,
  EnvironmentPlan,
} from "@werft-ai/platform";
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
import { catalogRepositories, workspaces } from "../schema.ts";
import { bytea } from "../schema-shared.ts";

// What each repository the workspace's agents use is prepared with, as its
// branch last said, and when it is to be prepared again.
export const repositoryEnvironments = pgTable(
  "repository_environments",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id),
    // The branch the plan was read from; another one is read at once.
    branch: text(),
    commitSha: text("commit_sha"),
    plan: jsonb().$type<EnvironmentPlan>(),
    // When the branch was last looked at; 'epoch' has it looked at next.
    triedAt: timestamp("tried_at", { withTimezone: true }).notNull(),
    // When a session last used the repository, or its plan changed.
    wantedAt: timestamp("wanted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // When a manager last asked for it to be prepared.
    askedAt: timestamp("asked_at", { withTimezone: true }),
    // The worker image the scheduler prepares on now.
    image: text(),
    // The sessions asked for the commands, the last one last, and a start of
    // one that is under way.
    askedSessionIds: uuid("asked_session_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    askHeldAt: timestamp("ask_held_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "repository_environments_pk",
      columns: [table.workspaceId, table.repositoryId],
    }),
    check(
      "repository_environments_plan_check",
      sql`(${table.plan} IS NULL) = (${table.commitSha} IS NULL) AND (${table.plan} IS NULL) = (${table.branch} IS NULL)`,
    ),
  ],
);

// One preparation of a repository, run apart from every session. Kept while it
// is the latest or what sessions start from, and until its file is deleted.
export const environmentBuilds = pgTable(
  "environment_builds",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    repositoryId: text("repository_id")
      .notNull()
      .references(() => catalogRepositories.id),
    state: text().$type<EnvironmentBuildState>().notNull().default("running"),
    commitSha: text("commit_sha").notNull(),
    plan: jsonb().$type<EnvironmentPlan>().notNull(),
    baseHash: text("base_hash").notNull(),
    image: text().notNull(),
    operationId: text("operation_id").notNull(),
    // Its worker's one-time credential, the one its requests go out with from
    // then on, its egress trace id, and the address the proxy saw it at.
    nonceHash: bytea("nonce_hash"),
    tokenHash: bytea("token_hash"),
    traceHash: bytea("trace_hash"),
    client: text(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    // From here on nothing gives it the repository: set before its first
    // command runs.
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    // When its worker said how it went. That alone keeps nothing: every egress
    // proxy that ran meanwhile has yet to say what it refused.
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    witnesses: uuid().array().notNull().default([]),
    // The command it stopped at, from 1, and how that ended.
    stoppedAt: integer("stopped_at"),
    exitCode: integer("exit_code"),
    // The hosts it was refused, and whether a package was.
    hosts: text().array().notNull().default([]),
    refused: boolean().notNull().default(false),
    // The packages among those, as the package rules named them.
    blocked: jsonb().$type<BlockedPackage[]>().notNull().default([]),
    log: text().notNull().default(""),
    // How many in a row, up to this one, a session's need for room stopped.
    stops: integer().notNull().default(0),
    arch: text(),
    sha256: text(),
    size: bigint({ mode: "number" }),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    // Its container is gone, and another may start.
    releasedAt: timestamp("released_at", { withTimezone: true }),
    // What it downloaded was no longer the same: no session starts from it.
    discardedAt: timestamp("discarded_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("environment_builds_one_at_a_time_idx")
      .on(sql`(${table.releasedAt} IS NULL)`)
      .where(sql`${table.releasedAt} IS NULL`),
    index("environment_builds_repository_idx").on(
      table.workspaceId,
      table.repositoryId,
      table.startedAt,
    ),
    index("environment_builds_token_idx").on(table.tokenHash),
    index("environment_builds_trace_idx").on(table.traceHash),
    check(
      "environment_builds_state_check",
      sql`${table.state} IN ('running','ready','failed','outside','stopped')`,
    ),
    check(
      "environment_builds_finished_check",
      sql`(${table.state} = 'running') = (${table.finishedAt} IS NULL)`,
    ),
    check(
      "environment_builds_ready_check",
      sql`${table.state} <> 'ready' OR (${table.arch} IS NOT NULL AND ${table.sha256} IS NOT NULL AND ${table.size} IS NOT NULL)`,
    ),
  ],
);

// What a preparation asked of addresses that are no package registry, and
// what came. `compared` ones are downloaded again before a session starts from
// it. The query of an address is kept here alone: it may hold a secret, so
// nothing that leaves the server names `url` or `location` whole.
export const environmentBuildFiles = pgTable(
  "environment_build_files",
  {
    buildId: uuid("build_id")
      .notNull()
      .references(() => environmentBuilds.id, { onDelete: "cascade" }),
    // Of everything below: proxies that saw the same say it once.
    digest: text().notNull(),
    verdict: text().$type<EnvironmentFile["verdict"]>().notNull(),
    reason: text().$type<EnvironmentFile["reason"]>(),
    method: text().notNull(),
    url: text().notNull(),
    userAgent: text("user_agent"),
    accept: text(),
    status: integer(),
    // Where a redirect sent it on to.
    location: text(),
    // The headers a download is named by.
    told: text(),
    sha256: text(),
  },
  (table) => [
    primaryKey({
      name: "environment_build_files_pk",
      columns: [table.buildId, table.digest],
    }),
    check(
      "environment_build_files_verdict_check",
      sql`${table.verdict} IN ('listed','compared','unverified','blocked')`,
    ),
  ],
);

// Every version of a public package a preparation took: judged again for each
// session that starts from it, and kept as that session's installs.
export const environmentBuildPackages = pgTable(
  "environment_build_packages",
  {
    buildId: uuid("build_id")
      .notNull()
      .references(() => environmentBuilds.id, { onDelete: "cascade" }),
    registry: text().notNull(),
    name: text().notNull(),
    version: text().notNull(),
    early: text(),
  },
  (table) => [
    primaryKey({
      name: "environment_build_packages_pk",
      columns: [table.buildId, table.registry, table.name, table.version],
    }),
  ],
);
