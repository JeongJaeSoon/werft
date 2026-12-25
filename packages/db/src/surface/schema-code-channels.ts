import {
  CODE_CHANNEL_REFUSALS,
  CODE_CHANNEL_STATES,
  type CodeChannelRefusal,
  type CodeChannelState,
  type UserLocale,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, sessions, slackInstallations, workspaces } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";

/**
 * Work a person asked to move to a Slack code channel, one row per ask. The id
 * is what Slack is asked under, every try the same, so one ask never opens two
 * channels; the channel's id is kept as soon as Slack says it.
 */
export const codeChannels = pgTable(
  "code_channels",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => slackInstallations.id),
    /** The `session_links` row of the thread the work was in. */
    originLinkId: uuid("origin_link_id").notNull(),
    originChannelId: text("origin_channel_id").notNull(),
    originThreadTs: text("origin_thread_ts").notNull(),
    /** Whether the origin was not known to be public as the work moved. */
    originPrivate: boolean("origin_private").notNull(),
    /** The person who asked; null for one with no account. */
    requestedBy: uuid("requested_by"),
    requestedSlackUserId: text("requested_slack_user_id").notNull(),
    locale: text().$type<UserLocale>().notNull(),
    state: text().$type<CodeChannelState>().notNull().default("asked"),
    refusal: text().$type<CodeChannelRefusal>(),
    /** Slack's channel; null until it said one. */
    channelId: text("channel_id"),
    /** The channel's conversation and `session_links` row, once it is open. */
    conversationId: uuid("conversation_id"),
    linkId: uuid("link_id"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    /** When the lines of its last step (opened, refused, returned) were queued. */
    toldAt: timestamp("told_at", { withTimezone: true }),
    /** When the work ended; the origin thread is told before the archive. */
    endedAt: timestamp("ended_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** The pull request and state the channel's tab last showed. */
    pullRequestShown: text("pull_request_shown"),
  },
  (table) => [
    uniqueIndex("code_channels_active_session_uniq")
      .on(table.sessionId)
      .where(sql`${table.state} IN ('asked', 'open')`),
    uniqueIndex("code_channels_channel_uniq")
      .on(table.installationId, table.channelId)
      .where(sql`${table.channelId} IS NOT NULL`),
    // The origin thread's way to the work, and a session's channels.
    index("code_channels_origin_idx")
      .on(table.originLinkId)
      .where(sql`${table.state} = 'open'`),
    index("code_channels_session_idx").on(table.sessionId),
    index("code_channels_link_idx").on(table.linkId),
    // What the Slack role still has to do.
    index("code_channels_due_idx")
      .on(table.nextAttemptAt)
      .where(
        sql`${table.state} IN ('asked', 'ended') OR (${table.toldAt} IS NULL AND ${table.state} <> 'archived')`,
      ),
    check(
      "code_channels_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(CODE_CHANNEL_STATES))})`,
    ),
    check(
      "code_channels_refusal_check",
      sql`(${table.state} = 'refused') = (${table.refusal} IS NOT NULL)
        AND (${table.refusal} IS NULL OR ${table.refusal} IN (${sql.raw(sqlList(CODE_CHANNEL_REFUSALS))}))`,
    ),
    check(
      "code_channels_open_check",
      sql`${table.state} IN ('asked', 'refused')
        OR (${table.channelId} IS NOT NULL AND ${table.conversationId} IS NOT NULL
          AND ${table.linkId} IS NOT NULL AND ${table.openedAt} IS NOT NULL)`,
    ),
  ],
);
