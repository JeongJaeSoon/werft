import {
  CHANNEL_INTRODUCTION_STATES,
  CHANNEL_INTRODUCTION_TURN_TRIES,
  type ChannelIntroductionDraft,
  type ChannelIntroductionState,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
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
 * A channel's one introduction after a person invited the agent's bot to it,
 * or chose the channel in the console (ChannelIntroductionStore): written
 * before any model is asked, so a join sent again, or a later invite, finds
 * it. No message text.
 */
export const channelIntroductions = pgTable(
  "channel_introductions",
  {
    installationId: uuid("installation_id").notNull(),
    channelId: text("channel_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    /**
     * The Slack user who invited the bot; a person, as Slack said then. Null
     * for a channel chosen in the console that no person has invited the bot
     * to.
     */
    inviterSlackUserId: text("inviter_slack_user_id"),
    state: text().$type<ChannelIntroductionState>().notNull(),
    /** When it was queued; null while it awaits its join or approval. */
    queuedAt: timestamp("queued_at", { withTimezone: true }),
    /** How many turns were written for it. */
    attempt: integer().notNull().default(0),
    // Its latest turn, the channel's conversation and the topic every try
    // runs in, once written. Kept by id alone: a delete of the conversation's
    // records takes those, and this row stays to say the channel was met.
    turnId: uuid("turn_id"),
    conversationId: uuid("conversation_id"),
    topicId: uuid("topic_id"),
    /** The tasks its turn offered, as it decided them; null before that. */
    drafts: jsonb().$type<ChannelIntroductionDraft[]>(),
    /** Its post's ts once Slack took it. */
    postedTs: text("posted_ts"),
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
    // Queued from its join and approval on; a turn's states name their turn; tries
    // within their count; a post's ts as Slack writes one.
    check(
      "channel_introductions_turn_check",
      sql`(${table.queuedAt} IS NULL) = (${table.state} IN ('awaiting_join', 'awaiting_approval')) AND (${table.turnId} IS NOT NULL OR ${table.state} NOT IN ('turn_queued', 'recorded', 'posting', 'posted', 'silent')) AND ${table.attempt} BETWEEN 0 AND ${sql.raw(String(CHANNEL_INTRODUCTION_TURN_TRIES))} AND (${table.postedTs} IS NULL OR ${table.postedTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$')`,
    ),
    // The introduction an ended turn's decision is written on.
    index("channel_introductions_turn_idx")
      .on(table.turnId)
      .where(sql`${table.turnId} IS NOT NULL`),
  ],
);
