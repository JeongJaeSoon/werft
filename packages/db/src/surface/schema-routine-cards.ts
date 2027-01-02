import {
  ROUTINE_CARD_ACT_VALUES,
  type RoutineCardAct,
} from "@werft-ai/contracts";
import type {
  RoutineCardChanges,
  RoutineCardTarget,
  RoutineWords,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  agents,
  conversationTopics,
  conversationTurns,
  routines,
  sessions,
} from "../schema.ts";
import { sqlList } from "../schema-shared.ts";

/**
 * The cards a person presses to have what they asked an agent done to a
 * routine. One open at most for a routine where it was asked for (`subject`),
 * changed in place when it is asked for again; `version` counts what it showed.
 */
export const routineCards = pgTable(
  "routine_cards",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    act: text().$type<RoutineCardAct>().notNull(),
    subject: text().notNull(),
    routineId: uuid("routine_id"),
    // Asked for in a session, by the sequence of its turn; or in a conversation.
    sessionId: uuid("session_id").references(() => sessions.id, {
      onDelete: "cascade",
    }),
    turnSequence: integer("turn_sequence"),
    topicId: uuid("topic_id"),
    turnId: uuid("turn_id"),
    version: integer().notNull().default(1),
    before: jsonb().$type<RoutineWords>(),
    revision: integer(),
    changes: jsonb().$type<RoutineCardChanges>().notNull(),
    target: jsonb().$type<RoutineCardTarget>(),
    // Where the results go once it is pressed: a channel, or the agent's talk
    // with a team.
    channelId: text("channel_id"),
    talkTeamId: uuid("talk_team_id"),
    threadTs: text("thread_ts"),
    // Its routine is one no guest is to know of.
    closedToGuests: boolean("closed_to_guests").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // No foreign key: the record outlives the account.
    decidedByUserId: uuid("decided_by_user_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "routine_cards_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "routine_cards_routine_fk",
      columns: [table.routineId],
      foreignColumns: [routines.id],
    }),
    foreignKey({
      name: "routine_cards_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }),
    // A delete of the conversation's records takes its turns, and these.
    foreignKey({
      name: "routine_cards_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    uniqueIndex("routine_cards_open_uniq")
      .on(sql`coalesce(${table.sessionId}, ${table.topicId})`, table.subject)
      .where(sql`${table.decidedAt} IS NULL`),
    index("routine_cards_session_idx").on(table.sessionId),
    index("routine_cards_topic_idx").on(table.topicId),
    index("routine_cards_turn_idx").on(table.turnId),
    check(
      "routine_cards_place_check",
      sql`(${table.sessionId} IS NULL) = (${table.turnSequence} IS NULL) AND (${table.topicId} IS NULL) = (${table.turnId} IS NULL) AND num_nonnulls(${table.sessionId}, ${table.topicId}) = 1`,
    ),
    check(
      "routine_cards_value_check",
      sql`${table.act} IN (${sql.raw(sqlList([...ROUTINE_CARD_ACT_VALUES]))}) AND (${table.act} = 'make') = (${table.before} IS NULL) AND (${table.act} = 'make') = (${table.revision} IS NULL) AND (${table.act} = 'make') = (${table.target} IS NOT NULL) AND (${table.act} = 'make' OR ${table.routineId} IS NOT NULL) AND (${table.decidedAt} IS NULL) = (${table.decidedByUserId} IS NULL) AND ${table.version} >= 1`,
    ),
  ],
);
