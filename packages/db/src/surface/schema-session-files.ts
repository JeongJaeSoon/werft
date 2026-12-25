import {
  TURN_FILE_UNREAD_VALUES,
  type TurnFileUnread,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { check, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { sessions } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";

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
