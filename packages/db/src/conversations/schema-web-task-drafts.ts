import type { ConversationTurnId } from "@werft-ai/contracts";
import type { StoredSourceSet } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { conversationTurns } from "./schema.ts";

/**
 * What a web turn's unclear task was drafted as, for its person to start: it
 * opens nothing until they accept a text, and then with that text alone. Goes
 * with its turn.
 */
export const webTaskDrafts = pgTable(
  "web_task_drafts",
  {
    turnId: uuid("turn_id")
      .$type<ConversationTurnId>()
      .primaryKey()
      .references(() => conversationTurns.id, { onDelete: "cascade" }),
    // As the person is shown it.
    body: text().notNull(),
    repository: text(),
    // All the draft may be made of, as it was made: places and input ids,
    // never text.
    sources: jsonb().$type<StoredSourceSet>().notNull(),
    acceptedBody: text("accepted_body"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "web_task_drafts_accepted_check",
      sql`(${table.acceptedBody} IS NULL) = (${table.acceptedAt} IS NULL)`,
    ),
  ],
);
