import {
  CHANNEL_INTRODUCTION_STATES,
  type ChannelIntroductionState,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { slackInstallations } from "./schema.ts";

/**
 * A channel's one introduction after a person invited the agent's bot to it
 * (ChannelIntroductionStore): written before any model is asked, so a join
 * sent again, or a later invite, finds it. No message text.
 */
export const channelIntroductions = pgTable(
  "channel_introductions",
  {
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    /** The Slack user who invited the bot; a person, as Slack said then. */
    inviterSlackUserId: text("inviter_slack_user_id").notNull(),
    state: text().$type<ChannelIntroductionState>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "channel_introductions_pkey",
      columns: [table.installationId, table.channelId],
    }),
    foreignKey({
      name: "channel_introductions_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "channel_introductions_installation_fk",
      columns: [table.workspaceId, table.installationId],
      foreignColumns: [slackInstallations.workspaceId, slackInstallations.id],
    }),
    check(
      "channel_introductions_state_check",
      sql`${table.state} IN (${sqlLiterals(CHANNEL_INTRODUCTION_STATES)})`,
    ),
    check(
      "channel_introductions_slack_check",
      sql`${table.channelId} ~ '^[A-Za-z0-9]{1,64}$' AND ${table.inviterSlackUserId} ~ '^[A-Za-z0-9]{1,64}$'`,
    ),
  ],
);
