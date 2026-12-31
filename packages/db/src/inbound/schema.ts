import {
  type AgentId,
  type ConversationTurnId,
  INBOUND_DROP_REASON_VALUES,
  INBOUND_SOURCE_VALUES,
  INBOUND_STATE_VALUES,
  INBOUND_TARGET_KIND_VALUES,
  type InboundSource,
  type InboundState,
  type InboundTargetKind,
  type SessionId,
  type WaitId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  STORED_WAIT_KIND_VALUES,
  type StoredWaitKind,
  sqlList,
} from "../schema-shared.ts";

/** The most a row's facts may take, as bytes of the jsonb written out. */
export const INBOUND_FACTS_MAX_BYTES = 8192;

/**
 * What came in from outside for an agent, and what became of it. It records
 * what set an agent moving, so a row is never deleted and names no other row
 * by a foreign key: it stays when its session or its wait is gone. There is no
 * column for the text of what came in. A row changes once, from `received` to
 * how it ended, which the trigger inbound_events_settle_once holds to.
 */
export const inboundEvents = pgTable(
  "inbound_events",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull().$type<WorkspaceId>(),
    agentId: uuid("agent_id").notNull().$type<AgentId>(),
    source: text().notNull().$type<InboundSource>(),
    kind: text().notNull().$type<StoredWaitKind>(),
    // Tells one event from another of the same source and target.
    dedupeKey: text("dedupe_key").notNull(),
    targetKind: text("target_kind").notNull().$type<InboundTargetKind>(),
    targetId: uuid("target_id").$type<WaitId>(),
    // Where it came from: the Slack inbound row, or the mark of a GitHub read.
    originRef: text("origin_ref"),
    // Names, numbers and ids of what was seen, never text anyone wrote.
    facts: jsonb().notNull().$type<Record<string, unknown>>(),
    // The body, for a source that cannot be read again. None does yet.
    payload: jsonb(),
    state: text().notNull().default("received").$type<InboundState>(),
    // Why it was dropped or failed.
    reason: text(),
    turnSessionId: uuid("turn_session_id").$type<SessionId>(),
    turnSequence: integer("turn_sequence"),
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
    // The row this one sends again.
    resendOf: uuid("resend_of"),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "inbound_events_resend_fk",
      columns: [table.resendOf],
      foreignColumns: [table.id],
    }),
    // A row for nothing has no target id, and two of those are still one.
    uniqueIndex("inbound_events_dedupe_uniq").on(
      table.source,
      table.dedupeKey,
      table.targetKind,
      sql`coalesce(${table.targetId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index("inbound_events_agent_idx").on(table.agentId, table.receivedAt),
    index("inbound_events_target_idx").on(table.targetId, table.receivedAt),
    // What woke a conversation's turn: whose request it carries on.
    index("inbound_events_conversation_turn_idx")
      .on(table.conversationTurnId)
      .where(sql`${table.conversationTurnId} IS NOT NULL`),
    index("inbound_events_open_idx")
      .on(table.receivedAt)
      .where(sql`${table.state} = 'received'`),
    check(
      "inbound_events_source_check",
      sql`${table.source} IN (${sql.raw(sqlList(INBOUND_SOURCE_VALUES))})`,
    ),
    check(
      "inbound_events_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(STORED_WAIT_KIND_VALUES))})`,
    ),
    check(
      "inbound_events_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(INBOUND_STATE_VALUES))})`,
    ),
    check(
      "inbound_events_target_check",
      sql`${table.targetKind} IN (${sql.raw(sqlList(INBOUND_TARGET_KIND_VALUES))})
        AND (${table.targetKind} = 'none') = (${table.targetId} IS NULL)`,
    ),
    check(
      "inbound_events_ref_check",
      sql`char_length(${table.dedupeKey}) BETWEEN 1 AND 256
        AND (${table.originRef} IS NULL OR char_length(${table.originRef}) BETWEEN 1 AND 256)`,
    ),
    check(
      "inbound_events_facts_check",
      sql`jsonb_typeof(${table.facts}) = 'object'
        AND octet_length(${table.facts}::text) <= ${sql.raw(String(INBOUND_FACTS_MAX_BYTES))}`,
    ),
    // A body is kept only while the row is open, or after it broke.
    check(
      "inbound_events_payload_check",
      sql`${table.payload} IS NULL OR ${table.state} IN ('received', 'failed')`,
    ),
    check(
      "inbound_events_reason_check",
      sql`CASE ${table.state}
        WHEN 'dropped' THEN ${table.reason} IS NOT NULL AND ${table.reason} IN (${sql.raw(sqlList(INBOUND_DROP_REASON_VALUES))})
        WHEN 'failed' THEN ${table.reason} IS NOT NULL AND char_length(${table.reason}) BETWEEN 1 AND 64
        ELSE ${table.reason} IS NULL
      END`,
    ),
    // Delivered names the one turn it stood up; nothing else names a turn.
    check(
      "inbound_events_turn_check",
      sql`(${table.turnSessionId} IS NULL) = (${table.turnSequence} IS NULL)
        AND num_nonnulls(${table.turnSessionId}, ${table.conversationTurnId})
          = CASE WHEN ${table.state} = 'delivered' THEN 1 ELSE 0 END`,
    ),
    check(
      "inbound_events_settled_check",
      sql`(${table.state} = 'received') = (${table.settledAt} IS NULL)`,
    ),
  ],
);
