import { sql } from "drizzle-orm";
import {
  index,
  jsonb,
  pgTable,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../schema.ts";
import { slackInstallations } from "./schema.ts";

// The delete of what a revoked install brought from Slack: booked when it is
// revoked, then kept for good as the record of what was deleted and when.
export const slackUninstallPurges = pgTable(
  "slack_uninstall_purges",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => slackInstallations.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }).notNull(),
    /** Who deleted the app in Werft; null when Slack reported it. */
    bookedByUserId: uuid("booked_by_user_id"),
    purgeAfter: timestamp("purge_after", { withTimezone: true }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Rows deleted or emptied, by table. */
    counts: jsonb().$type<Record<string, number>>().notNull().default({}),
    /** The sessions handed to the session purge. */
    sessionIds: uuid("session_ids").array().notNull().default([]),
  },
  (table) => [
    // A repeated report of one removal books nothing.
    unique("slack_uninstall_purges_removal_key").on(
      table.installationId,
      table.revokedAt,
    ),
    index("slack_uninstall_purges_open_idx")
      .on(table.purgeAfter)
      .where(sql`${table.cancelledAt} IS NULL AND ${table.finishedAt} IS NULL`),
  ],
);
