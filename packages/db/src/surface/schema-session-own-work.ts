import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, sessions } from "../schema.ts";

/**
 * A personal session that does, on its person's own accounts, what they asked
 * for in a session others read too: as `thread_personal_sessions` is for a
 * Slack thread. One a person and session.
 */
export const sessionOwnWork = pgTable(
  "session_own_work",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** The session it was asked in, where its posts go. */
    ofSessionId: uuid("of_session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    /** No foreign key, like the session's owner: the session's delete takes it. */
    requesterUserId: uuid("requester_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "session_own_work_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    uniqueIndex("session_own_work_of_requester_uniq").on(
      table.ofSessionId,
      table.requesterUserId,
    ),
  ],
);

/**
 * What a person posted from such a session to the one it is of: read by
 * whoever reads that session.
 */
export const sessionPosts = pgTable(
  "session_posts",
  {
    id: uuid().primaryKey(),
    /** The session it was posted to. */
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** The question it answers. No foreign key: the post outlives a server. */
    askId: uuid("ask_id").notNull(),
    /** The turn that question came up in, which it is shown under. */
    turnSequence: integer("turn_sequence").notNull(),
    /** No foreign key: the post stays when its person's session is gone. */
    fromSessionId: uuid("from_session_id").notNull(),
    requesterUserId: uuid("requester_user_id").notNull(),
    text: text().notNull(),
    textHash: text("text_hash").notNull(),
    /** The MCP servers its person's own account was used of, by name. */
    servers: text().array().notNull(),
    /**
     * The `slack_outbox` row of the same post, where the session answers in a
     * Slack thread too: nobody reads this one until Slack took that. Null once
     * it has, and for a session of the web alone.
     */
    awaitsSlackPost: uuid("awaits_slack_post"),
    postedAt: timestamp("posted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // The same text again, from a call made twice, posts nothing.
    uniqueIndex("session_posts_from_text_uniq").on(
      table.fromSessionId,
      table.textHash,
    ),
    index("session_posts_session_idx").on(table.sessionId, table.postedAt),
    index("session_posts_awaiting_idx")
      .on(table.awaitsSlackPost)
      .where(sql`${table.awaitsSlackPost} IS NOT NULL`),
  ],
);
