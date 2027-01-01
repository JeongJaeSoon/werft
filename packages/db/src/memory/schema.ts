import {
  MEMORY_ACCESS_VALUES,
  MEMORY_BODY_MAX_BYTES,
  MEMORY_FOLDER_KIND_VALUES,
  MEMORY_HARVEST_REFUSAL_CAUSE_VALUES,
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
  MEMORY_PATH_MAX_DEPTH,
  MEMORY_SCAN_STATUS_VALUES,
  MEMORY_SCOPE_VALUES,
  MEMORY_STATE_VALUES,
  MEMORY_TITLE_MAX_LENGTH,
  type MemoryFolderKind,
  type MemoryHarvestRefusalCause,
} from "@werft-ai/contracts";
import type {
  StoredMemoryHarvestAnswer,
  StoredSourceSet,
  UnsavedMemoryReason,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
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
import {
  agents,
  attempts,
  memberTeams,
  sessions,
  users,
  workspaces,
} from "../schema.ts";
import { oneDimensional, retireColumns } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

const SHA256_HEX_SQL = sql.raw(`'^[0-9a-f]{64}$'`);

// The folders of an agent's memory, each made when a turn first needs it.
// `key` is `memoryFolderKeyText` of the columns beside it. The people, team
// and channel are kept when they go: the folder stays, read by nobody.
export const memoryFolders = pgTable(
  "memory_folders",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    kind: text().$type<MemoryFolderKind>().notNull(),
    key: text().notNull(),
    teamId: uuid("team_id").references(() => memberTeams.id),
    userId: uuid("user_id").references(() => users.id),
    slackTeamId: text("slack_team_id"),
    channelId: text("channel_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("memory_folders_agent_key").on(table.agentId, table.key),
    foreignKey({
      name: "memory_folders_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      "memory_folders_kind_check",
      sql`${table.kind} IN (${sqlLiterals(MEMORY_FOLDER_KIND_VALUES)})`,
    ),
    check(
      "memory_folders_key_check",
      sql`(${table.teamId} IS NOT NULL) = (${table.kind} = 'team') AND (${table.userId} IS NOT NULL) = (${table.kind} = 'person') AND (${table.slackTeamId} IS NOT NULL) = (${table.kind} IN ('channel', 'shared_channel')) AND (${table.channelId} IS NOT NULL) = (${table.kind} IN ('channel', 'shared_channel')) AND ${table.key} = CASE ${table.kind}
        WHEN 'everyone' THEN 'everyone'
        WHEN 'team' THEN 'team:' || ${table.teamId}
        WHEN 'person' THEN 'person:' || ${table.userId}
        ELSE ${table.kind} || ':' || ${table.slackTeamId} || ':' || ${table.channelId} END`,
    ),
  ],
);

// Agent memory: a document is one file of one of an agent's folders
// (`scope = 'folder'`, `folder_id`, `path`), its revisions the file's
// history. One of scope `agent` is from when an agent had one folder. The
// other scopes and the lineage columns are from an earlier design and are not
// written.
export const memoryDocuments = pgTable(
  "memory_documents",
  {
    id: uuid().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    scope: text().notNull(),
    sessionId: uuid("session_id"),
    // The session's owner_id, so the FK below can use the session's
    // (id, owner_id, workspace_id) key and pin the session to this workspace.
    sessionOwnerId: text("session_owner_id"),
    subjectUserId: uuid("subject_user_id").references(() => users.id),
    agentId: uuid("agent_id"),
    // Which of the agent's folders the file is in. Null for one from before
    // there were several whose one place is not known: no session reads it.
    folderId: uuid("folder_id").references((): AnyPgColumn => memoryFolders.id),
    // Of an `agent` file put in a folder since: its last revision then. A
    // later one was written by a release that knows no folders, from anywhere,
    // so the file is not the folder's any more (`inFolder`).
    sortedRevision: integer("sorted_revision"),
    // Relative to that folder (`memoryPathSchema`).
    path: text(),
    state: text().notNull(),
    currentRevision: integer("current_revision"),
    ancestorIds: uuid("ancestor_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    personalSubjects: uuid("personal_subjects")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("memory_documents_workspace_id_key").on(table.workspaceId, table.id),
    // Session memory follows its session's retention. With MATCH SIMPLE a
    // NULL owner would skip this check, so the session check below pairs it.
    foreignKey({
      name: "memory_documents_session_fk",
      columns: [table.sessionId, table.sessionOwnerId, table.workspaceId],
      foreignColumns: [sessions.id, sessions.ownerId, sessions.workspaceId],
    }).onDelete("cascade"),
    check(
      "memory_documents_session_check",
      sql`(${table.sessionId} IS NULL) = (${table.sessionOwnerId} IS NULL)`,
    ),
    foreignKey({
      name: "memory_documents_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "memory_documents_current_revision_fk",
      columns: [table.id, table.currentRevision],
      foreignColumns: [memoryRevisions.documentId, memoryRevisions.revision],
    }),
    check(
      "memory_documents_scope_check",
      sql`${table.scope} IN (${sqlLiterals(MEMORY_SCOPE_VALUES)})`,
    ),
    check(
      "memory_documents_state_check",
      sql`${table.state} IN (${sqlLiterals(MEMORY_STATE_VALUES)})`,
    ),
    check(
      "memory_documents_scope_key_check",
      sql`CASE ${table.scope}
        WHEN 'session' THEN ${table.sessionId} IS NOT NULL AND ${table.subjectUserId} IS NULL AND ${table.agentId} IS NULL
        WHEN 'personal' THEN ${table.sessionId} IS NULL AND ${table.subjectUserId} IS NOT NULL AND ${table.agentId} IS NULL
        WHEN 'agent' THEN ${table.sessionId} IS NULL AND ${table.subjectUserId} IS NULL AND ${table.agentId} IS NOT NULL
        WHEN 'workspace' THEN ${table.sessionId} IS NULL AND ${table.subjectUserId} IS NULL AND ${table.agentId} IS NULL
        WHEN 'folder' THEN ${table.sessionId} IS NULL AND ${table.subjectUserId} IS NULL AND ${table.agentId} IS NOT NULL
        ELSE false END`,
    ),
    check(
      "memory_documents_folder_check",
      sql`CASE ${table.scope}
        WHEN 'folder' THEN ${table.folderId} IS NOT NULL AND ${table.sortedRevision} IS NULL
        WHEN 'agent' THEN (${table.folderId} IS NULL) = (${table.sortedRevision} IS NULL)
        ELSE ${table.folderId} IS NULL AND ${table.sortedRevision} IS NULL END`,
    ),
    check(
      "memory_documents_active_revision_check",
      sql`${table.state} <> 'active' OR ${table.currentRevision} IS NOT NULL`,
    ),
    check(
      "memory_documents_path_check",
      sql`(${table.path} IS NULL) = (${table.scope} NOT IN ('agent', 'folder')) AND (${table.path} IS NULL OR (char_length(${table.path}) <= ${sql.raw(String(MEMORY_TITLE_MAX_LENGTH))} AND ${table.path} ~ ${sql.raw(`'^[^/\\\\]+(/[^/\\\\]+){0,${MEMORY_PATH_MAX_DEPTH - 1}}$'`)} AND ${table.path} ~ '\\.md$' AND ${table.path} !~ '(^|/)\\.\\.?(/|$)'))`,
    ),
    uniqueIndex("memory_documents_agent_file_uniq")
      .on(table.workspaceId, table.agentId, table.path)
      .where(sql`${table.scope} = 'agent'`),
    uniqueIndex("memory_documents_folder_active_uniq")
      .on(table.folderId, table.path)
      .where(sql`${table.folderId} IS NOT NULL AND ${table.state} = 'active'`),
    check(
      "memory_documents_arrays_check",
      sql`${oneDimensional(table.ancestorIds)} AND ${oneDimensional(table.personalSubjects)} AND NOT (${table.id} = ANY(${table.ancestorIds}))`,
    ),
  ],
);

// Of that earlier design; v0.9.0 names them in every INSERT.
retireColumns(
  memoryDocuments,
  "sessionId",
  "sessionOwnerId",
  "subjectUserId",
  "ancestorIds",
  "personalSubjects",
  "expiresAt",
);

// Immutable once written (trigger `memory_revisions_immutable`): an edit is
// the next revision. Only the scan result and the adoption time are filled
// in later, and an earlier revision's text is erased once (`erased_at/by`).
export const memoryRevisions = pgTable(
  "memory_revisions",
  {
    documentId: uuid("document_id")
      .notNull()
      .references((): AnyPgColumn => memoryDocuments.id, {
        onDelete: "cascade",
      }),
    revision: integer().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    bodySha256: text("body_sha256").notNull(),
    scanStatus: text("scan_status").notNull().default("unscanned"),
    // Null when a model wrote it from a session run.
    authorUserId: uuid("author_user_id").references(() => users.id),
    authorSessionId: uuid("author_session_id"),
    // The turn whose harvest wrote it. A record, not a key, like the session.
    authorTurnId: bigint("author_turn_id", { mode: "number" }),
    // Written by Werft itself, as when a deleted source takes lines out of
    // the index file; it then names no person, session or turn.
    authorSystem: boolean("author_system").notNull().default(false),
    // What the content came from (`StoredSourceSet`): the writing turn's
    // sources and the file's earlier ones, or, for a revert, the reverted-to
    // revision's. Null for none.
    sources: jsonb().$type<StoredSourceSet>(),
    // The earlier revision of this file a person reverted to.
    revertedTo: integer("reverted_to"),
    // The lines its harvest could not merge, as its worker was answered: a
    // worker that lost the answer asks again and is answered the same, from
    // `memory_harvest_answers` and this. Null for none.
    unmerged: jsonb().$type<string[]>(),
    // Of a revision a person made by deleting lines: how many places, and the
    // hash (`removedLineKey`) of every line an earlier revision had and this
    // one has not, so that a session handed one of those cannot write it back.
    // Of a revert, the hashes of the lines it took out, with no `parts`.
    removed: jsonb().$type<{ parts?: number; lines: string[] }>(),
    erasedAt: timestamp("erased_at", { withTimezone: true }),
    // Null too for an erasure carried out again from its deletion record.
    erasedBy: uuid("erased_by").references(() => users.id),
    adoptedAt: timestamp("adopted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_revisions_pk",
      columns: [table.documentId, table.revision],
    }),
    check("memory_revisions_revision_check", sql`${table.revision} >= 1`),
    check(
      "memory_revisions_title_check",
      sql`char_length(${table.title}) BETWEEN 1 AND ${sql.raw(String(MEMORY_TITLE_MAX_LENGTH))}`,
    ),
    check(
      "memory_revisions_body_check",
      sql`octet_length(${table.body}) BETWEEN 1 AND ${sql.raw(String(MEMORY_BODY_MAX_BYTES))} OR (${table.erasedAt} IS NOT NULL AND ${table.body} = '')`,
    ),
    check(
      "memory_revisions_erased_check",
      sql`(${table.erasedBy} IS NULL OR ${table.erasedAt} IS NOT NULL) AND (${table.erasedAt} IS NULL OR (${table.body} = '' AND ${table.unmerged} IS NULL))`,
    ),
    check(
      "memory_revisions_body_sha256_check",
      sql`${table.bodySha256} ~ ${SHA256_HEX_SQL}`,
    ),
    check(
      "memory_revisions_scan_status_check",
      sql`${table.scanStatus} IN (${sqlLiterals(MEMORY_SCAN_STATUS_VALUES)})`,
    ),
    check(
      "memory_revisions_author_check",
      sql`CASE WHEN ${table.authorSystem} THEN ${table.authorUserId} IS NULL AND ${table.authorSessionId} IS NULL AND ${table.authorTurnId} IS NULL ELSE (${table.authorUserId} IS NOT NULL OR ${table.authorSessionId} IS NOT NULL) AND (${table.authorTurnId} IS NULL OR ${table.authorSessionId} IS NOT NULL) END`,
    ),
    foreignKey({
      name: "memory_revisions_reverted_to_fk",
      columns: [table.documentId, table.revertedTo],
      foreignColumns: [table.documentId, table.revision],
    }),
    check(
      "memory_revisions_reverted_to_check",
      sql`${table.revertedTo} < ${table.revision}`,
    ),
    // Which revisions a delete mark's place is in.
    index("memory_revisions_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
  ],
);

// A person's move of a file from one folder to another, or back; a null folder
// is none. Its id is that of the move's receipt. It goes with the file.
export const memoryMoves = pgTable(
  "memory_moves",
  {
    id: uuid().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => memoryDocuments.id, { onDelete: "cascade" }),
    fromFolderId: uuid("from_folder_id").references(() => memoryFolders.id),
    toFolderId: uuid("to_folder_id").references(() => memoryFolders.id),
    // The file's last revision then: a move is undone while it has no later.
    revision: integer().notNull(),
    movedBy: uuid("moved_by")
      .notNull()
      .references(() => users.id),
    /** Set on a move back: the move it undid. */
    undoes: uuid(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("memory_moves_document_idx").on(table.documentId, table.createdAt),
  ],
);

// What the last look through a file's text for secrets found, by the numbers of
// its lines: never a value, nor anything made of one. It is of `revision`
// alone, and a file with no row, or whose row is of an earlier revision or of
// other rules, is looked through next.
export const memorySecretScans = pgTable(
  "memory_secret_scans",
  {
    documentId: uuid("document_id")
      .primaryKey()
      .references(() => memoryDocuments.id, { onDelete: "cascade" }),
    revision: integer().notNull(),
    /** `secretRulesVersion`; empty for lines that were only carried along. */
    rules: text().notNull(),
    found: integer().array().notNull(),
    /** Those of its lines somebody was sent a notice of. */
    told: integer().array().notNull().default(sql`'{}'::integer[]`),
    /** When it is next looked at whom to tell of what is not told yet. */
    tellAfter: timestamp("tell_after", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "memory_secret_scans_arrays_check",
      sql`${oneDimensional(table.found)} AND ${oneDimensional(table.told)}`,
    ),
  ],
);

// The deletion records in the bucket that this database has carried out: one
// that is not here was written after the backup the database came from.
export const appliedDeletionRecords = pgTable("applied_deletion_records", {
  recordId: text("record_id").primaryKey(),
  appliedAt: timestamp("applied_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// The records of deletions that did not wait for the bucket, until it has
// them. Text, not jsonb: a record written twice must be the same bytes.
export const pendingDeletionRecords = pgTable("pending_deletion_records", {
  recordId: text("record_id").primaryKey(),
  body: text().notNull(),
  writtenAt: timestamp("written_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// The last time the API carried out every recorded deletion, and on which
// database (deletion-replay.ts). The roles do no work on another.
export const deletionReplay = pgTable(
  "deletion_replay",
  {
    id: boolean().primaryKey().default(true),
    servedBy: text("served_by").notNull(),
    writtenIn: text("written_in").notNull(),
    /** Or when it was last seen in use since (noteDatabaseInUse). */
    replayedAt: timestamp("replayed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check("deletion_replay_single_row_check", sql`${table.id}`)],
);

// Which revision of each file an attempt's memory folder was mounted with.
// The file columns are a record, not a key: a mount outlives its file, so a
// later turn of the attempt can be told which paths to drop.
export const memoryMounts = pgTable(
  "memory_mounts",
  {
    attemptId: text("attempt_id")
      .notNull()
      .references(() => attempts.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").notNull(),
    revision: integer().notNull(),
    path: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_mounts_pk",
      columns: [table.attemptId, table.documentId],
    }),
    index("memory_mounts_document_idx").on(table.documentId),
  ],
);

// Files a read-write turn of the session changed and could not hand in,
// kept past the attempt that dropped them until a turn of a later attempt
// is told: `handed_attempt_id` is the attempt last handed the row at its
// mount, whose first finalized turn takes it away. One row per session with
// the empty path holds `more`, how many were past the paths kept.
export const memoryDroppedPaths = pgTable(
  "memory_dropped_paths",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    path: text().notNull(),
    handedAttemptId: text("handed_attempt_id"),
    more: integer(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_dropped_paths_pk",
      columns: [table.sessionId, table.path],
    }),
    check(
      "memory_dropped_paths_more_check",
      sql`(${table.path} = '') = (${table.more} IS NOT NULL) AND (${table.more} IS NULL OR ${table.more} >= 0)`,
    ),
  ],
);

// Files a turn of the session handed in that were not saved, until a later
// turn that reads their folder is told and has gone by. Never a value: `lines`
// are where a secret stood in what the turn wrote.
export const memoryUnsavedFiles = pgTable(
  "memory_unsaved_files",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** As its worker named it; empty for a name that is not to be said. */
    path: text().notNull(),
    folderId: uuid("folder_id")
      .notNull()
      .references(() => memoryFolders.id, { onDelete: "cascade" }),
    reason: text().$type<UnsavedMemoryReason>().notNull(),
    way: text().$type<"merged" | "held_apart">(),
    lines: integer().array().notNull(),
    /** The attempt that handed it in. */
    attemptId: text("attempt_id").notNull(),
    /** The sequence of the turn that was told. */
    toldTurn: integer("told_turn"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_unsaved_files_pk",
      columns: [table.sessionId, table.path],
    }),
    index("memory_unsaved_files_folder_idx").on(table.folderId),
    check(
      "memory_unsaved_files_reason_check",
      sql`${table.reason} IN (${sqlLiterals([...MEMORY_HARVEST_REFUSAL_REASON_VALUES, ...MEMORY_HARVEST_TURN_REFUSAL_VALUES, "held"])})`,
    ),
    check(
      "memory_unsaved_files_way_check",
      sql`${table.way} IN ('merged', 'held_apart')`,
    ),
    check(
      "memory_unsaved_files_lines_check",
      sql`${oneDimensional(table.lines)}`,
    ),
  ],
);

// The sources behind each line of an agent's index file, by the line's hash:
// a deleted source takes its lines out without taking the whole index.
export const memoryIndexLines = pgTable(
  "memory_index_lines",
  {
    documentId: uuid("document_id")
      .notNull()
      .references(() => memoryDocuments.id, { onDelete: "cascade" }),
    lineSha256: text("line_sha256").notNull(),
    sources: jsonb().$type<StoredSourceSet>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_index_lines_pk",
      columns: [table.documentId, table.lineSha256],
    }),
    check(
      "memory_index_lines_sha256_check",
      sql`${table.lineSha256} ~ ${SHA256_HEX_SQL}`,
    ),
    index("memory_index_lines_sources_idx").using(
      "gin",
      table.sources.op("jsonb_path_ops"),
    ),
  ],
);

// A workspace's ceiling on its agents' memory access. No row reads as
// `read_write`, so each agent's own setting decides.
export const memoryWorkspaceSettings = pgTable(
  "memory_workspace_settings",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id),
    accessCeiling: text("access_ceiling").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "memory_workspace_settings_access_ceiling_check",
      sql`${table.accessCeiling} IN (${sqlLiterals(MEMORY_ACCESS_VALUES)})`,
    ),
  ],
);

// A file of a turn's harvest that was not taken: its path, why, and a hash
// of its body, never the body. The same body again only moves `last_at`.
// The session and turn are a record, not a key. A harvest refused whole is
// one row too, under the path that names no file and with the turn's refusal
// as its reason. No body is named, so its hash is of the session and turn,
// and the turn asked again only moves `last_at`.
export const memoryHarvestRefusals = pgTable(
  "memory_harvest_refusals",
  {
    workspaceId: uuid("workspace_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    path: text().notNull(),
    bodySha256: text("body_sha256").notNull(),
    reason: text().notNull(),
    // How a `size` refusal came; null for every other reason and for a row
    // from before it was recorded.
    cause: text().$type<MemoryHarvestRefusalCause>(),
    sessionId: uuid("session_id"),
    turnId: bigint("turn_id", { mode: "number" }),
    // The folder the file was for, which `path` is relative to and
    // `body_sha256` then takes in: the same file refused for two folders is
    // two rows. Null for a turn refused whole and from before the folders.
    folderId: uuid("folder_id").references(() => memoryFolders.id),
    firstAt: timestamp("first_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_harvest_refusals_pk",
      columns: [table.agentId, table.path, table.bodySha256],
    }),
    foreignKey({
      name: "memory_harvest_refusals_agent_fk",
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "memory_harvest_refusals_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
    check(
      "memory_harvest_refusals_reason_check",
      sql`${table.reason} IN (${sqlLiterals([...MEMORY_HARVEST_REFUSAL_REASON_VALUES, ...MEMORY_HARVEST_TURN_REFUSAL_VALUES])})`,
    ),
    check(
      "memory_harvest_refusals_cause_check",
      sql`${table.cause} IS NULL OR (${table.reason} = 'size' AND ${table.cause} IN (${sqlLiterals(MEMORY_HARVEST_REFUSAL_CAUSE_VALUES)}))`,
    ),
    check(
      "memory_harvest_refusals_path_check",
      sql`char_length(${table.path}) BETWEEN 1 AND ${sql.raw(String(MEMORY_TITLE_MAX_LENGTH))}`,
    ),
    check(
      "memory_harvest_refusals_sha256_check",
      sql`${table.bodySha256} ~ ${SHA256_HEX_SQL}`,
    ),
    // An agent's refusals, newest first.
    index("memory_harvest_refusals_agent_last_at_idx").on(
      table.agentId,
      table.lastAt,
    ),
    // A session's delete finds its rows.
    index("memory_harvest_refusals_session_idx").on(table.sessionId),
  ],
);

// What one harvest request was answered, so that the same request sent again,
// its answer lost, is answered the same and writes nothing, whatever other
// sessions wrote since. `request_sha256` is of what the request handed in:
// a turn's next hand-in of a file differs in its base revision or its body,
// and is taken anew. `answer` holds each file's outcome in the order they
// were answered, with no path, body or line of a file: those are read again
// from the request and the revisions, so a purge leaves nothing of a file
// here. A session's rows of its earlier turns go as a later turn's is
// written: only a session's last turn hands in.
export const memoryHarvestAnswers = pgTable(
  "memory_harvest_answers",
  {
    sessionId: uuid("session_id").notNull(),
    turnId: bigint("turn_id", { mode: "number" }).notNull(),
    requestSha256: text("request_sha256").notNull(),
    answer: jsonb().$type<StoredMemoryHarvestAnswer[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "memory_harvest_answers_pk",
      columns: [table.sessionId, table.turnId, table.requestSha256],
    }),
    foreignKey({
      name: "memory_harvest_answers_session_fk",
      columns: [table.sessionId],
      foreignColumns: [sessions.id],
    }).onDelete("cascade"),
    check(
      "memory_harvest_answers_sha256_check",
      sql`${table.requestSha256} ~ ${SHA256_HEX_SQL}`,
    ),
  ],
);
