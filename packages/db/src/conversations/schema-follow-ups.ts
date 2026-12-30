import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  TASK_INTERPRETATION_TEXT_MAX,
} from "@werft-ai/contracts";
import {
  FOLLOW_UP_END_REASON_VALUES,
  FOLLOW_UP_HOLD_REASON_VALUES,
  FOLLOW_UP_NOTE_KEPT,
  FOLLOW_UP_STATE_VALUES,
  type FollowUpEndReason,
  type FollowUpState,
} from "@werft-ai/contracts/follow-ups";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, turns } from "../schema.ts";
import { sqlList } from "../schema-shared.ts";
import {
  conversations,
  conversationTopics,
  conversationTurns,
} from "./schema.ts";

/**
 * A follow-up an agent's turn set in its thread, to wake a turn of the
 * agent's own there at `due_at`. One is open (pending, or held for a person)
 * per thread: setting another replaces it. It ends once, and its note, the
 * agent's own words, is kept only while open, till its time once a restart of
 * the thread's session ended it, till the turn it was told to has had it, or
 * for good where the stopped work it waited with closed.
 * Its place is its arming turn's, and it goes with that turn, or with the turn
 * it woke or was told to.
 */
export const conversationFollowUps = pgTable(
  "conversation_follow_ups",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    conversationId: uuid("conversation_id").$type<ConversationId>().notNull(),
    topicId: uuid("topic_id").$type<ConversationTopicId>().notNull(),
    armedTurnId: uuid("armed_turn_id").$type<ConversationTurnId>().notNull(),
    // The person who asked first along its chain of woken turns.
    askedByKind: text("asked_by_kind").$type<"user" | "slack_user">().notNull(),
    askedById: text("asked_by_id").notNull(),
    // The post its arming turn answered: its place alone.
    sourceTs: text("source_ts").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    note: text(),
    state: text().$type<FollowUpState>().notNull(),
    endReason: text("end_reason").$type<FollowUpEndReason>(),
    endedByUserId: uuid("ended_by_user_id"),
    wokenTurnId: uuid("woken_turn_id").$type<ConversationTurnId>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // When it was held; set only while held.
    heldAt: timestamp("held_at", { withTimezone: true }),
    // The one a restart of the thread's session ended that a person set again
    // as this. No foreign key: either row may go first, with its turn.
    rearmedFrom: uuid("rearmed_from"),
    // Since when its time wakes a turn: when it was set, and for one set
    // before any was woken, when the column was added.
    wakesSince: timestamp("wakes_since", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // The session's turn that was told it, once the stop it came due in was
    // over. Its note stays until that turn has had it for good.
    toldTurnId: bigint("told_turn_id", { mode: "number" }),
  },
  (table) => [
    foreignKey({
      name: "conversation_follow_ups_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "conversation_follow_ups_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }),
    foreignKey({
      name: "conversation_follow_ups_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }),
    // A delete of the conversation's records takes its turns, and these.
    foreignKey({
      name: "conversation_follow_ups_armed_turn_fk",
      columns: [table.armedTurnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_follow_ups_woken_turn_fk",
      columns: [table.wokenTurnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_follow_ups_told_turn_fk",
      columns: [table.toldTurnId],
      foreignColumns: [turns.id],
    }).onDelete("cascade"),
    uniqueIndex("conversation_follow_ups_open_uniq")
      .on(table.agentId, table.topicId)
      .where(sql`${table.state} IN ('pending', 'held')`),
    index("conversation_follow_ups_due_idx")
      .on(table.dueAt)
      .where(sql`${table.state} = 'pending'`),
    // Set again once, however often the button is pressed.
    uniqueIndex("conversation_follow_ups_rearmed_from_uniq")
      .on(table.rearmedFrom)
      .where(sql`${table.rearmedFrom} IS NOT NULL`),
    index("conversation_follow_ups_kept_note_idx")
      .on(table.dueAt)
      .where(sql`${table.state} = 'dropped' AND ${table.note} IS NOT NULL`),
    index("conversation_follow_ups_told_turn_idx")
      .on(table.toldTurnId)
      .where(sql`${table.toldTurnId} IS NOT NULL`),
    index("conversation_follow_ups_armed_turn_idx").on(table.armedTurnId),
    index("conversation_follow_ups_woken_turn_idx").on(table.wokenTurnId),
    index("conversation_follow_ups_agent_idx").on(
      table.agentId,
      table.createdAt,
    ),
    check(
      "conversation_follow_ups_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(FOLLOW_UP_STATE_VALUES))})`,
    ),
    check(
      "conversation_follow_ups_end_reason_check",
      sql`${table.endReason} IS NULL OR ${table.endReason} IN (${sql.raw(sqlList(FOLLOW_UP_END_REASON_VALUES))})`,
    ),
    check(
      "conversation_follow_ups_asked_by_check",
      sql`${table.askedByKind} IN ('user', 'slack_user') AND char_length(${table.askedById}) BETWEEN 1 AND 128`,
    ),
    check(
      "conversation_follow_ups_source_check",
      sql`${table.sourceTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
    check(
      "conversation_follow_ups_note_check",
      sql`${table.note} IS NULL OR char_length(${table.note}) BETWEEN 1 AND ${sql.raw(String(TASK_INTERPRETATION_TEXT_MAX))}`,
    ),
    check(
      "conversation_follow_ups_shape_check",
      sql`${table.dueAt} > ${table.createdAt}
        AND (${table.endedByUserId} IS NULL OR ${table.endReason} IS NOT DISTINCT FROM 'cancelled_by_person')
        AND (${table.heldAt} IS NOT NULL) = (${table.state} = 'held')
        AND (${table.toldTurnId} IS NULL OR ${table.state} = 'woken')
        AND CASE ${table.state}
        WHEN 'pending' THEN ${table.note} IS NOT NULL AND ${table.endReason} IS NULL AND ${table.endedAt} IS NULL
        WHEN 'held' THEN ${table.note} IS NOT NULL AND ${table.endReason} IS NOT NULL AND ${table.endReason} IN (${sql.raw(sqlList(FOLLOW_UP_HOLD_REASON_VALUES))}) AND ${table.endedAt} IS NULL
        WHEN 'woken' THEN ${table.endReason} IS NULL AND ${table.endedAt} IS NOT NULL AND (${table.toldTurnId} IS NOT NULL OR (${table.note} IS NULL AND ${table.wokenTurnId} IS NOT NULL))
        WHEN 'replaced' THEN ${table.note} IS NULL AND ${table.endReason} IS NULL AND ${table.endedAt} IS NOT NULL
        WHEN 'cancelled' THEN ${table.note} IS NULL AND ${table.endReason} IS NOT NULL AND ${table.endReason} IN ('cancelled_by_person', 'cancelled_by_agent') AND ${table.endedAt} IS NOT NULL
        ELSE (${table.note} IS NULL OR ${table.endReason} IN (${sql.raw(sqlList(FOLLOW_UP_NOTE_KEPT))})) AND ${table.endReason} IS NOT NULL AND ${table.endReason} NOT IN ('cancelled_by_person', 'cancelled_by_agent') AND ${table.endedAt} IS NOT NULL
      END`,
    ),
  ],
);
