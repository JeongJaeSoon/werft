import type { MemberNotice } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { users, workspaces } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { slackApps, slackInstallations } from "./schema.ts";

const STATUS_VALUES = [
  "pending",
  "sending",
  "sent",
  "skipped",
  "failed",
  "uncertain",
] as const;

/**
 * One direct message from the workspace's own Slack app to one person
 * (MemberNoticeStore). The row outlives its send: it is what keeps the same
 * event from being told twice.
 */
export const slackMemberNotices = pgTable(
  "slack_member_notices",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    slackAppId: uuid("slack_app_id")
      .notNull()
      .references(() => slackApps.id),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => slackInstallations.id),
    /** What happened, e.g. `receipt:<id>`. */
    sourceKey: text("source_key").notNull(),
    /** No check: a new kind needs no migration. */
    kind: text().$type<MemberNotice["kind"]>().notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** The linked account it was written for; null when there was none. */
    slackUserId: text("slack_user_id"),
    /** The names it says; emptied once it needs no further try. */
    facts: jsonb().$type<Record<string, unknown>>().notNull(),
    status: text().$type<(typeof STATUS_VALUES)[number]>().notNull(),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** When its latest try began. */
    attemptedAt: timestamp("attempted_at", { withTimezone: true }),
    slackTs: text("slack_ts"),
    /**
     * The direct message it was sent in, while it may still have to say what
     * became of what it asks for. Null for every other row, one a build before
     * the column sent included: those stay as they are in Slack.
     */
    standingChannelId: text("standing_channel_id"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    unique("slack_member_notices_event_key").on(
      table.workspaceId,
      table.sourceKey,
      table.kind,
      table.userId,
    ),
    index("slack_member_notices_open_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.status} IN ('pending', 'sending')`),
    check(
      "slack_member_notices_status_check",
      sql`${table.status} IN (${sqlLiterals(STATUS_VALUES)})`,
    ),
    // A person's id, never a channel's: a direct message or nothing.
    check(
      "slack_member_notices_recipient_check",
      sql`${table.slackUserId} ~ '^[UW][A-Z0-9]+$' AND (${table.slackUserId} IS NOT NULL OR ${table.status} = 'skipped')`,
    ),
    check(
      "slack_member_notices_settled_check",
      sql`(${table.status} IN ('pending', 'sending')) = (${table.settledAt} IS NULL)`,
    ),
  ],
);
