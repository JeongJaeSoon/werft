import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sessions } from "../schema.ts";

// A Slack thread a conversation turn handed a message from to an open task
// in another thread: one row a thread, naming the task the thread
// last handed to. The task's reports go to its own thread alone; this row
// keeps the pointer line in the mirror thread to one per change of task,
// which `rev` counts. Slack ids only, never text.
export const taskThreadMirrors = pgTable(
  "task_thread_mirrors",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    rev: integer().notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("task_thread_mirrors_thread_idx").on(
      table.installationId,
      table.channelId,
      table.threadTs,
    ),
    index("task_thread_mirrors_session_idx").on(table.sessionId),
    check("task_thread_mirrors_rev_check", sql`${table.rev} >= 1`),
  ],
);
