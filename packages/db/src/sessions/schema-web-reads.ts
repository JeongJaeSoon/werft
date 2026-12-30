import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions, users } from "../schema.ts";
import { bytea, sqlList } from "../schema-shared.ts";

/**
 * What a row holds the digest of. `met`: an address the session came upon, to
 * the character. The rest is what the assistant wrote itself: an address it
 * put into a tool (`given`) or an answer (`said`), and the host of the first
 * and each value put into a tool.
 */
export const WEB_ADDRESS_KINDS = [
  "met",
  "given",
  "said",
  "host",
  "value",
] as const;
export type WebAddressKind = (typeof WEB_ADDRESS_KINDS)[number];

/**
 * The web addresses a person's sessions with the assistant met and the ones
 * it wrote, by salted digest alone: a session's, or those of the topic it was
 * opened from. A digest is of what the person or the assistant wrote, so it
 * is shown and logged nowhere, and goes with its session or topic. Of the
 * addresses the assistant wrote, `writtenWebAddresses` keeps the digest.
 */
export const webAddresses = pgTable(
  "web_addresses",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    personId: uuid("person_id")
      .notNull()
      .references(() => users.id),
    sessionId: uuid("session_id").references(() => sessions.id),
    /** No foreign key: `deleteTopicContents` takes these away with the rest. */
    topicId: uuid("topic_id"),
    /**
     * The topic's turn the address came up in: one row for each, as the
     * address stays met by the others once the message of one is deleted. A
     * session needs none, as it does no more work once one of its is.
     */
    conversationTurnId: uuid("conversation_turn_id"),
    kind: text().$type<WebAddressKind>().notNull(),
    digest: bytea().notNull(),
    /** Of one the assistant wrote, its beginnings: one cut short is still its. */
    beginnings: bigint({ mode: "bigint" }).array(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("web_addresses_session_uniq")
      .on(table.sessionId, table.kind, table.digest)
      .where(sql`${table.sessionId} IS NOT NULL`),
    uniqueIndex("web_addresses_topic_uniq")
      .on(table.topicId, table.kind, table.digest, table.conversationTurnId)
      .where(sql`${table.topicId} IS NOT NULL`),
    index("web_addresses_person_idx").on(table.personId, table.digest),
    index("web_addresses_beginnings_idx")
      .using("gin", table.beginnings)
      .where(sql`${table.beginnings} IS NOT NULL`),
    check(
      "web_addresses_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(WEB_ADDRESS_KINDS))})`,
    ),
    check(
      "web_addresses_place_check",
      sql`num_nonnulls(${table.sessionId}, ${table.topicId}) = 1 AND num_nulls(${table.topicId}, ${table.conversationTurnId}) <> 1`,
    ),
    check(
      "web_addresses_digest_check",
      sql`octet_length(${table.digest}) = 32`,
    ),
    check(
      "web_addresses_beginnings_check",
      sql`(${table.kind} IN ('given', 'said')) = (${table.beginnings} IS NOT NULL)`,
    ),
  ],
);

/**
 * The addresses the assistant wrote (`given`, `said`) in sessions and topics
 * since deleted: whose, and the digests `webAddresses` held. No column may say
 * which session or when. A row goes with its person, or with the assistant.
 */
export const writtenWebAddresses = pgTable(
  "written_web_addresses",
  {
    personId: uuid("person_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    digest: bytea().notNull(),
    beginnings: bigint({ mode: "bigint" }).array().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.personId, table.digest] }),
    index("written_web_addresses_beginnings_idx").using(
      "gin",
      table.beginnings,
    ),
    check(
      "written_web_addresses_digest_check",
      sql`octet_length(${table.digest}) = 32`,
    ),
  ],
);

/**
 * One page the API judged and has the egress proxy read: the address its
 * token stands for, until the proxy asks once or the time runs out.
 */
export const webReadGrants = pgTable(
  "web_read_grants",
  {
    tokenHash: bytea("token_hash").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id").notNull(),
    address: text().notNull(),
    network: text().$type<"public" | "private">().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("web_read_grants_session_idx").on(table.sessionId),
    index("web_read_grants_expires_idx").on(table.expiresAt),
    check(
      "web_read_grants_network_check",
      sql`${table.network} IN ('public', 'private')`,
    ),
  ],
);
