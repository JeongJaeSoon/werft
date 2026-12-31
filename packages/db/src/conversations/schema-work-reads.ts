import type { ConversationTurnId } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions } from "../schema.ts";
import { conversationTurns } from "./schema.ts";

/**
 * The agent's other work a turn, or a session, was told of: which, and the
 * channels its words were said in, null where that is not known. Never the
 * words. `work_id` is a session's or a task proposal's, kept past either.
 * Goes with who read it.
 */
export const agentWorkReads = pgTable(
  "agent_work_reads",
  {
    turnId: uuid("turn_id").$type<ConversationTurnId>(),
    sessionId: uuid("session_id"),
    workId: uuid("work_id").notNull(),
    channelIds: text("channel_ids").array(),
    // False where only that there is such work and how it stands was told.
    toldWords: boolean("told_words").notNull().default(true),
    // Whether the work held what a package update says as it was told, and was
    // closed to guests for it. Null from an image before the column.
    ofUpdate: boolean("of_update"),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "agent_work_reads_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_work_reads_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
    uniqueIndex("agent_work_reads_turn_idx")
      .on(table.turnId, table.workId)
      .where(sql`${table.turnId} IS NOT NULL`),
    uniqueIndex("agent_work_reads_session_idx")
      .on(table.sessionId, table.workId)
      .where(sql`${table.sessionId} IS NOT NULL`),
    check(
      "agent_work_reads_reader_check",
      sql`num_nonnulls(${table.turnId}, ${table.sessionId}) = 1`,
    ),
  ],
);
