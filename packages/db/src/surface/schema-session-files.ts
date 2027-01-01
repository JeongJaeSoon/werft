import {
  SENT_FILE_KEPT_VALUES,
  SENT_FILE_STATE_VALUES,
  type SentFileKept,
  type SentFileState,
  TURN_FILE_HELD_VALUES,
  TURN_FILE_UNREAD_VALUES,
  type TurnFileHeld,
  type TurnFileUnread,
  type UncheckedWhy,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";
import { slackPostAuthors } from "./schema-slack-post-authors.ts";

/**
 * A file of a session's messages its worker asked for and the server could not
 * read, and why. The row goes once the file is read. Its name is not here: it
 * stays with the post, and goes with it.
 */
export const sessionUnreadFiles = pgTable(
  "session_unread_files",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    /** Slack's id of the file. */
    fileId: text("file_id").notNull(),
    reason: text().$type<TurnFileUnread>().notNull(),
  },
  (table) => [
    primaryKey({
      name: "session_unread_files_pk",
      columns: [table.sessionId, table.fileId],
    }),
    check(
      "session_unread_files_reason_check",
      sql`${table.reason} IN (${sql.raw(sqlList(TURN_FILE_UNREAD_VALUES))})`,
    ),
  ],
);

const postOf = () => ({
  workspaceId: uuid("workspace_id").notNull(),
  teamId: text("team_id").notNull(),
  channelId: text("channel_id").notNull(),
  ts: text().notNull(),
});

/**
 * A file attached to a post a turn takes that no session may read, beside
 * those of `slack_post_authors.files`: an image from before this table reads
 * every file it finds there. It goes with its post.
 */
export const slackHeldFiles = pgTable(
  "slack_held_files",
  {
    ...postOf(),
    fileId: text("file_id").notNull(),
    /** Its place among the post's files, from 1. */
    position: integer().notNull(),
    name: text(),
    held: text().$type<TurnFileHeld>().notNull(),
  },
  (table) => [
    primaryKey({
      name: "slack_held_files_pk",
      columns: [
        table.workspaceId,
        table.teamId,
        table.channelId,
        table.ts,
        table.fileId,
      ],
    }),
    foreignKey({
      name: "slack_held_files_post_fk",
      columns: [table.workspaceId, table.teamId, table.channelId, table.ts],
      foreignColumns: [
        slackPostAuthors.workspaceId,
        slackPostAuthors.teamId,
        slackPostAuthors.channelId,
        slackPostAuthors.ts,
      ],
    }).onDelete("cascade"),
    index("slack_held_files_file_idx").on(
      table.workspaceId,
      table.teamId,
      table.fileId,
    ),
    check(
      "slack_held_files_held_check",
      sql`${table.held} IN (${sql.raw(sqlList(TURN_FILE_HELD_VALUES))})`,
    ),
  ],
);

/**
 * A file of an earlier post of the session's own thread its agent opened, as
 * the turn that did had been asked. The session's from that turn on, until the
 * post or the file is deleted.
 */
export const sessionOpenedFiles = pgTable(
  "session_opened_files",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    fileId: text("file_id").notNull(),
    turnSequence: integer("turn_sequence").notNull(),
    ...postOf(),
    name: text(),
  },
  (table) => [
    primaryKey({
      name: "session_opened_files_pk",
      columns: [table.sessionId, table.fileId],
    }),
    foreignKey({
      name: "session_opened_files_post_fk",
      columns: [table.workspaceId, table.teamId, table.channelId, table.ts],
      foreignColumns: [
        slackPostAuthors.workspaceId,
        slackPostAuthors.teamId,
        slackPostAuthors.channelId,
        slackPostAuthors.ts,
      ],
    }).onDelete("cascade"),
    index("session_opened_files_post_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    index("session_opened_files_file_idx").on(
      table.workspaceId,
      table.teamId,
      table.fileId,
    ),
  ],
);

/**
 * A file a turn's agent picked to go under its answer in the session's Slack
 * thread, and how far it came. The path is one of the turn's `out/`, and the
 * object is the copy the turn's checkpoint keeps, by the digest its worker
 * checked. What a check found is never here, only that it found something.
 */
export const sessionSentFiles = pgTable(
  "session_sent_files",
  {
    id: uuid().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    turnSequence: integer("turn_sequence").notNull(),
    attemptId: text("attempt_id").notNull(),
    /**
     * The `session_links` row of the thread, as it was when picked. Null for a
     * session in no thread: its files show under the answer in the console
     * alone, and `next_at` stays null.
     */
    linkId: uuid("link_id"),
    position: integer().notNull(),
    path: text().notNull(),
    state: text().$type<SentFileState>().notNull().default("picked"),
    kept: text().$type<SentFileKept>(),
    /** Of an `unchecked` one, where its worker said. */
    uncheckedWhy: text("unchecked_why").$type<UncheckedWhy>(),
    sha256: text(),
    bytes: bigint({ mode: "number" }),
    objectKey: text("object_key"),
    objectVersion: text("object_version"),
    /** Slack's id of its own copy, from the upload nobody sees yet. */
    slackFileId: text("slack_file_id"),
    tries: integer().notNull().default(0),
    /**
     * When the turn's files are looked at next, the same for each. Null once
     * all are posted or kept and the thread was told of those that are kept.
     */
    nextAt: timestamp("next_at", { withTimezone: true }),
    /**
     * When an emergency stop found the turn's files on their way: none goes to
     * Slack after it, once the stop has ended too.
     */
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("session_sent_files_path_uniq").on(
      table.sessionId,
      table.turnSequence,
      table.path,
    ),
    index("session_sent_files_due_idx")
      .on(table.nextAt)
      .where(sql`${table.nextAt} IS NOT NULL`),
    check(
      "session_sent_files_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(SENT_FILE_STATE_VALUES))})`,
    ),
    check(
      "session_sent_files_kept_check",
      sql`(${table.state} = 'kept') = (${table.kept} IS NOT NULL)
        AND (${table.kept} IS NULL OR ${table.kept} IN (${sql.raw(sqlList(SENT_FILE_KEPT_VALUES))}))`,
    ),
    check(
      "session_sent_files_object_check",
      sql`${table.state} IN ('picked', 'kept') OR (${table.objectKey} IS NOT NULL AND ${table.sha256} IS NOT NULL AND ${table.bytes} IS NOT NULL)`,
    ),
  ],
);
