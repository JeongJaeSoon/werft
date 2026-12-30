import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea } from "../schema-shared.ts";

/**
 * What the conversation runtime last said asking any API process for a turn:
 * one row (id always true), overwritten as its id changes with each start.
 */
export const conversationRuntimeReports = pgTable(
  "conversation_runtime_reports",
  {
    id: boolean().primaryKey().default(true),
    /** Null when the runtime is older than saying it. */
    turnsAtOnce: integer("turns_at_once"),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("conversation_runtime_reports_single_row_check", sql`${table.id}`),
    check(
      "conversation_runtime_reports_turns_at_once_check",
      sql`${table.turnsAtOnce} >= 1`,
    ),
  ],
);

/**
 * The bearers conversation runtimes ask for turns with, each held by one
 * place (`seat`): a Pod's name or a container's hostname. Only a token's hash
 * is kept: its text lives in the memory of the process it was given to. An
 * `env` row (seat `default`) is what an API before v0.6.19 made for a bearer
 * in its launch environment: it opens nothing now.
 */
export const conversationRuntimeTokens = pgTable(
  "conversation_runtime_tokens",
  {
    id: uuid().primaryKey(),
    seat: text().notNull(),
    tokenHash: bytea("token_hash").notNull(),
    origin: text().$type<"enrolled" | "env">().notNull(),
    enrolledVia: text("enrolled_via").$type<"kubernetes" | "socket">(),
    podUid: uuid("pod_uid"),
    // The process an enrolled token was given to; no other may use it.
    runtimeId: uuid("runtime_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }),
    // What the runtime holding it last said it runs at once, and when.
    turnsAtOnce: integer("turns_at_once"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    // Empty for an env token no operator took back.
    revokeReason: text("revoke_reason").$type<
      "reenrolled" | "left" | "operator" | "misuse"
    >(),
  },
  (table) => [
    uniqueIndex("conversation_runtime_tokens_hash_uniq").on(table.tokenHash),
    // A seat has one live enrolled token: enrolling takes the one before back.
    uniqueIndex("conversation_runtime_tokens_live_seat_uniq")
      .on(table.seat)
      .where(sql`${table.origin} = 'enrolled' AND ${table.revokedAt} IS NULL`),
    check(
      "conversation_runtime_tokens_seat_check",
      sql`char_length(${table.seat}) BETWEEN 1 AND 253`,
    ),
    check(
      "conversation_runtime_tokens_origin_check",
      sql`${table.origin} IN ('enrolled', 'env') AND (${table.origin} = 'enrolled') = (${table.enrolledVia} IS NOT NULL) AND (${table.origin} = 'enrolled') = (${table.runtimeId} IS NOT NULL)`,
    ),
    check(
      "conversation_runtime_tokens_enrolled_via_check",
      sql`${table.enrolledVia} IS NULL AND ${table.podUid} IS NULL OR ${table.enrolledVia} IS NOT NULL AND ${table.enrolledVia} IN ('kubernetes', 'socket') AND (${table.enrolledVia} = 'kubernetes') = (${table.podUid} IS NOT NULL)`,
    ),
    check(
      "conversation_runtime_tokens_revoke_reason_check",
      sql`${table.revokeReason} IS NULL OR ${table.revokeReason} IN ('reenrolled', 'left', 'operator', 'misuse') AND ${table.revokedAt} IS NOT NULL`,
    ),
    check(
      "conversation_runtime_tokens_turns_at_once_check",
      sql`${table.turnsAtOnce} >= 1`,
    ),
  ],
);
