import {
  EGRESS_ACCESS_ROUTES,
  EGRESS_CONNECTION_DENIAL_REASONS,
  EGRESS_DENIAL_HINTS,
  EGRESS_DENIAL_REASONS,
  type EgressAccessRoute,
  type EgressConnectionDenialReason,
  type EgressDenialHint,
  type EgressDenialReason,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, workspaces } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { sessions, turns } from "./schema.ts";
import { attempts } from "./schema-executions.ts";

// A destination the forward proxy refused an attempt's engine, reported with
// its egress trace ID:host and port only (no path seen in a tunnel),
// one row per turn (null outside one), host:port, method and reason, counting
// how often that refusal came again; as many rows as the attempt meets
// refusals, kept past the attempt and past audit retention: nothing deletes a
// row, and the apps' role may not.
export const egressDenials = pgTable(
  "egress_denials",
  {
    id: uuid().primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    host: text().notNull(),
    port: integer().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Why, for a request to an address the workspace allows that was refused
    // all the same (EGRESS_DENIAL_REASONS); null for one off the lists, and
    // on rows from before it.
    reason:
      text().$type<
        Exclude<EgressDenialReason, "not_listed" | EgressConnectionDenialReason>
      >(),
    // Why, for an API connection's request, in the words an api from before
    // them would refuse its own answer over; `reason` is then null.
    connectionReason:
      text("connection_reason").$type<EgressConnectionDenialReason>(),
    // The method refused, of a request the proxy read; never its path.
    method: text(),
    // What the refused request's path said that an owner can act on.
    hint: text().$type<EgressDenialHint>(),
    // How often the proxy reported this same refusal, and when first and
    // last. A row from before these reads 1, and its two times, null, read
    // as created_at.
    count: integer().notNull().default(1),
    firstAt: timestamp("first_at", { withTimezone: true }),
    lastAt: timestamp("last_at", { withTimezone: true }),
    // As on egress_accesses: the host was longer than a DNS name may be and
    // is kept cut to 253. Not a reason, so a reader that knows only the
    // reasons reads the row as before.
    hostTruncated: boolean("host_truncated").notNull().default(false),
    // A credential is carried to the address, so no owner opens it.
    credentialRoute: boolean("credential_route").notNull().default(false),
  },
  (table) => [
    check(
      "egress_denials_reason_check",
      sql`(${table.reason} IS NULL OR ${table.reason} IN (${sqlLiterals(
        EGRESS_DENIAL_REASONS.filter(
          (reason) =>
            reason !== "not_listed" &&
            !(EGRESS_CONNECTION_DENIAL_REASONS as readonly string[]).includes(
              reason,
            ),
        ),
      )})) AND (${table.method} IS NULL OR ${table.method} ~ '^[A-Za-z]{1,32}$') AND (${table.hint} IS NULL OR ${table.hint} IN (${sqlLiterals(EGRESS_DENIAL_HINTS)}))`,
    ),
    check(
      "egress_denials_connection_reason_check",
      sql`${table.connectionReason} IS NULL OR (${table.reason} IS NULL AND ${table.connectionReason} IN (${sqlLiterals(EGRESS_CONNECTION_DENIAL_REASONS)}))`,
    ),
    // What makes a refusal the same one come again. Nulls match nulls: a
    // refusal outside a turn, of no known method, off the lists.
    unique("egress_denials_repeat_key")
      .on(
        table.attemptId,
        table.turnId,
        table.host,
        table.port,
        table.method,
        table.reason,
      )
      .nullsNotDistinct(),
    check("egress_denials_port_check", sql`${table.port} BETWEEN 1 AND 65535`),
    check("egress_denials_host_check", sql`char_length(${table.host}) <= 253`),
    index("egress_denials_created_at_idx").on(table.createdAt),
    index("egress_denials_session_idx").on(table.sessionId, table.createdAt),
  ],
);

// What an attempt reached outside, allowed: one row per turn (null outside
// one), route and host:port, written before the way out opens, with the
// proxy's connection and byte totals added after. Never a path, a query, a
// header or a body. The workspace and agent are copied off the session so a
// read by them needs no join. Kept past a session's purge.
export const egressAccesses = pgTable(
  "egress_accesses",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id"),
    agentId: uuid("agent_id"),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    route: text().$type<EgressAccessRoute>().notNull(),
    // The repository's catalog id or the registry's name; null for forward.
    routeRef: text("route_ref"),
    host: text().notNull(),
    // The host was longer than a DNS name may be and is kept cut to 253.
    hostTruncated: boolean("host_truncated").notNull().default(false),
    port: integer().notNull(),
    network: text().$type<"public" | "private">().notNull(),
    // What opened a forward address other than a row for its exact host:
    // the wildcard row's host. Null otherwise.
    allowedBy: text("allowed_by"),
    firstAllowedAt: timestamp("first_allowed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
    connections: bigint({ mode: "number" }).notNull().default(0),
    bytesSent: bigint("bytes_sent", { mode: "number" }).notNull().default(0),
    bytesReceived: bigint("bytes_received", { mode: "number" })
      .notNull()
      .default(0),
  },
  (table) => [
    unique("egress_accesses_turn_route_key")
      .on(
        table.attemptId,
        table.turnId,
        table.route,
        table.routeRef,
        table.host,
        table.port,
      )
      .nullsNotDistinct(),
    check(
      "egress_accesses_route_check",
      sql`${table.route} IN (${sqlLiterals(EGRESS_ACCESS_ROUTES)}) AND (${table.route} = 'forward') = (${table.routeRef} IS NULL)`,
    ),
    check(
      "egress_accesses_network_check",
      sql`${table.network} IN ('public', 'private')`,
    ),
    check("egress_accesses_port_check", sql`${table.port} BETWEEN 1 AND 65535`),
    check("egress_accesses_host_check", sql`char_length(${table.host}) <= 253`),
    check(
      "egress_accesses_totals_check",
      sql`${table.connections} >= 0 AND ${table.bytesSent} >= 0 AND ${table.bytesReceived} >= 0`,
    ),
    index("egress_accesses_agent_idx").on(
      table.workspaceId,
      table.agentId,
      table.lastAt,
    ),
    index("egress_accesses_session_idx").on(
      table.sessionId,
      table.firstAllowedAt,
    ),
  ],
);

// The last batch each egress proxy process added to egress_accesses: a batch
// numbered no higher is one already added, sent again, and adds nothing.
export const egressAccessReporters = pgTable("egress_access_reporters", {
  instanceId: uuid("instance_id").primaryKey(),
  lastSequence: bigint("last_sequence", { mode: "number" }).notNull(),
  reportedAt: timestamp("reported_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// A request to allow a host:port the workspace's agents were refused: one
// open request per address, whichever agents ask. Closed ones stay as the
// record of what was allowed or returned, and why; one is cancelled when the
// agent that asked goes to another managing team.
export const egressAllowRequests = pgTable(
  "egress_allow_requests",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    host: text().notNull(),
    port: integer().notNull(),
    state: text()
      .$type<"open" | "allowed" | "returned" | "cancelled">()
      .notNull(),
    decidedByUserId: uuid("decided_by_user_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Where an allowed request's addresses went. */
    scope: text().$type<"workspace" | "agent">(),
    /** Why it was returned. */
    reason: text(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("egress_allow_requests_open_key")
      .on(table.workspaceId, table.host, table.port)
      .where(sql`${table.state} = 'open'`),
    index("egress_allow_requests_address_idx").on(
      table.workspaceId,
      table.host,
      table.port,
    ),
    index("egress_allow_requests_workspace_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    check(
      "egress_allow_requests_value_check",
      sql`${table.port} BETWEEN 1 AND 65535 AND ${table.host} <> '' AND ${table.state} IN ('open', 'allowed', 'returned', 'cancelled') AND (${table.state} = 'open') = (${table.decidedAt} IS NULL) AND (${table.state} = 'allowed') = (${table.scope} IS NOT NULL) AND (${table.scope} IS NULL OR ${table.scope} IN ('workspace', 'agent')) AND (${table.reason} IS NULL OR ${table.state} = 'returned')`,
    ),
  ],
);

// One agent's ask on a request, with its refusals as recorded when it asked
// (copied: the refusals go with audit retention, the request stays).
export const egressAllowRequestAgents = pgTable(
  "egress_allow_request_agents",
  {
    requestId: uuid("request_id")
      .notNull()
      .references(() => egressAllowRequests.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    requestedByUserId: uuid("requested_by_user_id"),
    note: text(),
    firstDeniedAt: timestamp("first_denied_at", {
      withTimezone: true,
    }).notNull(),
    lastDeniedAt: timestamp("last_denied_at", { withTimezone: true }).notNull(),
    recordedDeniedTurns: integer("recorded_denied_turns").notNull(),
    // Null on an ask from before it was kept, and when no method was read.
    deniedMethods: text("denied_methods").array(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.requestId, table.agentId] }),
    index("egress_allow_request_agents_agent_idx").on(
      table.workspaceId,
      table.agentId,
    ),
    foreignKey({
      name: "egress_allow_request_agents_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    check(
      "egress_allow_request_agents_value_check",
      sql`${table.recordedDeniedTurns} >= 1 AND ${table.firstDeniedAt} <= ${table.lastDeniedAt}`,
    ),
  ],
);
