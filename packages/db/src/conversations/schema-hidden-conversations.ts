import {
  CONVERSATION_DELETE_REASON_VALUES,
  CONVERSATION_HIDE_REASON_VALUES,
  CONVERSATION_HIDE_REQUEST_STATE_VALUES,
  type ConversationDeleteReason,
  type ConversationHideReason,
  type ConversationHideRequestState,
  type ConversationTopicId,
  HIDDEN_CONVERSATION_REASON_VALUES,
  HIDDEN_CONVERSATION_STATE_VALUES,
  type HiddenConversationReason,
  type HiddenConversationState,
  type SessionId,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlList } from "../schema-shared.ts";

/** A deletion that began, by its id; empty for every other hiding. */
const deletionBegun = (table: { id: AnyPgColumn; state: AnyPgColumn }) =>
  sql`(CASE WHEN ${table.state} IN ('deleting', 'deleted') THEN ${table.id}::text ELSE '' END)`;

/**
 * A hidden conversation: one Slack thread or DM topic with the sessions
 * opened from it, or one session no thread holds. The row is the hiding:
 * bringing the conversation back deletes it, and a deletion carried out keeps
 * it, so what is written in the thread later stays out as well. An earlier
 * release writes there all the same, and what it left can be hidden with a
 * row of its own. No words of the conversation, and no foreign keys: it
 * outlives what it names.
 *
 * A Slack thread is named by its place, so every agent's topic in it is
 * hidden, one made later too. topic_id is the topic it was hidden from, and
 * the only name of a topic kept on the web alone. session_id is the session
 * that stands for it.
 *
 * only_session_id is instead of all of these on a row of one session alone,
 * which nobody used for long: its record and files go, and what was said in
 * the conversation stays. Its day is on the session's row in session_cleanups,
 * and it is out of sight by that row.
 */
export const hiddenConversations = pgTable(
  "hidden_conversations",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sessionId: uuid("session_id").$type<SessionId>(),
    onlySessionId: uuid("only_session_id").$type<SessionId>(),
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
    slackThreadTs: text("slack_thread_ts"),
    /**
     * Something written in it stood in Slack as it was hidden; what tells so
     * goes with its deletion. Null on one an earlier release hid.
     */
    inSlack: boolean("in_slack"),
    state: text().$type<HiddenConversationState>().notNull(),
    reason: text().$type<HiddenConversationReason>().notNull(),
    /** Null once hidden again after a restore, whose record names no one. */
    hiddenByUserId: uuid("hidden_by_user_id"),
    /**
     * They could see it then, so its people ask an owner to bring it back;
     * else, and once hidden again, the primary owner.
     */
    hiderSaw: boolean("hider_saw").notNull(),
    hiddenAt: timestamp("hidden_at", { withTimezone: true }).notNull(),
    deleteReason: text("delete_reason").$type<ConversationDeleteReason>(),
    deleteByUserId: uuid("delete_by_user_id"),
    deleteAfter: timestamp("delete_after", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * When all of it was deleted as this release knows it. Null on one an
     * earlier release deleted, which the daily purge goes over once.
     */
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    /**
     * Whether its booked deletion put it out of sight, so that calling that
     * off shows it again. Null on one an earlier release booked.
     */
    deletionHid: boolean("deletion_hid"),
    /**
     * When Werft itself let its booked deletion go (releaseBookedDeletions),
     * until it is booked again.
     */
    deletionReleasedAt: timestamp("deletion_released_at", {
      withTimezone: true,
    }),
  },
  (table) => [
    // A place is hidden once at a time, beside its deletions that began.
    uniqueIndex("hidden_conversations_thread_uniq")
      .on(
        table.workspaceId,
        table.slackTeamId,
        table.slackChannelId,
        table.slackThreadTs,
        deletionBegun(table),
      )
      .where(sql`${table.slackThreadTs} IS NOT NULL`),
    uniqueIndex("hidden_conversations_topic_uniq")
      .on(table.topicId, deletionBegun(table))
      .where(sql`${table.topicId} IS NOT NULL`),
    // For the sessions no thread or topic names.
    uniqueIndex("hidden_conversations_session_uniq")
      .on(table.sessionId)
      .where(sql`${table.topicId} IS NULL AND ${table.slackThreadTs} IS NULL`),
    uniqueIndex("hidden_conversations_only_session_uniq")
      .on(table.onlySessionId)
      .where(sql`${table.onlySessionId} IS NOT NULL`),
    index("hidden_conversations_workspace_idx").on(
      table.workspaceId,
      table.hiddenAt,
      table.id,
    ),
    // The deletions whose days may have run out, and those cut short.
    index("hidden_conversations_delete_after_idx")
      .on(table.deleteAfter)
      .where(sql`${table.state} IN ('delete_scheduled', 'deleting')`),
    check(
      "hidden_conversations_value_check",
      sql`${table.state} IN (${sql.raw(sqlList(HIDDEN_CONVERSATION_STATE_VALUES))})
        AND ${table.reason} IN (${sql.raw(sqlList(HIDDEN_CONVERSATION_REASON_VALUES))})
        AND (${table.deleteReason} IS NULL
          OR ${table.deleteReason} IN (${sql.raw(sqlList(CONVERSATION_DELETE_REASON_VALUES))}))`,
    ),
    check(
      "hidden_conversations_names_check",
      sql`CASE WHEN ${table.onlySessionId} IS NULL
          THEN num_nonnulls(${table.sessionId}, ${table.topicId}) > 0
            AND num_nonnulls(${table.slackTeamId}, ${table.slackChannelId}, ${table.slackThreadTs}) IN (0, 3)
          ELSE num_nonnulls(${table.sessionId}, ${table.topicId}, ${table.slackTeamId}, ${table.slackChannelId}, ${table.slackThreadTs}) = 0 END`,
    ),
    check(
      "hidden_conversations_state_check",
      sql`num_nonnulls(${table.deleteReason}, ${table.deleteAfter})
          = CASE WHEN ${table.state} = 'hidden' OR ${table.onlySessionId} IS NOT NULL THEN 0 ELSE 2 END
        AND (${table.onlySessionId} IS NULL OR ${table.state} <> 'hidden')
        AND (${table.state} <> 'hidden' OR ${table.deleteByUserId} IS NULL)
        AND (${table.state} = 'deleted') = (${table.deletedAt} IS NOT NULL)
        AND (${table.state} = 'hidden' OR ${table.deletionReleasedAt} IS NULL)
        AND (${table.state} = 'deleted' OR ${table.clearedAt} IS NULL)`,
    ),
  ],
);

/**
 * A person's request to have a conversation of theirs hidden. Ids, times and
 * the reason they chose alone; the row stays as what became of it.
 */
export const conversationHideRequests = pgTable(
  "conversation_hide_requests",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    sessionId: uuid("session_id").$type<SessionId>(),
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    state: text().$type<ConversationHideRequestState>().notNull(),
    /** Null when they chose none. */
    reason: text().$type<ConversationHideReason>(),
    requestedByUserId: uuid("requested_by_user_id").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    /** Null when hidden again after a restore, as `hiddenByUserId` is. */
    settledByUserId: uuid("settled_by_user_id"),
  },
  (table) => [
    // One request waits for a conversation at a time.
    uniqueIndex("conversation_hide_requests_topic_uniq")
      .on(table.topicId)
      .where(sql`${table.topicId} IS NOT NULL AND ${table.state} = 'waiting'`),
    uniqueIndex("conversation_hide_requests_session_uniq")
      .on(table.sessionId)
      .where(
        sql`${table.sessionId} IS NOT NULL AND ${table.state} = 'waiting'`,
      ),
    index("conversation_hide_requests_waiting_idx")
      .on(table.workspaceId, table.requestedAt, table.id)
      .where(sql`${table.state} = 'waiting'`),
    check(
      "conversation_hide_requests_value_check",
      sql`${table.state} IN (${sql.raw(sqlList(CONVERSATION_HIDE_REQUEST_STATE_VALUES))})
        AND (${table.reason} IS NULL
          OR ${table.reason} IN (${sql.raw(sqlList(CONVERSATION_HIDE_REASON_VALUES))}))
        AND num_nonnulls(${table.sessionId}, ${table.topicId}) > 0
        AND (${table.state} = 'waiting') = (${table.settledAt} IS NULL)
        AND (${table.settledAt} IS NOT NULL OR ${table.settledByUserId} IS NULL)`,
    ),
  ],
);
