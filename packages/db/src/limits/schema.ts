import {
  AGENT_BUDGET_ALERT_LINE_VALUES,
  type AgentBudgetAlertLine,
  BUDGET_ACCOUNT_KIND_VALUES,
  BUDGET_LIMIT_SUBJECT_VALUES,
  BUDGET_RESERVATION_STATE_VALUES,
  BUDGET_ROOT_KIND_VALUES,
  BUDGET_UNKNOWN_RESOLUTION_VALUES,
  type BudgetAccountId,
  type BudgetAccountKind,
  type BudgetLimitSubject,
  type BudgetReservationState,
  type BudgetRootKind,
  type BudgetUnknownResolution,
  CONVERSATION_CALL_CLASS_VALUES,
  CONVERSATION_CALL_STATE_VALUES,
  type ConversationCallClass,
  type ConversationCallId,
  type ConversationCallKey,
  type ConversationCallState,
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  MODEL_CALL_END_VALUES,
  MODEL_CALL_KIND_VALUES,
  MODEL_CALL_STREAM_ERROR_VALUES,
  type ModelCallEnd,
  type ModelCallKind,
  type ModelCallStreamError,
} from "@werft-ai/contracts";
import type {
  PricedBy,
  ProviderCallGrade,
  ProviderUsage,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  agentReleases,
  agents,
  conversations,
  conversationTopics,
  conversationTurns,
  workspaces,
} from "../schema.ts";
import { bytea, sqlList } from "../schema-shared.ts";

// A provider call the egress proxy opened before calling upstream and that no
// usage report has settled yet. A report for the exchange deletes the row in
// its own transaction. Observation only: no limit reads it yet. No foreign
// keys: an insert would take KEY SHARE on the session and attempt rows, which
// the fence and the model cut lock in different orders, so an open could join a
// deadlock. The open reads the pair instead; nothing deletes sessions or
// attempts.
export const providerExchanges = pgTable(
  "provider_exchanges",
  {
    exchangeId: text("exchange_id").primaryKey(),
    sessionId: uuid("session_id").notNull(),
    attemptId: text("attempt_id").notNull(),
    // What the request alone says the call may use: an estimate, not a
    // ceiling (cache-write premiums and tool fees are not in it).
    reserve: jsonb().$type<ProviderUsage>().notNull(),
    // The first insert's time; a renewal or a repeated open keeps it.
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    leaseExpiresAt: timestamp("lease_expires_at", {
      withTimezone: true,
    }).notNull(),
    // When the reconciler logged the lease as expired; a renewal clears it.
    noticedAt: timestamp("noticed_at", { withTimezone: true }),
    // Set when the proxy said the provider never billed the call: the row stays
    // so a late open cannot count the reserve again, and no judgment counts it.
    releasedAt: timestamp("released_at", { withTimezone: true }),
    // The budget account the call is held on beside its session, and the
    // root kind it was charged as; the budget_reservations row of the same
    // call id holds the amounts. No kind: an open that named no account, held
    // by the session limit alone. A kind with no account: a call with no
    // agent to charge. No foreign key, as above: the open already holds the
    // account row.
    budgetRootKind: text("budget_root_kind").$type<BudgetRootKind>(),
    budgetAccountId: uuid("budget_account_id").$type<BudgetAccountId>(),
    // What priced the reserve when the call opened, and with which price
    // data (PRICE_VERSION, or `admin@<when set>` for the operator's rates):
    // `unknown` is a request for a model nothing prices. Null in a row an older API opened and in a release's mark; an
    // open judges every held reserve again from `reserve`, never from these.
    pricedBy: text("priced_by").$type<PricedBy>(),
    priceVersion: text("price_version"),
    // The operator's word on the model the call asked for when it opened:
    // true when it costs nothing. The report settles the call by it, as the
    // budget reservation of the same call holds it, so a charge set while
    // the call runs reaches the next. Null in a row an older API opened:
    // the session's `unmetered` stands in.
    unmetered: boolean(),
  },
  (table) => [
    index("provider_exchanges_lease_idx").on(table.leaseExpiresAt),
    index("provider_exchanges_session_held_idx")
      .on(table.sessionId)
      .where(sql`${table.releasedAt} IS NULL`),
    check(
      "provider_exchanges_budget_root_kind_check",
      sql`${table.budgetRootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "provider_exchanges_budget_account_check",
      sql`${table.budgetAccountId} IS NULL OR ${table.budgetRootKind} IS NOT NULL`,
    ),
  ],
);

// What a provider last said it was too busy for, by connection and the model
// the call named: a busy 429, 529 or 503 (throttleSecondsOf), as the egress
// proxy reported it. Times are the database's. Never deleted: the count is a
// counter the metrics read.
export const providerThrottles = pgTable(
  "provider_throttles",
  {
    connectionId: text("connection_id").notNull(),
    model: text().notNull(),
    throttledUntil: timestamp("throttled_until", {
      withTimezone: true,
    }).notNull(),
    lastThrottledAt: timestamp("last_throttled_at", {
      withTimezone: true,
    }).notNull(),
    throttledCount: bigint("throttled_count", { mode: "number" }).notNull(),
    firstThrottledAt: timestamp("first_throttled_at", {
      withTimezone: true,
    }).notNull(),
    // When the line's head was let out to try the provider after its last
    // 429; null until one is, and again at the next 429.
    probeOutAt: timestamp("probe_out_at", { withTimezone: true }),
    // All the input tokens a minute the provider's last 429 said it gives.
    minuteInputTokens: bigint("minute_input_tokens", { mode: "number" }),
    // When the line last let a call out; the next goes a send interval after.
    lastOutAt: timestamp("last_out_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.model] })],
);

// A connection whose key its provider refused (401, `model` empty: every
// model), or one model of it the key may not use (403). While a row stands no
// call nobody asked for goes out there; a person's still does. The row goes
// when the key is replaced, an admin asks to try again, or a call works.
export const providerRefusals = pgTable(
  "provider_refusals",
  {
    connectionId: text("connection_id").notNull(),
    model: text().notNull(),
    status: integer().$type<401 | 403>().notNull(),
    firstRefusedAt: timestamp("first_refused_at", {
      withTimezone: true,
    }).notNull(),
    lastRefusedAt: timestamp("last_refused_at", {
      withTimezone: true,
    }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.model] }),
    check(
      "provider_refusals_status_check",
      sql`(${table.status} = 401 AND ${table.model} = '') OR (${table.status} = 403 AND ${table.model} <> '')`,
    ),
  ],
);

// How each model call that went to its provider ended, one row a try, as the
// egress proxy saw it; `unreported` when nothing said so in its lease. Beside
// the money, never part of it: no budget, cost or usage total reads this
// table, and a call's report settles whether or not its row is here. Calls
// from before the table, and an older proxy's, have no row. It holds nothing
// of the request, the answer or the provider's words. No foreign keys, as on
// provider_exchanges: a write must not wait on a session or a turn.
export const modelCalls = pgTable(
  "model_calls",
  {
    // The id the money's rows hold the same call by.
    exchangeId: text("exchange_id").primaryKey(),
    kind: text().$type<ModelCallKind>().notNull(),
    // Null for a session of no workspace, no agent, or no connection named.
    workspaceId: uuid("workspace_id"),
    agentId: uuid("agent_id"),
    connectionId: text("connection_id"),
    // Where it was asked for, which says who may see it: a session, for its
    // own call or its achievement judgment's, or else a conversation. Neither
    // on a conversation's call an image from before that column issued.
    sessionId: uuid("session_id"),
    conversationId: uuid("conversation_id").$type<ConversationId>(),
    // The person a conversation's call was made for, null when none was
    // named; a session's is on the session.
    requesterUserId: uuid("requester_user_id"),
    // A session's call alone: its attempt, which outlives here the released
    // provider_exchanges row, and the number of the turn it went in
    // (turns.sequence), null before a first turn and when `unreported`.
    attemptId: text("attempt_id"),
    turnSequence: integer("turn_sequence"),
    model: text().notNull(),
    endedAs: text("ended_as").$type<ModelCallEnd>().notNull(),
    // What the provider answered; null when no answer came or nothing said.
    httpStatus: integer("http_status"),
    streamError: text("stream_error").$type<ModelCallStreamError>(),
    // The provider's own number for the request, to ask it about one; null
    // when it gave none or one of another shape.
    providerRequestId: text("provider_request_id"),
    // The provider's own number for the message it answered with, the
    // `message.id` of the session's events (events.payload): it joins a call
    // to the tools it asked for. Null when no message came, or as above.
    providerMessageId: text("provider_message_id"),
    // The money's own numbers for the call, written again here for a month of
    // them to be added up without joining its three tables. No amount is
    // worked out from these. Null unless a successful answer began.
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cacheCreationInputTokens: integer("cache_creation_input_tokens"),
    cacheReadInputTokens: integer("cache_read_input_tokens"),
    // The answer's head, not its first word, in ms from the request's going.
    // Null when no head came.
    firstHeaderMs: integer("first_header_ms"),
    // From the same instant to the answer's end, or to where it was cut off;
    // an error answer's is to its head. Null when nothing said.
    durationMs: integer("duration_ms"),
    // On the database's clock; its lease's end when nothing said. A call is
    // counted by it, and the request went duration_ms before.
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    // When this was written, or a late report wrote over `unreported`: tells
    // a call that came after its day was added up. Not the transaction's
    // start, which may be long before.
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    check(
      "model_calls_kind_check",
      sql`${table.kind} IN (${sql.raw(sqlList(MODEL_CALL_KIND_VALUES))})`,
    ),
    check(
      "model_calls_ended_as_check",
      sql`${table.endedAs} IN (${sql.raw(sqlList(MODEL_CALL_END_VALUES))})`,
    ),
    check(
      "model_calls_stream_error_check",
      sql`${table.streamError} IS NULL OR (${table.endedAs} = 'broken' AND ${table.streamError} IN (${sql.raw(sqlList(MODEL_CALL_STREAM_ERROR_VALUES))}))`,
    ),
    check(
      "model_calls_times_check",
      sql`${table.firstHeaderMs} >= 0 AND ${table.durationMs} >= 0`,
    ),
    // A workspace's calls of a period, and a page of them, newest first. What
    // follows the time orders nothing: a month is counted from the index
    // alone, without its rows.
    index("model_calls_workspace_idx")
      .on(
        table.workspaceId,
        table.endedAt,
        table.sessionId,
        table.conversationId,
        table.agentId,
        table.connectionId,
        table.model,
        table.endedAs,
        table.httpStatus,
        table.firstHeaderMs,
        table.inputTokens,
        table.outputTokens,
        table.cacheCreationInputTokens,
        table.cacheReadInputTokens,
        table.kind,
        table.durationMs,
        table.requesterUserId,
      )
      .where(sql`${table.workspaceId} IS NOT NULL`),
    // One session's calls, and through it an attempt's or a turn's. As above,
    // the calls of many sessions are counted from the index alone.
    index("model_calls_session_idx")
      .on(
        table.sessionId,
        table.endedAt,
        table.workspaceId,
        table.agentId,
        table.connectionId,
        table.model,
        table.kind,
        table.endedAs,
        table.httpStatus,
        table.firstHeaderMs,
        table.durationMs,
        table.inputTokens,
        table.outputTokens,
        table.cacheCreationInputTokens,
        table.cacheReadInputTokens,
        table.recordedAt,
      )
      .where(sql`${table.sessionId} IS NOT NULL`),
    index("model_calls_conversation_idx")
      .on(
        table.conversationId,
        table.endedAt,
        table.workspaceId,
        table.agentId,
        table.connectionId,
        table.model,
        table.kind,
        table.endedAs,
        table.httpStatus,
        table.firstHeaderMs,
        table.durationMs,
        table.inputTokens,
        table.outputTokens,
        table.cacheCreationInputTokens,
        table.cacheReadInputTokens,
        table.recordedAt,
      )
      .where(sql`${table.conversationId} IS NOT NULL`),
    // The calls that are in no day's figures (CALL_LEFT_OUT in
    // model-call-days.ts), read one by one beside them.
    index("model_calls_rest_idx")
      .on(table.workspaceId, table.endedAt)
      .where(
        sql`${table.endedAs} = 'unreported' OR ${table.recordedAt} >= ((date_trunc('day', ${table.endedAt} AT TIME ZONE 'UTC') + interval '25 hours') AT TIME ZONE 'UTC')`,
      ),
    // A person's own, of conversations; a session's are found through it.
    index("model_calls_requester_idx")
      .on(table.requesterUserId, table.endedAt)
      .where(sql`${table.requesterUserId} IS NOT NULL`),
    index("model_calls_provider_request_idx")
      .on(table.providerRequestId)
      .where(sql`${table.providerRequestId} IS NOT NULL`),
  ],
);

// The days (UTC) whose calls are added up in the three tables below, each
// written in one transaction with its day's rows, and also of a day with no
// call. A day without a row here is read from model_calls itself. Whatever
// deletes a call for good must in the same transaction delete its day here
// and there: the figures are of these. A call moved to an archive is still
// told, so its day stays, and is never added up again.
export const modelCallAddedDays = pgTable("model_call_added_days", {
  day: date({ mode: "string" }).primaryKey(),
  /** How many calls were added up, of every workspace. */
  calls: integer().notNull(),
  /** Counted again in a later pass, and found the same. */
  checked: boolean().notNull().default(false),
});

/**
 * One part of a workspace's calls of a day (UTC): these rows of model_calls
 * now live only in the checkpoint bucket object at `object_key`, version
 * `version_id`, held, as one JSON line a row (model-call-archives.ts). A call
 * is in model_calls or in one part, never in both.
 */
export const modelCallArchives = pgTable(
  "model_call_archives",
  {
    workspaceId: uuid("workspace_id").notNull(),
    day: date({ mode: "string" }).notNull(),
    part: integer().notNull(),
    objectKey: text("object_key").notNull(),
    versionId: text("version_id").notNull(),
    // Of the gzip object as stored.
    sha256: text().notNull(),
    callCount: integer("call_count").notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
    firstEndedAt: timestamp("first_ended_at", {
      withTimezone: true,
    }).notNull(),
    lastEndedAt: timestamp("last_ended_at", { withTimezone: true }).notNull(),
    // The sessions, conversations and agents of its calls, each once: which
    // parts to read for one of them.
    namedIds: uuid("named_ids").array().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.day, table.part] }),
    index("model_call_archives_named_idx").using("gin", table.namedIds),
    check(
      "model_call_archives_calls_check",
      sql`${table.callCount} > 0 AND ${table.firstEndedAt} <= ${table.lastEndedAt}`,
    ),
  ],
);

// Where a day's added-up calls were asked for. `open`: most of the workspace
// could see the place when the day was added up. It splits this and the two
// tables below, so that a read adds up the open part alone, and is no
// permission: who may see each place is asked as it is read, and the places
// it is wrong of for them are put right by their calls. When it is out of
// date a read takes longer and tells the same, so nothing need write it again.
export const modelCallDayPlaces = pgTable(
  "model_call_day_places",
  {
    workspaceId: uuid("workspace_id").notNull(),
    day: date({ mode: "string" }).notNull(),
    open: boolean().notNull(),
    sessionId: uuid("session_id"),
    conversationId: uuid("conversation_id").$type<ConversationId>(),
    calls: integer().notNull(),
  },
  (table) => [
    index("model_call_day_places_idx").on(
      table.workspaceId,
      table.open,
      table.day,
    ),
  ],
);

// A day's calls by `open` of their place and by all a month is told or filtered by. http_status is an
// error's alone. waits_ms are the first responses, to a tenth of a second, and
// waits_calls how many calls had each: a row for each would be six times as
// many to read.
export const modelCallDaySums = pgTable(
  "model_call_day_sums",
  {
    workspaceId: uuid("workspace_id").notNull(),
    day: date({ mode: "string" }).notNull(),
    open: boolean().notNull(),
    agentId: uuid("agent_id"),
    connectionId: text("connection_id"),
    model: text().notNull(),
    kind: text().$type<ModelCallKind>().notNull(),
    endedAs: text("ended_as").$type<ModelCallEnd>().notNull(),
    httpStatus: integer("http_status"),
    slow: boolean().notNull(),
    waitsMs: integer("waits_ms").array().notNull(),
    waitsCalls: integer("waits_calls").array().notNull(),
    calls: integer().notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }),
    outputTokens: bigint("output_tokens", { mode: "number" }),
    cacheCreationInputTokens: bigint("cache_creation_input_tokens", {
      mode: "number",
    }),
    cacheReadInputTokens: bigint("cache_read_input_tokens", {
      mode: "number",
    }),
  },
  (table) => [
    index("model_call_day_sums_idx").on(
      table.workspaceId,
      table.open,
      table.day,
    ),
  ],
);

// A day's calls by the hour, for the hours a connection's model was busy in.
export const modelCallDayHours = pgTable(
  "model_call_day_hours",
  {
    workspaceId: uuid("workspace_id").notNull(),
    day: date({ mode: "string" }).notNull(),
    open: boolean().notNull(),
    hour: timestamp({ withTimezone: true }).notNull(),
    connectionId: text("connection_id"),
    model: text().notNull(),
    endedAs: text("ended_as").$type<ModelCallEnd>().notNull(),
    calls: integer().notNull(),
  },
  (table) => [
    index("model_call_day_hours_idx").on(
      table.workspaceId,
      table.open,
      table.day,
    ),
  ],
);

// Model calls waiting their turn on a connection and model a provider held
// back: one row a caller's turn, named by a key that says nothing here.
// waiting_since is its first ask and stays through later tries; passed_at
// and the exchange are set while a call of it is out. The database's times.
export const providerCallLine = pgTable(
  "provider_call_line",
  {
    connectionId: text("connection_id").notNull(),
    model: text().notNull(),
    lineKey: text("line_key").notNull(),
    grade: text().$type<ProviderCallGrade>().notNull(),
    // The execution slots' owner key of the turn it stands for, as its last
    // ask read it; null where none is read, and in rows of an older image.
    ownerKey: text("owner_key"),
    waitingSince: timestamp("waiting_since", { withTimezone: true }).notNull(),
    lastAskedAt: timestamp("last_asked_at", { withTimezone: true }).notNull(),
    passedAt: timestamp("passed_at", { withTimezone: true }),
    passedExchangeId: uuid("passed_exchange_id"),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.model, table.lineKey] }),
    index("provider_call_line_exchange_idx").on(table.passedExchangeId),
    check(
      "provider_call_line_grade_check",
      sql`${table.grade} IN ('first', 'second')`,
    ),
  ],
);

// One row each time a standing line let a second-grade call out, by the
// owner key its row held. Rows older than a minute go when the line next
// clears out rows, so a line keeps a minute of its sends and no more.
export const providerLineOuts = pgTable(
  "provider_line_outs",
  {
    connectionId: text("connection_id").notNull(),
    model: text().notNull(),
    ownerKey: text("owner_key"),
    outAt: timestamp("out_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("provider_line_outs_line_idx").on(
      table.connectionId,
      table.model,
      table.ownerKey,
      table.outAt,
    ),
  ],
);

// A NaN cost passes `>= 0` (PostgreSQL sorts it above every number) and
// would turn a limit off; tokens past 2^53 lose precision where the limits
// are judged. Null passes both, as in any CHECK.
const budgetCostOk = (column: AnyPgColumn) =>
  sql`(${column} >= 0 AND ${column} <> 'NaN')`;
const budgetTokensOk = (column: AnyPgColumn) =>
  sql`${column} BETWEEN 0 AND ${sql.raw(String(Number.MAX_SAFE_INTEGER))}`;

// The monthly budget an admin sets on an agent; an agent with no row has 0.
// The other subjects' rows are left from before agents had budgets, and
// nothing reads or writes them.
export const budgetLimits = pgTable(
  "budget_limits",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    subject: text().$type<BudgetLimitSubject>().notNull(),
    // The user, the member team or the agent; null for `person_default`. No
    // foreign key: the kinds are different tables.
    subjectId: uuid("subject_id"),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" }),
    // contract: no code reads or writes `tokens` since the release after
    // v0.6.19, its last user. A later release drops it.
    tokens: bigint({ mode: "number" }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("budget_limits_subject_key")
      .on(table.workspaceId, table.subject, table.subjectId)
      .nullsNotDistinct(),
    check(
      "budget_limits_subject_check",
      sql`${table.subject} IN (${sql.raw(sqlList(BUDGET_LIMIT_SUBJECT_VALUES))})`,
    ),
    check(
      "budget_limits_subject_id_check",
      sql`(${table.subject} = 'person_default') = (${table.subjectId} IS NULL)`,
    ),
    check(
      "budget_limits_nonneg_check",
      sql`${budgetCostOk(table.costUsd)} AND ${budgetTokensOk(table.tokens)}`,
    ),
    // Not the whole column: v0.6.19 still writes a team's row without one.
    check(
      "budget_limits_agent_cost_check",
      sql`${table.subject} <> 'agent' OR ${table.costUsd} IS NOT NULL`,
    ),
  ],
);

// One account's month: a person's in a workspace, an agent team's, or an
// agent's. Rows are made by the first reservation of the month (UTC), so a
// new month starts at zero. Spent and reserved are counted here alone, apart
// from provider_usage and its rollups.
export const budgetAccounts = pgTable(
  "budget_accounts",
  {
    id: uuid().$type<BudgetAccountId>().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    ownerKind: text("owner_kind").$type<BudgetAccountKind>().notNull(),
    // The user, the member team or the agent. No foreign key, as above.
    ownerId: uuid("owner_id").notNull(),
    // The first day of the month, UTC.
    periodStart: date("period_start", { mode: "string" }).notNull(),
    spentCostUsd: numeric("spent_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    })
      .notNull()
      .default(0),
    spentTokens: bigint("spent_tokens", { mode: "number" })
      .notNull()
      .default(0),
    // The part of spent_cost_usd no provider bills: calls on a connection
    // that bills nothing, counted at the model's list price.
    spentConvertedUsd: numeric("spent_converted_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    })
      .notNull()
      .default(0),
    reservedCostUsd: numeric("reserved_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    })
      .notNull()
      .default(0),
    reservedTokens: bigint("reserved_tokens", { mode: "number" })
      .notNull()
      .default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("budget_accounts_owner_period_key").on(
      table.workspaceId,
      table.ownerKind,
      table.ownerId,
      table.periodStart,
    ),
    check(
      "budget_accounts_owner_kind_check",
      sql`${table.ownerKind} IN (${sql.raw(sqlList(BUDGET_ACCOUNT_KIND_VALUES))})`,
    ),
    check(
      "budget_accounts_period_check",
      sql`extract(day from ${table.periodStart}) = 1`,
    ),
    check(
      "budget_accounts_nonneg_check",
      sql`${budgetCostOk(table.spentCostUsd)} AND ${budgetTokensOk(table.spentTokens)} AND ${budgetCostOk(table.reservedCostUsd)} AND ${budgetTokensOk(table.reservedTokens)}`,
    ),
  ],
);

// One call's reservation, by the call's id. A call with no account to
// charge (one with no agent) is kept all the same, with its root kind. A settled or released row stays, so the same id does not
// count twice. unknown_at marks a reserved row whose call was used and not
// reported within its lease: still held. Older images ignore the column and
// settle or release the row as reserved. The reconciler closes such a row once
// its call can no longer run: a session's as settled, with an estimated usage
// row; any other as resolved, `estimated`. The other resolutions are an
// operator's, by a command earlier releases had. settled_* is what it charged.
export const budgetReservations = pgTable(
  "budget_reservations",
  {
    callId: text("call_id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    accountId: uuid("account_id")
      .$type<BudgetAccountId>()
      .references(() => budgetAccounts.id),
    rootKind: text("root_kind").$type<BudgetRootKind>().notNull(),
    // The connection bills nothing: the costs are the model's list price.
    unmetered: boolean().notNull(),
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    tokens: bigint({ mode: "number" }).notNull(),
    state: text().$type<BudgetReservationState>().notNull().default("reserved"),
    settledCostUsd: numeric("settled_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }),
    settledTokens: bigint("settled_tokens", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    unknownAt: timestamp("unknown_at", { withTimezone: true }),
    resolution: text().$type<BudgetUnknownResolution>(),
  },
  (table) => [
    index("budget_reservations_account_idx").on(table.accountId),
    index("budget_reservations_unknown_idx")
      .on(table.accountId)
      .where(
        sql`${table.state} = 'reserved' AND ${table.unknownAt} IS NOT NULL`,
      ),
    check(
      "budget_reservations_root_kind_check",
      sql`${table.rootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "budget_reservations_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(BUDGET_RESERVATION_STATE_VALUES))})`,
    ),
    check(
      "budget_reservations_ended_check",
      sql`(${table.state} = 'reserved') = (${table.endedAt} IS NULL)`,
    ),
    check(
      "budget_reservations_settled_check",
      sql`CASE WHEN ${table.state} IN ('settled', 'resolved') THEN ${table.settledCostUsd} IS NOT NULL AND ${table.settledTokens} IS NOT NULL ELSE ${table.settledCostUsd} IS NULL AND ${table.settledTokens} IS NULL END`,
    ),
    check(
      "budget_reservations_resolution_check",
      sql`(${table.state} = 'resolved') = (${table.resolution} IS NOT NULL) AND ${table.resolution} IN (${sql.raw(sqlList(BUDGET_UNKNOWN_RESOLUTION_VALUES))})`,
    ),
    check(
      "budget_reservations_nonneg_check",
      sql`${budgetCostOk(table.costUsd)} AND ${budgetTokensOk(table.tokens)} AND ${budgetCostOk(table.settledCostUsd)} AND ${budgetTokensOk(table.settledTokens)}`,
    ),
  ],
);

// The one adjustment of a reservation charged without its report, written when
// the late report came: the report's amount and its difference from what was
// charged, added to the spent of the reservation's own account and month,
// however long ago that was. Keyed by the call, so a report repeated adds
// nothing more.
export const budgetAdjustments = pgTable(
  "budget_adjustments",
  {
    callId: text("call_id")
      .primaryKey()
      .references(() => budgetReservations.callId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    accountId: uuid("account_id")
      .$type<BudgetAccountId>()
      .references(() => budgetAccounts.id),
    reportedCostUsd: numeric("reported_cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    reportedTokens: bigint("reported_tokens", { mode: "number" }).notNull(),
    // Signed: negative gives back part of what was charged.
    costUsd: numeric("cost_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    tokens: bigint({ mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("budget_adjustments_account_idx").on(table.accountId),
    check(
      "budget_adjustments_amount_check",
      sql`${budgetCostOk(table.reportedCostUsd)} AND ${budgetTokensOk(table.reportedTokens)} AND ${table.costUsd} <> 'NaN' AND ${table.tokens} BETWEEN -9007199254740991 AND 9007199254740991`,
    ),
  ],
);

// An agent's account's month reaching a line of its budget, in percent:
// written once by the reserve that reached it, under the account row's
// lock, and kept. `short`: a call was refused before the line, for costing
// more than is left; the reserve that reaches the line then ends that. The
// agent's admins read it; the Slack role tells the agent's home channel of it.
export const agentBudgetAlerts = pgTable(
  "agent_budget_alerts",
  {
    accountId: uuid("account_id")
      .$type<BudgetAccountId>()
      .notNull()
      .references(() => budgetAccounts.id),
    line: integer().$type<AgentBudgetAlertLine>().notNull(),
    short: boolean().notNull().default(false),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    // The budget the line was reached at: a raise past it may leave the line
    // behind.
    limitUsd: numeric("limit_usd", {
      precision: 14,
      scale: 6,
      mode: "number",
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.line] }),
    check(
      "agent_budget_alerts_value_check",
      sql`${table.line} IN (${sql.raw(AGENT_BUDGET_ALERT_LINE_VALUES.join(", "))}) AND ${table.limitUsd} > 0`,
    ),
  ],
);

// A provider call that serves no session (a conversation's), from the
// token's issue to its usage report. Only what the reservation needs: the
// account side is the budget_reservations row whose call_id is this id.
// The token is kept as its hash alone.
export const conversationCalls = pgTable(
  "conversation_calls",
  {
    id: uuid().$type<ConversationCallId>().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    tokenHash: bytea("token_hash").notNull(),
    // Whose request it serves, as the reservation was charged; the person
    // when there is one (a personal key's maker for a key).
    rootKind: text("root_kind").$type<BudgetRootKind>().notNull(),
    requesterUserId: uuid("requester_user_id"),
    // The one request the token covers.
    connectionId: text("connection_id").notNull(),
    path: text().notNull(),
    model: text().notNull(),
    maxTokens: integer("max_tokens").notNull(),
    maxRequestBytes: integer("max_request_bytes").notNull(),
    state: text().$type<ConversationCallState>().notNull().default("reserved"),
    // The exchange the first grant bound the token to.
    exchangeId: text("exchange_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // What the report said and what it was settled at.
    usage: jsonb().$type<ProviderUsage>(),
    costUsd: numeric("cost_usd", { precision: 14, scale: 6, mode: "number" }),
    tokens: bigint({ mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    // What priced the model the call was issued for, written when it is held,
    // and what settled it, written by the report: an older image writes
    // neither, and one that settles leaves priced_by null. A call marked
    // unknown refuses every further metered call of its account (or, with
    // none, its agent) for the month.
    reservePricedBy:
      text("reserve_priced_by").$type<Exclude<PricedBy, "fallback">>(),
    pricedBy: text("priced_by").$type<Exclude<PricedBy, "fallback">>(),
    // Settled at nothing because the operator set its model to cost nothing
    // (a connection that declared `billing: none`), not for want of a list
    // price. False until the report, and in every row from before.
    adminZeroed: boolean("admin_zeroed").notNull().default(false),
    // In flight past the lease with no report: its end is unknown, still
    // held. Older images ignore it and treat the row as in flight.
    unknownAt: timestamp("unknown_at", { withTimezone: true }),
    // What the call is for. All empty on the agent's own that no conversation
    // has a part in (NO_CONVERSATION), and on a row an image from before these
    // columns issued; a call with a key has the rest but its topic and release.
    conversationId: uuid("conversation_id").$type<ConversationId>(),
    // Emptied when the buffer drops the topic; the call stays.
    topicId: uuid("topic_id").$type<ConversationTopicId>(),
    callClass: text("call_class").$type<ConversationCallClass>(),
    // The agent's active release when the call was issued.
    releaseId: text("release_id"),
    callKey: text("call_key").$type<ConversationCallKey>(),
    // A retry keeps the key and takes the next attempt.
    attempt: integer(),
    // Its 429 kept from the engine and asked again: not in its turn's count.
    askedAgain: boolean("asked_again"),
    // An m2 call's turn, of which a turn has many. Emptied when an admin
    // deletes the turn; the call stays.
    conversationTurnId: uuid(
      "conversation_turn_id",
    ).$type<ConversationTurnId>(),
  },
  (table) => [
    uniqueIndex("conversation_calls_token_uniq").on(table.tokenHash),
    uniqueIndex("conversation_calls_exchange_uniq").on(table.exchangeId),
    index("conversation_calls_reserved_expiry_idx")
      .on(table.expiresAt)
      .where(sql`${table.state} = 'reserved'`),
    index("conversation_calls_in_flight_started_idx")
      .on(table.startedAt)
      .where(sql`${table.state} = 'in_flight' AND ${table.unknownAt} IS NULL`),
    // Nulls are distinct, so the rows with no key never collide.
    uniqueIndex("conversation_calls_call_key_uniq").on(
      table.agentId,
      table.callKey,
      table.attempt,
    ),
    // The calls in progress an issue counts (holdConversationCallLimitsIn),
    // all of the call's own agent.
    index("conversation_calls_agent_open_idx")
      .on(table.agentId)
      .where(sql`${table.state} IN ('reserved', 'in_flight')`),
    // The usage reads' period range; an installation's has no workspace to
    // lead with.
    index("conversation_calls_period_idx")
      .on(table.createdAt)
      .where(sql`${table.state} <> 'released'`),
    // For the topic FK's ON DELETE, so dropping a topic reads no other row.
    index("conversation_calls_topic_idx")
      .on(table.topicId)
      .where(sql`${table.topicId} IS NOT NULL`),
    foreignKey({
      name: "conversation_calls_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [conversations.id],
    }),
    foreignKey({
      name: "conversation_calls_topic_fk",
      columns: [table.topicId],
      foreignColumns: [conversationTopics.id],
    }).onDelete("set null"),
    foreignKey({
      name: "conversation_calls_release_fk",
      columns: [table.agentId, table.releaseId],
      foreignColumns: [agentReleases.agentId, agentReleases.id],
    }),
    foreignKey({
      name: "conversation_calls_conversation_turn_fk",
      columns: [table.conversationTurnId],
      foreignColumns: [conversationTurns.id],
    }).onDelete("set null"),
    index("conversation_calls_conversation_turn_idx")
      .on(table.conversationTurnId)
      .where(sql`${table.conversationTurnId} IS NOT NULL`),
    check(
      "conversation_calls_priced_by_check",
      sql`${table.reservePricedBy} IN ('table', 'admin', 'litellm', 'unknown', 'unmetered') AND ${table.pricedBy} IN ('table', 'admin', 'litellm', 'unknown', 'unmetered')`,
    ),
    check(
      "conversation_calls_conversation_turn_check",
      sql`${table.conversationTurnId} IS NULL OR COALESCE(${table.callClass} = 'm2', false)`,
    ),
    check(
      "conversation_calls_call_class_check",
      sql`${table.callClass} IN (${sql.raw(sqlList(CONVERSATION_CALL_CLASS_VALUES))})`,
    ),
    // A key names its class, as conversationCallKeySchema reads it.
    check(
      "conversation_calls_call_key_check",
      sql`CASE WHEN ${table.callKey} IS NULL
        THEN ${table.conversationId} IS NULL AND ${table.topicId} IS NULL AND ${table.callClass} IS NULL AND ${table.releaseId} IS NULL AND ${table.attempt} IS NULL
        ELSE ${table.conversationId} IS NOT NULL AND ${table.callClass} IS NOT NULL AND ${table.attempt} IS NOT NULL AND ${table.attempt} >= 1 AND ${table.callKey} ~ ('^[A-Za-z0-9_-]{1,128}:' || ${table.callClass} || '$')
      END`,
    ),
    check(
      "conversation_calls_root_kind_check",
      sql`${table.rootKind} IN (${sql.raw(sqlList(BUDGET_ROOT_KIND_VALUES))})`,
    ),
    check(
      "conversation_calls_state_check",
      sql`${table.state} IN (${sql.raw(sqlList(CONVERSATION_CALL_STATE_VALUES))})`,
    ),
    check(
      "conversation_calls_limits_check",
      sql`${table.maxTokens} > 0 AND ${table.maxRequestBytes} > 0`,
    ),
    // Each state with exactly the columns it has reached: bound once used,
    // ended once settled or released, priced once settled.
    check(
      "conversation_calls_state_columns_check",
      sql`CASE ${table.state}
        WHEN 'reserved' THEN ${table.exchangeId} IS NULL AND ${table.startedAt} IS NULL AND ${table.endedAt} IS NULL AND ${table.usage} IS NULL
        WHEN 'in_flight' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NULL AND ${table.usage} IS NULL
        WHEN 'settled' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NOT NULL
        WHEN 'resolved' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NULL
        WHEN 'timed_out' THEN ${table.exchangeId} IS NOT NULL AND ${table.startedAt} IS NOT NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NULL
        ELSE ${table.exchangeId} IS NULL AND ${table.startedAt} IS NULL AND ${table.endedAt} IS NOT NULL AND ${table.usage} IS NULL
      END`,
    ),
    check(
      "conversation_calls_settled_check",
      sql`(${table.state} = 'settled') = (${table.costUsd} IS NOT NULL AND ${table.tokens} IS NOT NULL)`,
    ),
    check(
      "conversation_calls_nonneg_check",
      sql`${budgetCostOk(table.costUsd)} AND ${budgetTokensOk(table.tokens)}`,
    ),
  ],
);
