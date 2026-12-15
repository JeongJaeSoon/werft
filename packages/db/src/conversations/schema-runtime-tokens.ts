import { sql } from "drizzle-orm";
import {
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
 * The bearers conversation runtimes ask for turns with, each held by one
 * place (`seat`): a Pod's name, a container's hostname, or `default` for the
 * values in the API's launch environment. Only a token's hash is kept: an
 * enrolled token's text lives in the memory of the process it was given to,
 * an `env` token's in the environment it was read from.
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
    // Empty for an env token the environment stopped naming.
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
