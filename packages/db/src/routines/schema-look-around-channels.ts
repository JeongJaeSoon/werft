import type {
  ConversationTurnId,
  LookAroundChannelSkip,
} from "@werft-ai/contracts";
import {
  type ChannelFinding,
  LOOK_AROUND_CHANNEL_STATES,
  LOOK_AROUND_CHANNEL_TURN_TRIES,
  type LookAroundChannelState,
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
import { sqlLiterals } from "../sql-literals.ts";
import { routineRuns } from "./schema.ts";

const LOOK_AROUND_CHANNEL_SKIP_VALUES = [
  "private_channel",
  "external_shared",
  "sharing_unconfirmed",
  "channel_off",
  "not_in_channel",
  "outsiders_here",
  "unavailable",
] as const satisfies readonly LookAroundChannelSkip[];

/**
 * How a look-around run read one Slack channel it watches. Never a post: what
 * may be worth a task, in the turn's own words, only until the run's session
 * has it.
 */
export const lookAroundChannels = pgTable(
  "look_around_channels",
  {
    runId: uuid("run_id").notNull(),
    /** The channel's place among its routine's sources. */
    sourceId: uuid("source_id").notNull(),
    channelId: text("channel_id").notNull(),
    channelName: text("channel_name"),
    state: text().$type<LookAroundChannelState>().notNull().default("queued"),
    reason: text().$type<LookAroundChannelSkip>(),
    /** How many turns were written for it. */
    attempt: integer().notNull().default(0),
    // Its latest turn, by id alone: a delete of the conversation's records
    // takes the turn, and this row stays the run's record.
    turnId: uuid("turn_id").$type<ConversationTurnId>(),
    posts: integer().notNull().default(0),
    findings: jsonb()
      .$type<ChannelFinding[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "look_around_channels_pkey",
      columns: [table.runId, table.sourceId],
    }),
    foreignKey({
      name: "look_around_channels_run_fk",
      columns: [table.runId],
      foreignColumns: [routineRuns.id],
    }).onDelete("cascade"),
    // The channel a turn's tools read, and its report is written on.
    index("look_around_channels_turn_idx")
      .on(table.turnId)
      .where(sql`${table.turnId} IS NOT NULL`),
    check(
      "look_around_channels_state_check",
      sql`${table.state} IN (${sqlLiterals(LOOK_AROUND_CHANNEL_STATES)}) AND (${table.state} = 'skipped') = (${table.reason} IS NOT NULL) AND (${table.reason} IS NULL OR ${table.reason} IN (${sqlLiterals(LOOK_AROUND_CHANNEL_SKIP_VALUES)})) AND (${table.turnId} IS NOT NULL OR ${table.state} NOT IN ('turn_queued', 'read')) AND (${table.state} <> 'skipped' OR ${table.findings} = '[]'::jsonb)`,
    ),
    check(
      "look_around_channels_value_check",
      sql`${table.channelId} ~ '^[A-Za-z0-9_-]{1,64}$' AND ${table.posts} >= 0 AND ${table.attempt} BETWEEN 0 AND ${sql.raw(String(LOOK_AROUND_CHANNEL_TURN_TRIES))}`,
    ),
  ],
);
