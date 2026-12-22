import { ENV_VARIABLE_NAME_PATTERN } from "@werft-ai/contracts";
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
  uuid,
} from "drizzle-orm/pg-core";
import {
  agents,
  attempts,
  EGRESS_ENTRY_METHODS,
  sessions,
  turns,
  workspaces,
} from "../../schema.ts";
import { sqlLiterals } from "../../sql-literals.ts";

export const API_CONNECTION_SUBJECT_KINDS = ["workspace", "agent"] as const;
export type ApiConnectionSubjectKind =
  (typeof API_CONNECTION_SUBJECT_KINDS)[number];

/**
 * Where the egress proxy puts a key: a header the admin names, after
 * `Bearer `, as the password of Basic credentials, or a named query
 * parameter. Never the body, where an agent's own text could carry it.
 */
export const API_CONNECTION_PLACEMENTS = [
  "header",
  "bearer",
  "basic_password",
  "query",
] as const;
export type ApiConnectionPlacement = (typeof API_CONNECTION_PLACEMENTS)[number];

// An HTTP API a workspace admin registered: the addresses its keys go to and
// what requests may carry them. Deleting it deletes its hosts, fields, keys,
// agents' switches and every key value.
export const apiConnections = pgTable(
  "api_connections",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** The levels whose keys it takes; none: both. */
    subjectKinds: text("subject_kinds")
      .array()
      .$type<ApiConnectionSubjectKind[]>()
      .notNull()
      .default([]),
    /** Null: every method. */
    methods: text().array().$type<(typeof EGRESS_ENTRY_METHODS)[number][]>(),
    /** Regular expressions; none: every path. */
    pathPatterns: text("path_patterns").array().notNull().default([]),
    /** No foreign key: the row outlives the account. */
    createdByUserId: uuid("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("api_connections_workspace_id_key").on(table.workspaceId, table.id),
    unique("api_connections_name_key").on(table.workspaceId, table.name),
    check(
      "api_connections_value_check",
      sql`${table.name} = btrim(${table.name}) AND char_length(${table.name}) BETWEEN 1 AND 64 AND ${table.subjectKinds} <@ ARRAY[${sqlLiterals(API_CONNECTION_SUBJECT_KINDS)}]::text[] AND (${table.methods} IS NULL OR (cardinality(${table.methods}) > 0 AND ${table.methods} <@ ARRAY[${sqlLiterals(EGRESS_ENTRY_METHODS)}]::text[])) AND (cardinality(${table.pathPatterns}) = 0 OR '' <> ALL(${table.pathPatterns}))`,
    ),
  ],
);

// An exact host:port a connection's keys are sent to, over HTTPS only.
export const apiConnectionHosts = pgTable(
  "api_connection_hosts",
  {
    connectionId: uuid("connection_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    host: text().notNull(),
    port: integer().notNull(),
  },
  (table) => [
    primaryKey({
      name: "api_connection_hosts_pk",
      columns: [table.connectionId, table.host, table.port],
    }),
    foreignKey({
      name: "api_connection_hosts_connection_fk",
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [apiConnections.workspaceId, apiConnections.id],
    }).onDelete("cascade"),
    index("api_connection_hosts_address_idx").on(
      table.workspaceId,
      table.host,
      table.port,
    ),
    check(
      "api_connection_hosts_value_check",
      sql`${table.port} BETWEEN 1 AND 65535 AND ${table.host} <> '' AND ${table.host} = lower(${table.host}) AND ${table.host} !~ '[*/ ]'`,
    ),
  ],
);

// One key a connection's requests carry: the variable a session finds its
// stand-in under and where the proxy puts the real value. A variable name is
// the workspace's one connection's, or two would meet in a session.
export const apiConnectionFields = pgTable(
  "api_connection_fields",
  {
    connectionId: uuid("connection_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    fieldNo: integer("field_no").notNull(),
    envName: text("env_name").notNull(),
    placement: text().$type<ApiConnectionPlacement>().notNull(),
    /** The header's (lower-case) or query parameter's name; null otherwise. */
    paramName: text("param_name"),
    /** What a stand-in starts with, so an SDK checking the shape passes. */
    fakePrefix: text("fake_prefix").notNull().default(""),
    /** A stand-in's whole length; null: the platform's own. */
    fakeLength: integer("fake_length"),
  },
  (table) => [
    primaryKey({
      name: "api_connection_fields_pk",
      columns: [table.connectionId, table.fieldNo],
    }),
    foreignKey({
      name: "api_connection_fields_connection_fk",
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [apiConnections.workspaceId, apiConnections.id],
    }).onDelete("cascade"),
    unique("api_connection_fields_env_name_key").on(
      table.workspaceId,
      table.envName,
    ),
    check(
      "api_connection_fields_value_check",
      sql`${table.fieldNo} >= 1 AND ${table.envName} ~ ${sql.raw(`'${ENV_VARIABLE_NAME_PATTERN}'`)} AND ${table.placement} IN (${sqlLiterals(API_CONNECTION_PLACEMENTS)}) AND CASE ${table.placement} WHEN 'header' THEN ${table.paramName} IS NOT NULL AND ${table.paramName} ~ '^[a-z0-9][a-z0-9_-]*$' WHEN 'query' THEN ${table.paramName} IS NOT NULL AND ${table.paramName} <> '' AND ${table.paramName} !~ '[&=# ]' ELSE ${table.paramName} IS NULL END AND ${table.fakePrefix} ~ '^[!-~]*$' AND (${table.fakeLength} IS NULL OR ${table.fakeLength} BETWEEN char_length(${table.fakePrefix}) + 1 AND 4096)`,
    ),
  ],
);

// The key of one level: the workspace's or `agent:<agent id>` (lower-case id,
// no foreign key: the agent's delete drops its keys in the same
// transaction). Each field's value is a secret of owner
// `api_connection:<connection id>:<subject>:<field no>`.
export const apiConnectionKeys = pgTable(
  "api_connection_keys",
  {
    connectionId: uuid("connection_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    subject: text().notNull(),
    version: integer().notNull().default(1),
    /** No foreign key: the row outlives the account. */
    setByUserId: uuid("set_by_user_id"),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "api_connection_keys_pk",
      columns: [table.connectionId, table.subject],
    }),
    foreignKey({
      name: "api_connection_keys_connection_fk",
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [apiConnections.workspaceId, apiConnections.id],
    }).onDelete("cascade"),
    index("api_connection_keys_set_by_idx").on(table.setByUserId),
    check(
      "api_connection_keys_value_check",
      sql`${table.version} > 0 AND (${table.subject} = 'workspace' OR ${table.subject} ~ '^agent:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')`,
    ),
  ],
);

// A connection an agent admin turned on for an agent: a row is on, and none
// is off. Both keys carry the workspace, so a row cannot pair an agent with
// another workspace's connection.
export const agentApiConnections = pgTable(
  "agent_api_connections",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    /** No foreign key: the row outlives the account. */
    enabledByUserId: uuid("enabled_by_user_id"),
    enabledAt: timestamp("enabled_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.connectionId] }),
    foreignKey({
      name: "agent_api_connections_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_api_connections_connection_fk",
      columns: [table.workspaceId, table.connectionId],
      foreignColumns: [apiConnections.workspaceId, apiConnections.id],
    }).onDelete("cascade"),
    index("agent_api_connections_connection_idx").on(table.connectionId),
  ],
);

// One row for each request a connection's address was asked to carry, written
// before any key leaves the server. Never a key, a stand-in, a query value, a
// header or a body. The app role cannot delete a row or rewrite what was
// allowed; only the end columns are filled in later.
export const egressRequests = pgTable(
  "egress_requests",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id),
    turnId: bigint("turn_id", { mode: "number" }).references(() => turns.id),
    requesterKind: text("requester_kind"),
    requesterId: text("requester_id"),
    /** No foreign key: the row outlives the connection. */
    connectionId: uuid("connection_id").notNull(),
    /** Whose key went out, `workspace` or `agent:<id>`; null when none did. */
    keySubject: text("key_subject"),
    keyVersion: integer("key_version"),
    method: text().notNull(),
    host: text().notNull(),
    port: integer().notNull(),
    /** As sent, with every query value masked. */
    path: text().notNull(),
    pathTruncated: boolean("path_truncated").notNull().default(false),
    allowedAt: timestamp("allowed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    status: integer(),
    bytesSent: bigint("bytes_sent", { mode: "number" }),
    bytesReceived: bigint("bytes_received", { mode: "number" }),
    endReason: text("end_reason"),
  },
  (table) => [
    check(
      "egress_requests_value_check",
      sql`(${table.keySubject} IS NULL) = (${table.keyVersion} IS NULL) AND ${table.port} BETWEEN 1 AND 65535 AND char_length(${table.host}) <= 253 AND octet_length(${table.path}) <= 2048`,
    ),
    index("egress_requests_agent_idx").on(
      table.workspaceId,
      table.agentId,
      table.allowedAt,
    ),
    index("egress_requests_session_idx").on(table.sessionId, table.allowedAt),
  ],
);
