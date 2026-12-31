import {
  THREAD_NOT_CARRIED_VALUES,
  type ThreadNotCarried,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlList } from "../schema-shared.ts";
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
    /** Why what was said there did not go along; null when it did. */
    notCarried: text("not_carried").$type<ThreadNotCarried>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("session_continuations_from_idx").on(
      table.fromSessionId,
      table.createdAt,
    ),
    check(
      "session_continuations_not_carried_check",
      sql`${table.notCarried} IS NULL OR ${table.notCarried} IN (${sql.raw(sqlList(THREAD_NOT_CARRIED_VALUES))})`,
    ),
  ],
);
