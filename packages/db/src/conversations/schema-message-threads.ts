import type {
  ConversationInputId,
  ConversationTopicId,
  MessageThreadPlacer,
  TopicSummaryId,
} from "@werft-ai/contracts";
import {
  MESSAGE_THREAD_PLACER_VALUES,
  TOPIC_SUMMARY_TEXT_MAX,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlList } from "../schema-shared.ts";
import { conversationTopics } from "./schema.ts";

/**
 * Which thread a message written in the talk itself went to, whatever that
 * thread's work is doing. A message may go to more than one. One moved away
 * keeps its row in the thread it left, with when. Holds no text.
 */
export const conversationMessageThreads = pgTable(
  "conversation_message_threads",
  {
    // The message as its tries share it. No foreign key: a Slack message has
    // no input row of its own.
    messageId: uuid("message_id").$type<ConversationInputId>().notNull(),
    /** The talk it was written in. */
    floorTopicId: uuid("floor_topic_id").$type<ConversationTopicId>().notNull(),
    topicId: uuid("topic_id").$type<ConversationTopicId>().notNull(),
    placedBy: text("placed_by").$type<MessageThreadPlacer>().notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    movedAt: timestamp("moved_at", { withTimezone: true }),
    /**
     * The turn of the thread's work the message became. What that turn says is
     * an answer to the talk, and is told there too.
     */
    sessionTurn: integer("session_turn"),
    /** Of one moved away: the turn that has the work undo what it did for it. */
    undoTurn: integer("undo_turn"),
  },
  (table) => [
    primaryKey({
      name: "conversation_message_threads_pkey",
      columns: [table.messageId, table.topicId],
    }),
    foreignKey({
      name: "conversation_message_threads_floor_fk",
      columns: [table.floorTopicId],
      foreignColumns: [conversationTopics.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_message_threads_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }).onDelete("cascade"),
    index("conversation_message_threads_topic_idx").on(
      table.topicId,
      table.placedAt,
    ),
    index("conversation_message_threads_floor_idx").on(table.floorTopicId),
    check(
      "conversation_message_threads_placed_by_check",
      sql`${table.placedBy} IN (${sql.raw(sqlList(MESSAGE_THREAD_PLACER_VALUES))})`,
    ),
    check(
      "conversation_message_threads_apart_check",
      sql`${table.floorTopicId} <> ${table.topicId}`,
    ),
  ],
);

/**
 * A stretch of a talk in the agent's own words, for a run that starts anew.
 * Each message is in one stretch at most; folding two makes one of both. Read
 * and written for the talk's own conversation alone.
 */
export const conversationTopicSummaries = pgTable(
  "conversation_topic_summaries",
  {
    id: uuid().$type<TopicSummaryId>().primaryKey(),
    topicId: uuid("topic_id").$type<ConversationTopicId>().notNull(),
    text: text().notNull(),
    /** When its first message was written, which orders the stretches. */
    fromAt: timestamp("from_at", { withTimezone: true }).notNull(),
    writtenAt: timestamp("written_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "conversation_topic_summaries_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }).onDelete("cascade"),
    index("conversation_topic_summaries_topic_idx").on(
      table.topicId,
      table.fromAt,
    ),
    check(
      "conversation_topic_summaries_text_check",
      sql`char_length(${table.text}) BETWEEN 1 AND ${sql.raw(String(TOPIC_SUMMARY_TEXT_MAX))}`,
    ),
  ],
);

/**
 * What a stretch was made of: a message, and the Slack posts that show it or
 * its answer. A delete mark of any of them removes the whole stretch, and what
 * is left of its messages is summed up again.
 */
export const conversationTopicSummarySources = pgTable(
  "conversation_topic_summary_sources",
  {
    summaryId: uuid("summary_id").$type<TopicSummaryId>().notNull(),
    messageId: uuid("message_id").$type<ConversationInputId>().notNull(),
    /** Empty for a message Slack never held, with its team and channel. */
    slackTs: text("slack_ts").notNull().default(""),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
  },
  (table) => [
    primaryKey({
      name: "conversation_topic_summary_sources_pkey",
      columns: [table.summaryId, table.messageId, table.slackTs],
    }),
    foreignKey({
      name: "conversation_topic_summary_sources_summary_fk",
      columns: [table.summaryId],
      foreignColumns: [conversationTopicSummaries.id],
    }).onDelete("cascade"),
    index("conversation_topic_summary_sources_message_idx").on(table.messageId),
    index("conversation_topic_summary_sources_slack_idx")
      .on(table.slackTeamId, table.slackChannelId, table.slackTs)
      .where(sql`${table.slackTs} <> ''`),
    check(
      "conversation_topic_summary_sources_slack_check",
      sql`(${table.slackTs} = '' AND ${table.slackTeamId} IS NULL AND ${table.slackChannelId} IS NULL) OR (${table.slackTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$' AND ${table.slackTeamId} IS NOT NULL AND ${table.slackChannelId} IS NOT NULL)`,
    ),
  ],
);
