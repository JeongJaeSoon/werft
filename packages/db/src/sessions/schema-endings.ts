import {
  ENDING_ASKED_AS_VALUES,
  type EndingAskedAs,
} from "@werft-ai/contracts";
import type { EndingWork } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlLiterals } from "../sql-literals.ts";
import { sessions } from "./schema.ts";

/**
 * A session a person ended while its execution was still bound, from the
 * transaction that ended it. `receipt_id` is that request's receipt, which
 * says who ended it and how. Once the execution is seen gone the reconciler
 * fills `work`, what the session was doing outside then, by name only; api
 * replicas ask GitHub about what no record says (`read_due_at`), and the
 * reconciler tells the people whose work stays unconfirmed (`told_at`, set
 * whether or not there was anyone to tell).
 *
 * Also a turn's end on a request that expired, once it cut off such work and
 * its own line did not reach whoever it was for (tellWaitEnded): written told,
 * under an id of its own, with no execution to see gone (`gone_at` null).
 *
 * Also saves of an open session that keep failing, once Slack never took the
 * line that said so (unsaved-leave.ts): the same, with `work` empty and
 * `turn_id` the last turn that ran.
 *
 * Also work another agent handed on whose worker is silent (tellSilentHanded):
 * written told, once a session, with `work` and `gone_at` null and
 * `created_at` the end of the worker's lease.
 *
 * Also each time a session goes on from its last save (saved-point.ts), under
 * an id of its own: `saved_at` is that save, `turn_id` the last turn it does
 * not hold. Until `continued_at` the session waits: first for what `work` says
 * to be confirmed, and once told for a person's next message.
 *
 * Also each time an emergency stop gives up what a session had not saved
 * (unsaved-leave.ts): the same, continued at once with `gone_at` null, and
 * `saved_at` null too for a session with no save.
 */
export const sessionEndings = pgTable(
  "session_endings",
  {
    receiptId: uuid("receipt_id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    // The turn the ending may have cut; no key: a purge takes both.
    turnId: bigint("turn_id", { mode: "number" }),
    // The pushes (`session_pushes`) on their way then; later ones count too.
    openPushIds: uuid("open_push_ids").array().notNull(),
    work: jsonb().$type<EndingWork[]>(),
    /** When the execution was seen gone. */
    goneAt: timestamp("gone_at", { withTimezone: true }),
    toldAt: timestamp("told_at", { withTimezone: true }),
    /** When the reconciler looks next; null once nothing can change. */
    nextLookAt: timestamp("next_look_at", { withTimezone: true }).defaultNow(),
    /** When an api replica may ask GitHub next; null for nothing to ask. */
    readDueAt: timestamp("read_due_at", { withTimezone: true }),
    /** The save the session goes on from; null for one that ended. */
    savedAt: timestamp("saved_at", { withTimezone: true }),
    /** When it went on from there. */
    continuedAt: timestamp("continued_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("session_endings_session_idx").on(table.sessionId),
    index("session_endings_look_idx")
      .on(table.nextLookAt)
      .where(sql`${table.nextLookAt} IS NOT NULL`),
    index("session_endings_read_idx")
      .on(table.readDueAt)
      .where(sql`${table.readDueAt} IS NOT NULL`),
  ],
);

/**
 * One person told once that work of a session's end is unconfirmed: in a
 * direct message (`slack`), or for one with no Slack account linked in the
 * console's inbox until they open it; a message Slack never took is in the
 * inbox too. No text and no key to users: the inbox judges what they may see
 * when they read it, and the row outlives them.
 */
export const sessionEndingNotices = pgTable(
  "session_ending_notices",
  {
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => sessionEndings.receiptId, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    askedAs: text("asked_as").$type<EndingAskedAs>().notNull(),
    way: text({ enum: ["slack", "inbox"] }).notNull(),
    toldAt: timestamp("told_at", { withTimezone: true }).notNull().defaultNow(),
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.receiptId, table.userId] }),
    index("session_ending_notices_inbox_idx")
      .on(table.userId)
      .where(sql`${table.seenAt} IS NULL`),
    check(
      "session_ending_notices_check",
      sql`${table.askedAs} IN (${sqlLiterals(ENDING_ASKED_AS_VALUES)}) AND ${table.way} IN ('slack', 'inbox')`,
    ),
  ],
);
