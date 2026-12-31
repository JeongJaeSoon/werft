import { boolean, index, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { sessions } from "./schema.ts";

/**
 * Which ended thread a thread goes on from: ids and a time, no text. A thread
 * may have more than one that goes on from it, as someone who may not see the
 * first opens another; whoever speaks is led to the newest they see.
 */
export const sessionContinuations = pgTable(
  "session_continuations",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id, { onDelete: "cascade" }),
    fromSessionId: uuid("from_session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** Whether what was said there went along. */
    carried: boolean().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("session_continuations_from_idx").on(
      table.fromSessionId,
      table.createdAt,
    ),
  ],
);
