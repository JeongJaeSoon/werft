import { sql } from "drizzle-orm";
import {
  check,
  index,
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
 * Never the post's text or a name. A post with no row was read by an image
 * from before the table. `checked_at` is when the row was last written, or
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
    check(
      "slack_post_authors_author_check",
      sql`CASE ${table.authorKind} WHEN 'slack_user' THEN ${table.authorId} IS NOT NULL WHEN 'agent' THEN ${table.authorId} IS NOT NULL WHEN 'bot' THEN true WHEN 'unknown' THEN ${table.authorId} IS NULL ELSE false END`,
    ),
  ],
);
