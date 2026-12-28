import {
  SLACK_MEMBER_CHECK_CAUSES,
  type SlackMemberCheckCause,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sqlList } from "../schema-shared.ts";
import { slackInstallations } from "./schema.ts";

/**
 * Why an install's app cannot read any channel's members, there only while it
 * cannot. `channel_id` is the channel whose read said so, read again once
 * `check_again_at` has come.
 */
export const slackMemberCheckFailures = pgTable(
  "slack_member_check_failures",
  {
    installationId: uuid("installation_id")
      .primaryKey()
      .references(() => slackInstallations.id, { onDelete: "cascade" }),
    channelId: text("channel_id").notNull(),
    cause: text().$type<SlackMemberCheckCause>().notNull(),
    checkAgainAt: timestamp("check_again_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    check(
      "slack_member_check_failures_cause_check",
      sql`${table.cause} IN (${sql.raw(sqlList(SLACK_MEMBER_CHECK_CAUSES))})`,
    ),
  ],
);
