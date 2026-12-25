import {
  boolean,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions } from "./schema.ts";

// What a stop did, under the key of the request that asked for it: a retry
// of that request replays it, so it never cancels or interrupts later work.
export const sessionStops = pgTable(
  "session_stops",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    // Which request the row replays: a key used for one is a conflict for
    // the other.
    kind: text({ enum: ["stop", "restart"] })
      .notNull()
      .default("stop"),
    cancelled: integer().notNull(),
    // The turn sequence the stop interrupted; null when none was running.
    runningTurnId: text("running_turn_id"),
    // Whoever asked, when they may not control the session: the stop took
    // their own queued input alone. Null: it took all there was.
    ownInputOf: uuid("own_input_of"),
    // Whether that stop left turns queued that they did not ask for.
    othersWait: boolean("others_wait").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.idempotencyKey] })],
);
