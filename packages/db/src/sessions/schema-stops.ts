import {
  boolean,
  integer,
  jsonb,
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
    // What the row replays: a key of one is a conflict for the others. An
    // `interrupt` is a stop of one turn, whose replay its receipt is: its key
    // here is its own, so no other's is taken.
    kind: text({ enum: ["stop", "restart", "interrupt"] })
      .notNull()
      .default("stop"),
    cancelled: integer().notNull(),
    // The turn sequence the stop interrupted; null when none was running.
    runningTurnId: text("running_turn_id"),
    // Of a restart: the last turn before it, who asked (null: an agent's
    // key), and how many open requests went with it.
    throughTurn: integer("through_turn"),
    byUserId: uuid("by_user_id"),
    requestsCancelled: integer("requests_cancelled").notNull().default(0),
    // Whoever asked, when they may not control the session: the stop took
    // their own queued input alone. Null: it took all there was.
    ownInputOf: uuid("own_input_of"),
    // Whether that stop left turns queued that they did not ask for.
    othersWait: boolean("others_wait").notNull().default(false),
    // How many of the session's open waits it stopped, what the session had
    // handed to other agents counted as one.
    waits: integer().notNull().default(0),
    // The person who asked; null for a key's stop, and in rows from before.
    askedBy: uuid("asked_by"),
    // Whose word the session waits for since (`receiptActorSchema`): a
    // person's, or the key that stopped it. Null where the stop holds nothing,
    // and in rows from before it did.
    heldBy: jsonb("held_by"),
    // The turn, by its sequence, of the one message the stop took back: its
    // person took it out, so it is no word of theirs since. Null for others.
    takenOut: integer("taken_out"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.idempotencyKey] })],
);
