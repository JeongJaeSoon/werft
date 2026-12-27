import type { EarlyPackageWay } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions } from "../schema.ts";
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
  },
  (table) => [
    check("package_advisory_list_one_row_check", sql`${table.id}`),
    check(
      "package_advisory_list_content_check",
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
