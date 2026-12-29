import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions, workspaces } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";

/**
 * What of a session's files goes once the message is deleted: everything
 * (`handed`), what may be of a later request of who handed it the work
 * (`handed_later`), or files it was copied with (`copied`). `known` says that
 * what the session it came from knew of this is here.
 */
export const FILE_ORIGIN_SCOPES = [
  "known",
  "handed",
  "handed_later",
  "copied",
] as const;

/**
 * Which messages a session's files came of through another session, a copy's
 * from what it was copied from and handed work's from who gave it. Written
 * before that one's content is deleted, and only added to after. Numbers
 * alone: no name, no word, and not who wrote the message.
 */
export const sessionFileOrigins = pgTable(
  "session_file_origins",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    // The message, all three or none: with none the files are nobody's from
    // here on, whatever is deleted.
    teamId: text("team_id"),
    channelId: text("channel_id"),
    ts: text(),
    scope: text().$type<(typeof FILE_ORIGIN_SCOPES)[number]>().notNull(),
    // Of `copied`: which, by their place from 0 in the changed_outputs of the
    // copy's first checkpoint. Null for every file it was copied with.
    outputs: integer().array(),
  },
  (table) => [
    unique("session_file_origins_uniq")
      .on(table.sessionId, table.scope, table.teamId, table.channelId, table.ts)
      .nullsNotDistinct(),
    index("session_file_origins_message_idx")
      .on(table.workspaceId, table.teamId, table.channelId, table.ts)
      .where(sql`${table.ts} IS NOT NULL`),
    check(
      "session_file_origins_scope_check",
      sql`${table.scope} IN (${sql.raw(sqlList(FILE_ORIGIN_SCOPES))})`,
    ),
    check(
      "session_file_origins_message_check",
      sql`num_nulls(${table.teamId}, ${table.channelId}, ${table.ts}) IN (0, 3)`,
    ),
  ],
);
