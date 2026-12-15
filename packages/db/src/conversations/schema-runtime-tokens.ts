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
 * The bearers conversation runtimes ask for turns with, one per place a
 * runtime runs (`name`). Only a token's hash is kept: its text is shown once,
 * where it is made, and an `env` token's text stays in the API's launch
 * environment it was read from. Two times are its state: from `retiring_at`
 * it takes no new turn, from `revoked_at` nothing. Rotating a place leaves
 * two rows under its name until the new one is first used.
 */
export const conversationRuntimeTokens = pgTable(
  "conversation_runtime_tokens",
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    tokenHash: bytea("token_hash").notNull(),
    origin: text().$type<"issued" | "env">().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Who made an issued token; an env token was put there by no one here.
    createdBy: uuid("created_by"),
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }),
    // What the runtime holding it last said it runs at once, and when.
    turnsAtOnce: integer("turns_at_once"),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    retiringAt: timestamp("retiring_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("conversation_runtime_tokens_hash_uniq").on(table.tokenHash),
    check(
      "conversation_runtime_tokens_name_check",
      sql`char_length(${table.name}) BETWEEN 1 AND 64`,
    ),
    check(
      "conversation_runtime_tokens_origin_check",
      sql`${table.origin} IN ('issued', 'env') AND (${table.origin} = 'issued' OR ${table.createdBy} IS NULL)`,
    ),
    check(
      "conversation_runtime_tokens_turns_at_once_check",
      sql`${table.turnsAtOnce} >= 1`,
    ),
  ],
);
