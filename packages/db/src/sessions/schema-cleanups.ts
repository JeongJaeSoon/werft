import {
  SESSION_CLEANUP_DEFERRED_REASON_VALUES,
  SESSION_REMOVAL_CAUSE_VALUES,
  type SessionRemovalCause,
  type SessionShareScope,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sqlList } from "../schema-shared.ts";
import { sessions } from "./schema.ts";

export const SESSION_CLEANUP_STATES = [
  "notified",
  "deleted",
  "purging",
  "purged",
  "restored",
] as const;

export const SESSION_CLEANUP_NOTICE_RESULTS = [
  "pending",
  "sent",
  "no_thread",
  "failed",
] as const;

/**
 * Where a session stands in the cleanup of sessions long unused; no row is a
 * session in use. Deleted hides the session and keeps it whole, as it was
 * (open or closed), until purge_after; purged keeps the sessions row's
 * skeleton and this row. The session is never deleted, so the key holds.
 * workspace_id is the session's, copied for the console's list; restored_by
 * has no foreign key, so the row outlives the account.
 */
export const sessionCleanups = pgTable(
  "session_cleanups",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => sessions.id),
    workspaceId: uuid("workspace_id"),
    state: text().$type<(typeof SESSION_CLEANUP_STATES)[number]>().notNull(),
    // What put it away, from `deleted` on. Null on a row of a release before
    // this was kept, which `removalCause` reads all the same.
    cause: text().$type<SessionRemovalCause>(),
    // New for each notice: the outbox line's dedupe key.
    noticeId: uuid("notice_id").notNull(),
    // The installation's period when the session was told.
    periodDays: integer("period_days").notNull(),
    // When the session was last used, as read when it was told.
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull(),
    notifiedAt: timestamp("notified_at", { withTimezone: true }).notNull(),
    slackNotice: text("slack_notice")
      .$type<(typeof SESSION_CLEANUP_NOTICE_RESULTS)[number]>()
      .notNull(),
    noticeSettledAt: timestamp("notice_settled_at", { withTimezone: true }),
    deleteAfter: timestamp("delete_after", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgeAfter: timestamp("purge_after", { withTimezone: true }),
    purgeClaimedAt: timestamp("purge_claimed_at", { withTimezone: true }),
    purgedAt: timestamp("purged_at", { withTimezone: true }),
    // When all it held was deleted as this release knows it. Null on one an
    // earlier release purged, which the daily purge goes over once.
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
    restoredAt: timestamp("restored_at", { withTimezone: true }),
    restoredByUserId: uuid("restored_by_user_id"),
    // Set when the cleanup put it back itself, its restore days out with a
    // decision still open; cleared when it is told again.
    deferredAt: timestamp("deferred_at", { withTimezone: true }),
    deferredReason:
      text("deferred_reason").$type<
        (typeof SESSION_CLEANUP_DEFERRED_REASON_VALUES)[number]
      >(),
    // Who could read the session, by its share's scope as the purge began:
    // the share goes with the content, and the memory written in the session
    // is still told of by it. Null for one purged before this was kept.
    shareScope: text("share_scope").$type<SessionShareScope>(),
  },
  (table) => [
    // The notices whose days may have run out.
    index("session_cleanups_delete_after_idx")
      .on(table.deleteAfter)
      .where(sql`${table.state} = 'notified'`),
    // The deleted sessions a purge may take or take over.
    index("session_cleanups_purge_after_idx")
      .on(table.purgeAfter)
      .where(sql`${table.state} IN ('deleted', 'purging')`),
    index("session_cleanups_workspace_state_idx").on(
      table.workspaceId,
      table.state,
    ),
    check(
      "session_cleanups_value_check",
      sql`${table.state} IN (${sql.raw(sqlList(SESSION_CLEANUP_STATES))})
        AND ${table.slackNotice} IN (${sql.raw(sqlList(SESSION_CLEANUP_NOTICE_RESULTS))})
        AND ${table.periodDays} BETWEEN 30 AND 3650`,
    ),
    check(
      "session_cleanups_cause_check",
      sql`${table.cause} IN (${sql.raw(sqlList(SESSION_REMOVAL_CAUSE_VALUES))})`,
    ),
    check(
      "session_cleanups_state_check",
      sql`(${table.state} NOT IN ('deleted', 'purging', 'purged')
          OR (${table.deletedAt} IS NOT NULL AND ${table.purgeAfter} IS NOT NULL))
        AND (${table.state} <> 'purging' OR ${table.purgeClaimedAt} IS NOT NULL)
        AND (${table.state} <> 'purged' OR ${table.purgedAt} IS NOT NULL)
        AND (${table.state} <> 'restored' OR ${table.restoredAt} IS NOT NULL)`,
    ),
    check(
      "session_cleanups_deferred_check",
      sql`(${table.deferredAt} IS NULL) = (${table.deferredReason} IS NULL)
        AND (${table.deferredAt} IS NULL OR ${table.state} = 'restored')
        AND (${table.deferredReason} IS NULL
          OR ${table.deferredReason} IN (${sql.raw(sqlList(SESSION_CLEANUP_DEFERRED_REASON_VALUES))}))`,
    ),
  ],
);

/**
 * The cleanup's one row: when a run last took it, so one replica runs at a
 * time, and the (created_at, id) of the last session it read, where the
 * next run goes on.
 */
export const sessionCleanupSweep = pgTable(
  "session_cleanup_sweep",
  {
    id: boolean().primaryKey().default(true),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }).notNull(),
    afterCreatedAt: timestamp("after_created_at", { withTimezone: true }),
    afterId: uuid("after_id"),
  },
  (table) => [
    check("session_cleanup_sweep_single_row_check", sql`${table.id}`),
  ],
);
