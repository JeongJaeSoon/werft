import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { slackApps, slackInstallations, workspaces } from "../schema.ts";

/**
 * A notice of an emptied session still up in Slack, to be taken down: where
 * the post is, never what it says or of which session it was. The row goes
 * once the post has.
 */
export const slackPostRemovals = pgTable(
  "slack_post_removals",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => slackInstallations.id),
    /** A person's Slack id for a direct message. */
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    tries: integer().notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("slack_post_removals_post_key").on(
      table.installationId,
      table.channelId,
      table.ts,
    ),
    index("slack_post_removals_next_idx").on(table.nextAt),
  ],
);
