import {
  HIDDEN_SESSION_RELATION_VALUES,
  type HiddenSessionRelation,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlList } from "../schema-shared.ts";
import { sessions } from "./schema.ts";

/**
 * A session an owner hid with a conversation, once for each conversation it
 * was hidden with: it is shown again when no row is left. Hidden, nothing of
 * it changes and the cleanup of unused sessions leaves it alone.
 * hidden_id is the conversation's row, which the layer above keeps, so it has
 * no foreign key.
 */
export const hiddenSessions = pgTable(
  "hidden_sessions",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    hiddenId: uuid("hidden_id").notNull(),
    relation: text().$type<HiddenSessionRelation>().notNull(),
    /**
     * The booked deletion of a conversation hidden before took it along, so
     * calling that off shows it again.
     */
    byDeletion: boolean("by_deletion").notNull().default(false),
  },
  (table) => [
    primaryKey({
      name: "hidden_sessions_pkey",
      columns: [table.sessionId, table.hiddenId],
    }),
    index("hidden_sessions_hidden_idx").on(table.hiddenId),
    check(
      "hidden_sessions_relation_check",
      sql`${table.relation} IN (${sql.raw(sqlList(HIDDEN_SESSION_RELATION_VALUES))})`,
    ),
  ],
);
