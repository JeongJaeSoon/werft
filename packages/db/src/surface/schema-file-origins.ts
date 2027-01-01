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
 * (`handed_later`), files it was copied with (`copied`), or what was in one
 * file, wherever it was copied to: a file attached to the message (`given`),
 * or one sent from the console with what came of it (`sent`), which of no
 * message is one from an earlier thread that was deleted. `known` says
 * that what the session it came from knew of this is here.
 */
export const FILE_ORIGIN_SCOPES = [
  "known",
  "handed",
  "handed_later",
  "copied",
  "given",
  "sent",
] as const;

/**
 * In place of the digest of a `given` file that could not be read when a turn
 * was handed out: a copy of it cannot be told from any other file, until a row
 * with its digest is here too.
 */
export const CONTENT_UNREAD = "unread";

/**
 * Which messages a session's files came of where its turns do not say: through
 * another session, a copy's from what it was copied from and handed work's
 * from who gave it, and through a file attached to one. Of another session,
 * written before that one's content is deleted. Only added to. Numbers alone:
 * no name, no word, and not who wrote the message.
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
    // Of `given`: Slack's id of the file. Of `given` and `sent`: the digest
    // of what was in it, or CONTENT_UNREAD.
    fileId: text("file_id"),
    fileSha256: text("file_sha256"),
  },
  (table) => [
    unique("session_file_origins_uniq")
      .on(
        table.sessionId,
        table.scope,
        table.teamId,
        table.channelId,
        table.ts,
        table.fileId,
        table.fileSha256,
      )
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
    check(
      "session_file_origins_file_check",
      sql`(${table.fileSha256} IS NOT NULL) = (${table.scope} IN ('given', 'sent')) AND (${table.fileId} IS NOT NULL) = (${table.scope} = 'given')`,
    ),
  ],
);
