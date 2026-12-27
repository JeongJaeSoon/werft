import { THREAD_POST_MODES, type ThreadPostMode } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, sessions } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { slackInstallations } from "./schema.ts";

/**
 * A personal session attached to the Slack thread it was asked from, for its
 * requester alone (ThreadPersonalSession). No session link: what reaches the
 * thread from it goes through readers of this table.
 */
export const threadPersonalSessions = pgTable(
  "thread_personal_sessions",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    threadTs: text("thread_ts").notNull(),
    /** No foreign key, like the session's owner: the session's delete takes it. */
    requesterUserId: uuid("requester_user_id").notNull(),
    postMode: text("post_mode").$type<ThreadPostMode>().notNull(),
    // The attempt whose engine last listed the post tool with no mark that a
    // person approves each call: it was `allow` then. That engine keeps the
    // entry it read, so a call of this attempt made once the mode is
    // `review` is refused. Null when none was. Not a foreign key: the ALTER
    // would lock attempts too.
    unmarkedAttemptId: text("unmarked_attempt_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "thread_personal_sessions_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "thread_personal_sessions_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    uniqueIndex("thread_personal_sessions_thread_requester_uniq").on(
      table.installationId,
      table.channelId,
      table.threadTs,
      table.requesterUserId,
    ),
    check(
      "thread_personal_sessions_post_mode_check",
      sql`${table.postMode} IN (${sqlLiterals(THREAD_POST_MODES)})`,
    ),
    check(
      "thread_personal_sessions_slack_check",
      sql`${table.channelId} ~ '^[A-Za-z0-9]{1,64}$' AND ${table.threadTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
  ],
);
