import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions, type turns } from "./schema.ts";

/**
 * What was said in the session a session carries on from, a row a turn,
 * oldest first: a copy, whose words go when this session's content does. The
 * first row stays, emptied, for `from_session_id` alone (words-from.ts).
 * `from_session_id` is that session on every row, whichever session the words
 * were first said in. No foreign key to it: the words outlive it.
 */
export const sessionCarriedTurns = pgTable(
  "session_carried_turns",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    position: integer().notNull(),
    fromSessionId: uuid("from_session_id").notNull(),
    // What a person wrote, and their name then; null for a turn nobody wrote.
    asked: text(),
    askedBy: text("asked_by"),
    // What the agent said in answer; null when it said nothing.
    answered: text(),
    // The file storage lost records some of the answer may have been in.
    answerLost: boolean("answer_lost").notNull().default(false),
    saidAt: timestamp("said_at", { withTimezone: true }).notNull(),
    // As the turn's own: a direct one that was deleted withholds the row.
    sources: jsonb().$type<(typeof turns.$inferSelect)["sources"]>(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.position] }),
    index("session_carried_turns_from_idx").on(table.fromSessionId),
    // As the turns' own.
    index("session_carried_turns_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
  ],
);
