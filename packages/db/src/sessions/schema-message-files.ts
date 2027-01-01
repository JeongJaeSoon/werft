import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions } from "./schema.ts";

/**
 * A file a person uploaded in the console to go with a message. The row is
 * written before its object, and is theirs alone until a message takes it. It
 * is one session's at most; one no message took goes after a day, and its
 * object with it.
 */
export const messageFiles = pgTable(
  "message_files",
  {
    /** Names the file in the API, in store and on the worker's disk. */
    id: text().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    userId: uuid("user_id").notNull(),
    name: text().notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    sha256: text().notNull(),
    /** The DM message it went with; no key, as inputs are not this module's. */
    inputId: uuid("input_id"),
    sessionId: uuid("session_id").references(() => sessions.id),
    turnSequence: integer("turn_sequence"),
    /** Its place among the files of its message, from 1. */
    position: integer(),
    /**
     * Where a file an earlier thread of the DM handed over is, until the
     * session has its own copy. Null for an upload.
     */
    fromKey: text("from_key"),
    fromVersion: text("from_version"),
    /**
     * The earlier threads of the DM it is from, handed on as it was: hidden
     * with any of them, and deleted with it. Null for the person's own.
     */
    fromSessionIds: uuid("from_session_ids").array(),
    /** When the session got its own copy; the upload may go from then on. */
    storedAt: timestamp("stored_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("message_files_session_idx")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL`),
    index("message_files_input_idx")
      .on(table.inputId)
      .where(sql`${table.inputId} IS NOT NULL`),
    index("message_files_unsent_idx")
      .on(table.createdAt)
      .where(sql`${table.sessionId} IS NULL AND ${table.inputId} IS NULL`),
    index("message_files_from_idx")
      .using("gin", table.fromSessionIds)
      .where(sql`${table.fromSessionIds} IS NOT NULL`),
    check(
      "message_files_turn_check",
      sql`(${table.sessionId} IS NULL) = (${table.turnSequence} IS NULL) AND (${table.storedAt} IS NULL OR ${table.sessionId} IS NOT NULL)`,
    ),
  ],
);
