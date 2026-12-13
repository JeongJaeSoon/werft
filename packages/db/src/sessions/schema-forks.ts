import {
  type ForkedCheckpoint,
  SESSION_FORK_STATUSES,
  type SessionForkFailure,
  type SessionForkStatus,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlLiterals } from "../sql-literals.ts";

// A request to open a new session from another session's pointer checkpoint
// (SessionForkStatus). `id` is the id the new session takes, derived from the
// owner, the person who asked and the request key, so a request made twice is
// one row and one session, and a key is its asker's alone. The source pointer is pinned as it was at the request; checkpoint
// collection keeps that revision while the row waits on the copy. `copied`
// is what the new session's checkpoint row will record, written when every
// object is copied and held. A sessions row with this id exists exactly when
// the status is `opened`. The first input and its origin are kept only until
// the request ends. No foreign keys: the row outlives the source's content
// and precedes the session it names.
export const sessionForks = pgTable(
  "session_forks",
  {
    id: uuid().primaryKey(),
    ownerId: text("owner_id").notNull(),
    requestKey: text("request_key").notNull(),
    sourceSessionId: uuid("source_session_id").notNull(),
    sourceRevision: integer("source_revision").notNull(),
    sourceManifestRef: text("source_manifest_ref").notNull(),
    sourceManifestSha256: text("source_manifest_sha256").notNull(),
    sourceManifestVersion: text("source_manifest_version").notNull(),
    status: text().$type<SessionForkStatus>().notNull().default("requested"),
    failureReason: text("failure_reason").$type<SessionForkFailure>(),
    copied: jsonb().$type<ForkedCheckpoint>(),
    firstInput: text("first_input"),
    requestedBy: uuid("requested_by").notNull(),
    origin: jsonb().$type<unknown>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    // Set by checkpoint collection once it deleted what a failed copy left.
    cleanedAt: timestamp("cleaned_at", { withTimezone: true }),
  },
  (table) => [
    unique("session_forks_request_uniq").on(
      table.ownerId,
      table.requestedBy,
      table.requestKey,
    ),
    check(
      "session_forks_status_check",
      sql`${table.status} IN (${sqlLiterals(SESSION_FORK_STATUSES)}) AND (${table.status} = 'failed') = (${table.failureReason} IS NOT NULL) AND (${table.status} IN ('copied', 'opened')) = (${table.copied} IS NOT NULL) AND (${table.status} IN ('opened', 'failed')) = (${table.settledAt} IS NOT NULL) AND (${table.cleanedAt} IS NULL OR ${table.status} = 'failed')`,
    ),
    // The copy pass's queue, least recently tried first.
    index("session_forks_copy_idx")
      .on(table.updatedAt)
      .where(sql`${table.status} IN ('requested', 'copying')`),
    // What collection keeps of a source, and what it still has to delete.
    index("session_forks_source_idx")
      .on(table.sourceSessionId)
      .where(sql`${table.status} IN ('requested', 'copying')`),
    index("session_forks_uncleaned_idx")
      .on(table.settledAt)
      .where(sql`${table.status} = 'failed' AND ${table.cleanedAt} IS NULL`),
  ],
);
