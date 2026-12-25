import {
  boolean,
  integer,
  pgTable,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../schema.ts";
import { slackApps } from "./schema.ts";

/**
 * A Slack app Werft is done with but Slack may still hold: its bot token to
 * revoke, then the app to delete. Written in the transaction that closed the
 * app here, and deleted once Slack no longer has it. The app's bot token
 * stays stored only while its row is here.
 */
export const slackAppCleanups = pgTable("slack_app_cleanups", {
  slackAppId: uuid("slack_app_id")
    .primaryKey()
    .references(() => slackApps.id),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  /** The receipt each try's outcome is written to; null when none names it. */
  receiptId: uuid("receipt_id"),
  /** Tries begun. A try writes its outcome only while this is its own. */
  attempts: integer().notNull(),
  /** When the next try may begin; null while it waits for an admin. */
  nextAt: timestamp("next_at", { withTimezone: true }),
  /** Slack refused the delete: the tries left are for the bot token alone. */
  deleteRefused: boolean("delete_refused").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
