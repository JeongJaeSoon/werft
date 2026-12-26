import {
  SLACK_EMOJI_ASK_VALUES,
  SLACK_STATUS_EMOJI_VALUES,
  type SlackEmojiAsk,
  type SlackStatusEmoji,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, slackInstallations, workspaces } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";

/**
 * What a person asked of an agent by an emoji on a message: one row per
 * message and emoji, whoever put it on and however often. `ts` is when it was
 * put on, in Slack's form, and stands for the ask as a message's ts stands for
 * the message. Never the message's text.
 */
export const slackEmojiAsks = pgTable(
  "slack_emoji_asks",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    /** The message the emoji is on. */
    postTs: text("post_ts").notNull(),
    ask: text().$type<SlackEmojiAsk>().notNull(),
    ts: text().notNull(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "slack_emoji_asks_pk",
      columns: [
        table.workspaceId,
        table.teamId,
        table.channelId,
        table.postTs,
        table.ask,
      ],
    }),
    index("slack_emoji_asks_ts_idx").on(
      table.agentId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    check(
      "slack_emoji_asks_ask_check",
      sql`${table.ask} IN (${sql.raw(sqlList(SLACK_EMOJI_ASK_VALUES))})`,
    ),
  ],
);

/**
 * The one emoji on a message that asked an agent for work, telling where the
 * work stands. `ask_ts`: the newest ask made of the message, its own ts or an
 * emoji's. `placed`: every emoji Slack may hold there of the agent's, written
 * before Slack is asked, so none is left behind. `settled`: it changes no more.
 */
export const slackRequestMarks = pgTable(
  "slack_request_marks",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => slackInstallations.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    askTs: text("ask_ts").notNull(),
    shown: text().$type<SlackStatusEmoji>(),
    placed: text()
      .array()
      .$type<SlackStatusEmoji[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    tries: integer().notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "slack_request_marks_pk",
      columns: [table.agentId, table.teamId, table.channelId, table.ts],
    }),
    index("slack_request_marks_due_idx")
      .on(table.nextAt)
      .where(sql`${table.settledAt} IS NULL`),
    check(
      "slack_request_marks_shown_check",
      sql`${table.shown} IS NULL OR ${table.shown} IN (${sql.raw(sqlList(SLACK_STATUS_EMOJI_VALUES))})`,
    ),
  ],
);

/**
 * A person who put the bell on a message that asked an agent for work and is
 * still to be told of its end. The row goes once they are, or once the work
 * ends with nothing to tell of.
 */
export const slackFinishTells = pgTable(
  "slack_finish_tells",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    /** The message the bell is on. */
    ts: text().notNull(),
    slackUserId: text("slack_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "slack_finish_tells_pk",
      columns: [
        table.agentId,
        table.teamId,
        table.channelId,
        table.ts,
        table.slackUserId,
      ],
    }),
  ],
);
