import type {
  MonitoringFailureReason,
  MonitoringSignal,
  MonitoringSource,
  MonitoringTarget,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/**
 * Where one source's monitoring data goes. `werft` is the server's own, the
 * other an engine's by its runtime kind. A row once made stays: with no
 * target it is disconnected, and the server's then says that the
 * environment's collector was carried over, or passed over, already.
 */
export const monitoringConnections = pgTable(
  "monitoring_connections",
  {
    source: text().$type<MonitoringSource>().primaryKey(),
    target: jsonb().$type<MonitoringTarget>(),
    signals: text().array().$type<MonitoringSignal[]>().notNull(),
    /** Whether the words of conversations and code go too: an engine's alone. */
    includeContent: boolean("include_content").notNull().default(false),
    /**
     * The whole traces address as the environment spelled it, while the
     * connection is the one carried over from there; null once it is saved
     * in the console.
     */
    environmentUrl: text("environment_url"),
    /** Whether a credential is stored in `secret_values`. */
    hasCredential: boolean("has_credential").notNull(),
    /** One more at each change, so a late word on the one before is dropped. */
    revision: integer().notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "monitoring_connections_source_check",
      sql`${table.source} IN ('werft', 'claude_agent_sdk')`,
    ),
    check(
      "monitoring_connections_content_check",
      sql`NOT (${table.source} = 'werft' AND ${table.includeContent})`,
    ),
    check(
      "monitoring_connections_signals_check",
      sql`${table.signals} <@ ARRAY['logs', 'metrics', 'traces'] AND (${table.target} IS NULL OR cardinality(${table.signals}) > 0)`,
    ),
  ],
);

/** How the last tries of each signal went, for the connection as it is now. */
export const monitoringSignalStates = pgTable(
  "monitoring_signal_states",
  {
    source: text()
      .$type<MonitoringSource>()
      .notNull()
      .references(() => monitoringConnections.source),
    signal: text().$type<MonitoringSignal>().notNull(),
    revision: integer().notNull(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    /** With its reason: the latest try failed. */
    failedAt: timestamp("failed_at", { withTimezone: true }),
    failureReason: text("failure_reason").$type<MonitoringFailureReason>(),
    failureStatus: integer("failure_status"),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.signal] }),
    check(
      "monitoring_signal_states_failure_check",
      sql`(${table.failedAt} IS NULL) = (${table.failureReason} IS NULL)`,
    ),
  ],
);

/**
 * Whose turn it is to send the metrics read from the database, and the
 * totals as they were last sent, so that another api process goes on from
 * them.
 */
export const monitoringMetricTurns = pgTable("monitoring_metric_turns", {
  source: text()
    .$type<MonitoringSource>()
    .primaryKey()
    .references(() => monitoringConnections.source),
  revision: integer().notNull(),
  /** One more at each turn taken: only its taker writes what it told. */
  turn: bigint({ mode: "number" }).notNull(),
  nextAt: timestamp("next_at", { withTimezone: true }).notNull(),
  told: jsonb().$type<unknown>(),
});

/**
 * Tokens the slack, scheduler and reconciler processes send their telemetry
 * to the api with. Good for that listener alone, by hash, for a short while.
 */
export const telemetrySenderTokens = pgTable(
  "telemetry_sender_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    /** Stamped over whatever `service.name` the sender writes. */
    service: text().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("telemetry_sender_tokens_expires_at_idx").on(table.expiresAt),
    check(
      "telemetry_sender_tokens_service_check",
      sql`${table.service} IN ('werft-slack', 'werft-scheduler', 'werft-reconciler')`,
    ),
  ],
);
