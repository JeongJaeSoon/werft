import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../schema.ts";

/**
 * Who wrote each Slack post Werft read into a turn, an input or a source set:
 * a person or bot of Slack by its id, a Werft agent by its own, or `unknown`.
 * Never the post's text or a person's name. `files` are what was attached to a
 * post a turn takes as its input, each its Slack id and its file name; null
 * for a post without files, or one only read. A post with no row was read by
 * an image from before the table. `checked_at` is when the row was last written, or
 * last found in use (`sweepSlackPostAuthors`).
 */
export const slackPostAuthors = pgTable(
  "slack_post_authors",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    authorKind: text("author_kind")
      .$type<"slack_user" | "bot" | "agent" | "unknown">()
      .notNull(),
    authorId: text("author_id"),
    files: jsonb().$type<{ id: string; name: string | null }[]>(),
    checkedAt: timestamp("checked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "slack_post_authors_pk",
      columns: [table.workspaceId, table.teamId, table.channelId, table.ts],
    }),
    index("slack_post_authors_checked_idx").on(table.checkedAt),
    // The posts a file deleted in Slack was attached to.
    index("slack_post_authors_files_idx")
      .using("gin", table.files.op("jsonb_path_ops"))
      .where(sql`${table.files} IS NOT NULL`),
    check(
      "slack_post_authors_author_check",
      sql`CASE ${table.authorKind} WHEN 'slack_user' THEN ${table.authorId} IS NOT NULL WHEN 'agent' THEN ${table.authorId} IS NOT NULL WHEN 'bot' THEN true WHEN 'unknown' THEN ${table.authorId} IS NULL ELSE false END`,
    ),
  ],
);
