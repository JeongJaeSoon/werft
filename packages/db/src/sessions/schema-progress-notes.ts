import { sql } from "drizzle-orm";
import {
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions } from "./schema.ts";

// What the agent last said of where its session's work stands, one row a
// session: each write replaces the row, and `revision` counts them so that a
// post showing one knows when it is behind. The words are the agent's, with
// secret-shaped values masked before they get here.
export const sessionProgressNotes = pgTable(
  "session_progress_notes",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id),
    // The turn that wrote it.
    turnSequence: integer("turn_sequence").notNull(),
    // The note's steps (storedProgressNote), or an earlier release's plan.
    plan: text(),
    // The current step's title.
    now: text(),
    changed: text(),
    learned: text(),
    blockedOn: text("blocked_on"),
    revision: integer().notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "session_progress_notes_said_check",
      sql`${table.plan} IS NOT NULL OR ${table.now} IS NOT NULL`,
    ),
  ],
);
