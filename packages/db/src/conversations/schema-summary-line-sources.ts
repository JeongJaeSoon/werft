import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { channelSummaryLines } from "./schema.ts";

// The Slack messages a summary line came from, and who said each, as the server
// read them off the input rows, else as an earlier line of the channel kept
// them, else with an unknown speaker. No foreign key to the input: an input row
// may go before the line does. A delete mark of the message removes the line,
// and so does an edit mark newer than the text it read.
export const channelSummaryLineSources = pgTable(
  "channel_summary_line_sources",
  {
    lineId: uuid("line_id")
      .notNull()
      .references(() => channelSummaryLines.id, { onDelete: "cascade" }),
    inputId: uuid("input_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    ts: text().notNull(),
    // The thread the message is in; null when it was not known.
    threadTs: text("thread_ts"),
    // As on conversation_inputs: requester_kind and requester_id.
    speakerKind: text("speaker_kind").notNull(),
    speakerId: text("speaker_id").notNull(),
    // When the text read was last edited; null: the message's ts. An edit
    // mark after it removes the line, one at or before it does not.
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.lineId, table.inputId] }),
    // For the delete and edit marks, which name a message by workspace.
    index("channel_summary_line_sources_message_idx").on(
      table.workspaceId,
      table.teamId,
      table.channelId,
      table.ts,
    ),
    check(
      "channel_summary_line_sources_slack_check",
      sql`${table.teamId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.ts} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
  ],
);
