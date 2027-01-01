import type { ListedNoticeKind } from "@werft-ai/contracts/notices";
import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { users, workspaces } from "../access-control/schema.ts";

/**
 * What the console's notices tab lists: one row per event, notice and person,
 * whether or not Slack told them. Kept for `SYSTEM_NOTICE_KEPT_DAYS`, and one
 * that asks for something for as long as that is not done.
 */
export const systemNotices = pgTable(
  "system_notices",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** What happened, as `slack_member_notices` calls it. */
    sourceKey: text("source_key").notNull(),
    /** No check: a new kind needs no migration. */
    kind: text().$type<ListedNoticeKind>().notNull(),
    /**
     * Of people, agents and sessions their ids alone; what they are called is
     * looked up as it is read. Nothing anyone said in a conversation.
     */
    facts: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (table) => [
    unique("system_notices_event_key").on(
      table.workspaceId,
      table.sourceKey,
      table.kind,
      table.userId,
    ),
    index("system_notices_reader_idx").on(
      table.workspaceId,
      table.userId,
      table.createdAt,
    ),
    index("system_notices_created_at_idx").on(table.createdAt),
  ],
);
