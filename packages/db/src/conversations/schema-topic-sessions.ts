import type {
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { StoredSourceSet } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { conversationTurns } from "./schema.ts";

/**
 * What each topic's live session holds, as of the topic's turn last handed
 * out: which runtime has it and the places it read, for whichever API process
 * hands out the next. Holds no text. How the turn ended is in its
 * `conversation_turn_queue` row, written with its report. A row goes with its
 * turn, and once its session has idled out.
 */
export const conversationTopicSessions = pgTable(
  "conversation_topic_sessions",
  {
    topicId: uuid("topic_id").$type<ConversationTopicId>().primaryKey(),
    turnId: uuid("turn_id").$type<ConversationTurnId>().notNull(),
    runtimeId: uuid("runtime_id").$type<ConversationRuntimeId>().notNull(),
    // Every source the session may hold, all direct; null for none.
    sources: jsonb().$type<StoredSourceSet>(),
    // The session may hold what only an internal channel's turn is given.
    internal: boolean().notNull(),
    // Digests: what has to be the same for the session to go on, and the
    // instructions it holds ('' for none).
    basis: text().notNull(),
    instructionsDigest: text("instructions_digest").notNull(),
    // False when the session may be one started anew without them.
    instructionsSure: boolean("instructions_sure").notNull(),
    handedOutAt: timestamp("handed_out_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "conversation_topic_sessions_turn_fk",
      columns: [table.turnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("cascade"),
    index("conversation_topic_sessions_turn_idx").on(table.turnId),
    index("conversation_topic_sessions_handed_out_idx").on(table.handedOutAt),
    check(
      "conversation_topic_sessions_digest_check",
      sql`${table.basis} ~ '^[0-9a-f]{64}$' AND ${table.instructionsDigest} ~ '^([0-9a-f]{64})?$'`,
    ),
  ],
);
