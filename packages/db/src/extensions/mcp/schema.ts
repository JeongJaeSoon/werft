import {
  MCP_RESERVED_SERVER_NAMES,
  type McpAskChoice,
  PHOTO_CONTENT_TYPE_VALUES,
  type PhotoContentType,
} from "@werft-ai/contracts";
import type {
  McpSeenTools,
  McpToolsOff,
  WorkspaceMcpFolder,
  WorkspaceMcpHeldAccount,
  WorkspaceMcpHeldToolList,
  WorkspaceMcpOAuthPin,
  WorkspaceMcpTool,
  WorkspaceMcpToolsIncomplete,
  WorkspaceMcpUnlistableTool,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, sessions, workspaces } from "../../schema.ts";
import { bytea } from "../../schema-shared.ts";
import { sqlLiterals } from "../../sql-literals.ts";

// A remote MCP server a workspace registered. `url` never changes: delete and register again. The
// credential is the connection's, below, and its values are secrets.
export const workspaceMcpServers = pgTable(
  "workspace_mcp_servers",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    url: text().notNull(),
    /**
     * How the workspace's own connection signs in, which is all a release
     * from before `accepted_auth_kinds` reads. It moves when the workspace
     * connects with the other kind the server takes.
     */
    authKind: text("auth_kind").$type<"oauth" | "bearer" | "none">().notNull(),
    /**
     * The kinds any subject's connection may sign in with, `auth_kind` among
     * them. Null on a row from before the column, or that a release from
     * before it wrote: `auth_kind` alone.
     */
    acceptedAuthKinds: text("accepted_auth_kinds")
      .array()
      .$type<("oauth" | "bearer")[]>(),
    /** Whose connections it takes. Null: all three. */
    connectionLayers: text("connection_layers")
      .array()
      .$type<("workspace" | "agent" | "user")[]>(),
    /**
     * What the URL's name resolved to at registration: `public`, or
     * `private` once a manager acknowledged it, or carried over from the
     * operator's private allowlist. Null on a row from before, which is
     * judged as a public one. `unchecked` on an imported row until a manager
     * connects it here; nothing uses the server while it is. Set once, like
     * the URL.
     */
    network: text().$type<"public" | "private" | "unchecked">(),
    oauth: jsonb().$type<WorkspaceMcpOAuthPin>(),
    tools: jsonb().$type<WorkspaceMcpTool[]>().notNull().default([]),
    /**
     * The list's tool whose hint sessions cannot read, from the last read;
     * null when they can. A key of this name inside `tools` entries, from a
     * release that kept it there, is never read.
     */
    toolsUnlistable:
      jsonb("tools_unlistable").$type<WorkspaceMcpUnlistableTool>(),
    toolsSkipped: integer("tools_skipped").notNull().default(0),
    /** Why the last read stopped short of the list's end; null when it read it all. */
    toolsIncomplete:
      text("tools_incomplete").$type<WorkspaceMcpToolsIncomplete>(),
    toolsReadAt: timestamp("tools_read_at", { withTimezone: true }),
    /**
     * What a tool no owner chose for starts with, set from the URL
     * (`startingToolDefault`) and never by a person: `read_only` allows the
     * tools the server marks read-only, `allow_all` every one.
     */
    toolDefault: text("tool_default")
      .$type<"allow_all" | "read_only">()
      .notNull()
      .default("read_only"),
    /** An owner's `allow`, `ask` or `block` by tool name. */
    toolChoices: jsonb("tool_choices")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    /**
     * The tools, of the workspace's list and the agents', that a later read
     * found new or changed and no owner has given a word for since: off, with
     * why. A release from before the column lets them through as the default
     * says.
     */
    toolsOff: jsonb("tools_off").$type<McpToolsOff>().notNull().default({}),
    /** The tools the server marked `readOnlyHint: true`. */
    toolsReadOnly: text("tools_read_only").array().notNull().default([]),
    /**
     * The `tools_read_at` the marks were read with. A release that keeps no
     * marks rewrites the list and not this, and the marks then count for
     * none: every tool is a write tool until the list is read again.
     */
    toolsHintsReadAt: timestamp("tools_hints_read_at", { withTimezone: true }),
    /** Read by the release before this one alone, as it was last set there. */
    defaultInstall: boolean("default_install").notNull().default(true),
    /** No foreign key: the row outlives the account. */
    createdByUserId: uuid("created_by_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** A deleted server keeps its row with `oauth` cleared. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
  },
  (table) => [
    uniqueIndex("workspace_mcp_servers_name_uniq")
      .on(table.workspaceId, table.name)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      "workspace_mcp_servers_deleted_check",
      sql`(${table.deletedAt} IS NULL) = (${table.deletedBy} IS NULL)`,
    ),
    unique("workspace_mcp_servers_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    check(
      "workspace_mcp_servers_name_check",
      sql`${table.name} ~ '^[a-z0-9](?:[a-z0-9-]|_(?!_)){0,31}$' AND ${table.name} NOT IN (${sqlLiterals(MCP_RESERVED_SERVER_NAMES)})`,
    ),
    check(
      "workspace_mcp_servers_auth_kind_check",
      sql`${table.authKind} IN ('oauth', 'bearer', 'none')`,
    ),
    check(
      "workspace_mcp_servers_network_check",
      sql`${table.network} IN ('public', 'private', 'unchecked')`,
    ),
    check(
      "workspace_mcp_servers_oauth_check",
      sql`${table.deletedAt} IS NOT NULL OR ${table.oauth} IS NOT NULL OR ${table.network} IS NOT DISTINCT FROM 'unchecked' OR (${table.authKind} <> 'oauth' AND (${table.acceptedAuthKinds} IS NULL OR NOT ('oauth' = ANY (${table.acceptedAuthKinds}))))`,
    ),
    check(
      "workspace_mcp_servers_accepted_auth_kinds_check",
      sql`${table.acceptedAuthKinds} IS NULL OR (cardinality(${table.acceptedAuthKinds}) >= 1 AND ${table.acceptedAuthKinds} <@ ARRAY['oauth', 'bearer'] AND ${table.authKind} = ANY (${table.acceptedAuthKinds}))`,
    ),
    check(
      "workspace_mcp_servers_connection_layers_check",
      sql`${table.connectionLayers} IS NULL OR (cardinality(${table.connectionLayers}) >= 1 AND ${table.connectionLayers} <@ ARRAY['workspace', 'agent', 'user'])`,
    ),
    check(
      "workspace_mcp_servers_tools_check",
      sql`jsonb_typeof(${table.tools}) = 'array' AND ${table.toolsSkipped} >= 0`,
    ),
    check(
      "workspace_mcp_servers_tools_incomplete_check",
      sql`${table.toolsIncomplete} IN ('too_large', 'unfinished')`,
    ),
    check(
      "workspace_mcp_servers_tool_default_check",
      sql`${table.toolDefault} IN ('allow_all', 'read_only')`,
    ),
    check(
      "workspace_mcp_servers_tool_choices_check",
      sql`jsonb_typeof(${table.toolChoices}) = 'object'`,
    ),
  ],
);

// What an agent manager set of a workspace server for an agent. An agent uses
// every server of its workspace but those `off` here; a pair with no row, or
// with no `state`, was never chosen and is on. Both keys carry the workspace,
// so a row cannot pair an agent with another workspace's server.
export const agentMcpServerSettings = pgTable(
  "agent_mcp_server_settings",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    serverId: uuid("server_id").notNull(),
    /** `on` puts it ahead of the servers no one chose (session-extension-order). */
    state: text().$type<"on" | "off">(),
    /**
     * No foreign key: the row outlives the account. Null where no person set
     * the state: a migration or the agent's creation did.
     */
    stateByUserId: uuid("state_by_user_id"),
    stateAt: timestamp("state_at", { withTimezone: true }),
    /**
     * The tools blocked for the agent, bare names as the server lists them: a
     * narrowing of the workspace's rules only. Holds those of `ask_tools` too,
     * which a release that knows no such value blocks.
     */
    blockedTools: text("blocked_tools").array().notNull().default([]),
    /** The tools a person is asked about before each of the agent's calls. */
    askTools: text("ask_tools").array().notNull().default([]),
    /**
     * The releases whose own denies of the server's tools are in
     * `blocked_tools`, or were until a person chose otherwise. Those of any
     * other release still block (`agentToolRulesOf`).
     */
    releaseDeniesHeld: text("release_denies_held")
      .array()
      .notNull()
      .default([]),
    /**
     * Set where one of those releases denied the server whole: the tools a
     * person opened since. Every other is blocked, one listed later too.
     */
    onlyTools: text("only_tools").array(),
    /** No foreign key: the row outlives the account. */
    blockedByUserId: uuid("blocked_by_user_id"),
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: "agent_mcp_server_settings_pk",
      columns: [table.agentId, table.serverId],
    }),
    foreignKey({
      name: "agent_mcp_server_settings_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_mcp_server_settings_server_fk",
      columns: [table.workspaceId, table.serverId],
      foreignColumns: [workspaceMcpServers.workspaceId, workspaceMcpServers.id],
    }).onDelete("cascade"),
    index("agent_mcp_server_settings_server_idx").on(table.serverId),
    check(
      "agent_mcp_server_settings_state_check",
      sql`(${table.state} IS NULL) = (${table.stateAt} IS NULL) AND (${table.state} IS NULL OR ${table.state} IN ('on', 'off'))`,
    ),
  ],
);

// The three tables agentMcpServerSettings stands for now. Only a release from
// before it reads or writes them: triggers keep the two sides the same until
// the tables are dropped.
export const agentWorkspaceMcpServers = pgTable(
  "agent_workspace_mcp_servers",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    serverId: uuid("server_id").notNull(),
    /** No foreign key: the row outlives the account. */
    addedByUserId: uuid("added_by_user_id"),
    addedAt: timestamp("added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    enabled: boolean().notNull().default(true),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.serverId] }),
    foreignKey({
      name: "agent_workspace_mcp_servers_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_workspace_mcp_servers_server_fk",
      columns: [table.workspaceId, table.serverId],
      foreignColumns: [workspaceMcpServers.workspaceId, workspaceMcpServers.id],
    }).onDelete("cascade"),
    index("agent_workspace_mcp_servers_server_idx").on(table.serverId),
  ],
);

export const agentWorkspaceMcpServersOff = pgTable(
  "agent_workspace_mcp_servers_off",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    serverId: uuid("server_id").notNull(),
    /**
     * No foreign key: the row outlives the account. Null when a migration,
     * an earlier control-host's save or the agent's creation turned it off.
     */
    turnedOffByUserId: uuid("turned_off_by_user_id"),
    turnedOffAt: timestamp("turned_off_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.serverId] }),
    foreignKey({
      name: "agent_workspace_mcp_servers_off_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_workspace_mcp_servers_off_server_fk",
      columns: [table.workspaceId, table.serverId],
      foreignColumns: [workspaceMcpServers.workspaceId, workspaceMcpServers.id],
    }).onDelete("cascade"),
    index("agent_workspace_mcp_servers_off_server_idx").on(table.serverId),
  ],
);

export const agentWorkspaceMcpServerTools = pgTable(
  "agent_workspace_mcp_server_tools",
  {
    agentId: uuid("agent_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    serverId: uuid("server_id").notNull(),
    /** Bare tool names, as the server lists them. */
    blocked: text().array().notNull().default([]),
    /** No foreign key: the row outlives the account. */
    changedByUserId: uuid("changed_by_user_id"),
    changedAt: timestamp("changed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.agentId, table.serverId] }),
    foreignKey({
      name: "agent_workspace_mcp_server_tools_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "agent_workspace_mcp_server_tools_server_fk",
      columns: [table.workspaceId, table.serverId],
      foreignColumns: [workspaceMcpServers.workspaceId, workspaceMcpServers.id],
    }).onDelete("cascade"),
    index("agent_workspace_mcp_server_tools_server_idx").on(table.serverId),
  ],
);

// The credential a server's calls go with, one per subject: the workspace's,
// `agent:<agent id>` or `user:<user id>` (lower-case ids, no foreign key: the
// agent's delete and the person's lost access drop theirs in the same
// transaction). A sign-in in progress is the pending_* columns; its
// PKCE verifier and the tokens are secrets of owner
// `workspace_mcp:<server id>:<subject>`. An agent's or a person's row names
// how it signs in (`auth_kind`); the workspace's never does, and signs in
// with the server's `auth_kind`, so a release that reads only that column
// reads the same credential. A person's row names either kind like an
// agent's. Only that person puts in, changes or drops their own key: no
// writer in the workspace owner's path takes a subject.
export const workspaceMcpConnections = pgTable(
  "workspace_mcp_connections",
  {
    serverId: uuid("server_id")
      .notNull()
      .references(() => workspaceMcpServers.id, { onDelete: "cascade" }),
    subject: text().notNull(),
    authKind: text("auth_kind").$type<"oauth" | "bearer">(),
    state: text()
      .$type<"none" | "active" | "needs_reauth">()
      .notNull()
      .default("none"),
    reauthReason: text("reauth_reason").$type<
      "invalid_grant" | "invalid_client" | "scope_widened" | "expired"
    >(),
    generation: integer().notNull().default(0),
    pendingFlowId: uuid("pending_flow_id"),
    pendingStateSha256: bytea("pending_state_sha256"),
    /** No foreign key: the row outlives the account. */
    pendingStartedByUserId: uuid("pending_started_by_user_id"),
    pendingExpiresAt: timestamp("pending_expires_at", { withTimezone: true }),
    connectedByUserId: uuid("connected_by_user_id"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    grantedScope: text("granted_scope"),
    refreshFailedAt: timestamp("refresh_failed_at", { withTimezone: true }),
    /**
     * The tools the server listed to this connection's own credential, for an
     * agent's or a person's: the workspace's list is on the server's row. It
     * says nothing once the connection's generation is another, but for what
     * the next read finds changed. A person's list is for that person alone.
     */
    toolList: jsonb("tool_list").$type<WorkspaceMcpHeldToolList>(),
    /**
     * What a session was last given of the server's tools with this
     * connection, kept only while that differs from the list read here.
     */
    seenTools: jsonb("seen_tools").$type<McpSeenTools>(),
    /**
     * The account the server knows this connection by, and whether it is a
     * service account, whose key then renews the access token. Like the list,
     * it says nothing once the connection's generation is another.
     */
    account: jsonb().$type<WorkspaceMcpHeldAccount>(),
    /** Where the account's new files go, as named when it was chosen. */
    defaultFolder: jsonb("default_folder").$type<WorkspaceMcpFolder>(),
  },
  (table) => [
    primaryKey({
      name: "workspace_mcp_connections_pk",
      columns: [table.serverId, table.subject],
    }),
    index("workspace_mcp_connections_connected_by_idx").on(
      table.connectedByUserId,
    ),
    check(
      "workspace_mcp_connections_subject_check",
      sql`${table.subject} = 'workspace' OR ${table.subject} ~ '^(agent|user):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
    ),
    check(
      "workspace_mcp_connections_auth_kind_check",
      sql`(${table.subject} = 'workspace') = (${table.authKind} IS NULL) AND (${table.authKind} IS NULL OR ${table.authKind} IN ('oauth', 'bearer'))`,
    ),
    check(
      "workspace_mcp_connections_state_check",
      sql`${table.state} IN ('none', 'active', 'needs_reauth')`,
    ),
    check(
      "workspace_mcp_connections_reauth_check",
      sql`(${table.state} = 'needs_reauth') = (${table.reauthReason} IS NOT NULL) AND (${table.reauthReason} IS NULL OR ${table.reauthReason} IN ('invalid_grant', 'invalid_client', 'scope_widened', 'expired'))`,
    ),
    check(
      "workspace_mcp_connections_pending_check",
      sql`(${table.pendingFlowId} IS NULL) = (${table.pendingStateSha256} IS NULL) AND (${table.pendingFlowId} IS NULL) = (${table.pendingStartedByUserId} IS NULL) AND (${table.pendingFlowId} IS NULL) = (${table.pendingExpiresAt} IS NULL)`,
    ),
    check(
      "workspace_mcp_connections_connected_check",
      sql`${table.state} = 'none' OR ${table.connectedAt} IS NOT NULL`,
    ),
  ],
);

// The icon a server names for itself, as the API fetched and checked it when it
// read the tools: people see this copy, never the server's address.
export const workspaceMcpServerIcons = pgTable(
  "workspace_mcp_server_icons",
  {
    serverId: uuid("server_id")
      .primaryKey()
      .references(() => workspaceMcpServers.id, { onDelete: "cascade" }),
    contentType: text("content_type").$type<PhotoContentType>().notNull(),
    bytes: bytea().notNull(),
    /** The start of the bytes' sha256, for the address a browser caches by. */
    version: text().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "workspace_mcp_server_icons_content_type_check",
      sql`${table.contentType} IN (${sqlLiterals(PHOTO_CONTENT_TYPE_VALUES)})`,
    ),
  ],
);

/**
 * The installation catalog MCP servers as their rows were deleted: no
 * value, only what an old release's checkpoint fingerprint and credential
 * names need (design correction 2). Read to restore and to leave out a
 * retired server's reference; never shown.
 */
export const retiredCatalogMcp = pgTable("retired_catalog_mcp", {
  name: text().primaryKey(),
  url: text().notNull(),
  credentialRef: text("credential_ref").notNull(),
  retiredAt: timestamp("retired_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// A question to one turn's requester alone, in its Slack thread, about which
// account to try a server with again. Its buttons carry only the id: who was
// asked, where, what was offered and until when are read here on a press.
// Open until chosen once, or until `expires_at`.
export const mcpAccountAsks = pgTable(
  "mcp_account_asks",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => workspaceMcpServers.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** No foreign key: the store writes it only for a turn the session has. */
    turnSequence: integer("turn_sequence").notNull(),
    /** No foreign key: a person gone leaves a question no one can answer. */
    requesterUserId: uuid("requester_user_id").notNull(),
    /** The Slack thread it is asked in; all four null when asked on the web. */
    requesterSlackUserId: text("requester_slack_user_id"),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
    slackThreadTs: text("slack_thread_ts"),
    offered: text().array().$type<McpAskChoice[]>().notNull(),
    /**
     * `needed`: a turn asked for it and its card is not sent yet, so nothing
     * is offered. `dropped`: found not to be asked after all.
     */
    state: text()
      .$type<"needed" | "open" | "chosen" | "dropped">()
      .notNull()
      .default("open"),
    /**
     * The turn's answer tells of something else it was asked, so its words
     * stay in the thread. False when it had nothing but this to say.
     */
    answeredRest: boolean("answered_rest").notNull().default(true),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    chosen: text().$type<McpAskChoice>(),
    remember: boolean(),
    chosenAt: timestamp("chosen_at", { withTimezone: true }),
    /** When what was chosen was done; null while it is still to do. */
    carriedOutAt: timestamp("carried_out_at", { withTimezone: true }),
    /** Why what they allowed did not begin; null where it did, or is not known. */
    notStarted: text("not_started").$type<"refused" | "failed">(),
  },
  (table) => [
    foreignKey({
      name: "mcp_account_asks_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    // A turn asks once about a server, however often it was refused there.
    uniqueIndex("mcp_account_asks_turn_server_idx").on(
      table.sessionId,
      table.turnSequence,
      table.serverId,
    ),
    index("mcp_account_asks_server_idx").on(table.serverId),
    index("mcp_account_asks_todo_idx")
      .on(table.openedAt)
      .where(
        sql`${table.state} = 'needed' OR (${table.state} = 'chosen' AND ${table.carriedOutAt} IS NULL)`,
      ),
    // What waits on a person, for their Home tab and inbox.
    index("mcp_account_asks_open_idx")
      .on(table.requesterUserId)
      .where(sql`${table.state} = 'open'`),
    check(
      "mcp_account_asks_offered_check",
      sql`cardinality(${table.offered}) <= 5 AND (cardinality(${table.offered}) >= 1 OR ${table.state} IN ('needed', 'dropped')) AND ${table.offered} <@ ARRAY['agent', 'personal', 'allow', 'review', 'decline']::text[]`,
    ),
    check(
      "mcp_account_asks_carried_out_check",
      sql`${table.carriedOutAt} IS NULL OR ${table.state} = 'chosen'`,
    ),
    check(
      "mcp_account_asks_state_check",
      sql`${table.state} IN ('needed', 'open', 'chosen', 'dropped') AND (${table.state} = 'chosen') = (${table.chosen} IS NOT NULL) AND (${table.chosen} IS NULL) = (${table.remember} IS NULL) AND (${table.chosen} IS NULL) = (${table.chosenAt} IS NULL) AND (${table.chosen} IS NULL OR ${table.chosen} = ANY(${table.offered}))`,
    ),
    check(
      "mcp_account_asks_slack_check",
      sql`num_nonnulls(${table.requesterSlackUserId}, ${table.slackTeamId}, ${table.slackChannelId}, ${table.slackThreadTs}) IN (0, 4) AND ${table.requesterSlackUserId} ~ '^[A-Za-z0-9]{1,64}$' AND ${table.slackTeamId} ~ '^[A-Za-z0-9]{1,64}$' AND ${table.slackChannelId} ~ '^[A-Za-z0-9]{1,64}$' AND ${table.slackThreadTs} ~ '^[0-9]{1,20}\\.[0-9]{1,20}$'`,
    ),
    check(
      "mcp_account_asks_expiry_check",
      sql`${table.expiresAt} > ${table.openedAt}`,
    ),
  ],
);

// Work a turn stopped at for want of an account of a server, which goes on by
// itself, once, when one is connected before `expires_at`. Whether it may go
// on is read as it does, from what holds then; nothing here says so.
export const mcpConnectionWaits = pgTable(
  "mcp_connection_waits",
  {
    id: uuid().primaryKey(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => workspaceMcpServers.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /**
     * The turn that began the work, which later ones may carry on. No foreign
     * key: the store writes it only for a turn the session has.
     */
    turnSequence: integer("turn_sequence").notNull(),
    /** No foreign key: for a person gone, no work goes on. */
    requesterUserId: uuid("requester_user_id").notNull(),
    /** Whose connection had ended; null when there was none to use. */
    account: text().$type<"own" | "agent" | "workspace">(),
    /**
     * `going_on`: taken up, its message still to be queued. `went_on`: queued.
     * `ended`: not to go on after all.
     */
    state: text()
      .$type<"waiting" | "going_on" | "went_on" | "ended">()
      .notNull()
      .default("waiting"),
    /**
     * Why a connection alone does not go on with it, and a person has to speak:
     * `stopped` by one, or the agent may not carry on with it by itself, as
     * someone from `outside` is heard in it (`carryingOnNeedsPerson`).
     */
    needsPerson: text("needs_person").$type<"stopped" | "outside">(),
    /** By when whose words the work took in was last read for that. */
    judgedAt: timestamp("judged_at", { withTimezone: true }).notNull(),
    since: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("mcp_connection_waits_turn_server_idx").on(
      table.sessionId,
      table.turnSequence,
      table.serverId,
    ),
    index("mcp_connection_waits_server_idx").on(table.serverId),
    index("mcp_connection_waits_todo_idx")
      .on(table.since)
      .where(sql`${table.state} IN ('waiting', 'going_on')`),
    check(
      "mcp_connection_waits_account_check",
      sql`${table.account} IS NULL OR ${table.account} IN ('own', 'agent', 'workspace')`,
    ),
    check(
      "mcp_connection_waits_needs_person_check",
      sql`${table.needsPerson} IS NULL OR ${table.needsPerson} IN ('stopped', 'outside')`,
    ),
    check(
      "mcp_connection_waits_state_check",
      sql`${table.state} IN ('waiting', 'going_on', 'went_on', 'ended')`,
    ),
  ],
);
