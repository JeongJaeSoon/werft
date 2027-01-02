import { randomUUID } from "node:crypto";
import type { SessionRemovalCause } from "@werft-ai/contracts";
import {
  type DeletionRecords,
  SESSION_PURGE_CLAIM_MS,
  SESSION_PURGE_ROWS_PER_STATEMENT,
  SESSION_PURGES_PER_RUN,
  SESSIONS_CLEARED_AGAIN_PER_RUN,
  type SessionPurge,
  type SessionPurgeClaim,
  type SessionPurgeRows,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { readScope } from "../access-control/index.ts";
import { purgeSessionPushes } from "../action/index.ts";
import { purgeSessionCheckpoints } from "../checkpoints/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { deletionRecordNotWritten } from "../deletion-records.ts";
import { forgetDroppedPaths, forgetMountsOf } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionHiddenByAdmin, sessionHidingOf } from "./cleanup-hidden.ts";
import { cleanupKeep } from "./cleanup-keep.ts";
import {
  DENIED_REQUEST_SKELETON,
  emptiedColumns,
  SESSION_SKELETON,
  TURN_SKELETON,
} from "./cleanup-skeleton.ts";
import { cleanupLapsed } from "./cleanup-sweep.ts";
import type { SESSION_TABLES_ON_PURGE } from "./cleanup-tables.ts";
import { INACTIVE_CLEANUP } from "./close-control.ts";
import {
  refuseCloseWithoutSurface,
  type SessionCloseParticipation,
} from "./close-participation.ts";
import { lockSessionForControl } from "./control-locks.ts";
import { INSTALLATION_STORAGE_SCOPE } from "./input-limits.ts";
import { purgeMessageFiles } from "./message-files.ts";
import { recordSessionPurge } from "./purge-again.ts";
import { removalCause } from "./put-away.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";
import { failForksOf } from "./session-forks.ts";
import { keepUnknownCallers } from "./unknown-callers.ts";
import { dropWebAddressesOfSession } from "./web-addresses.ts";

/** The receipt of a deleted session purged. */
export const PURGE_INACTIVE_SESSION = "purge_inactive_session";

/**
 * The part a surface has in the purge of a session: deleting or emptying
 * what it holds of the session's content, in the caller's transaction.
 * `turnIds` are the session's turns, which stay. Returns the rows it
 * deleted or emptied.
 */
export type SessionPurgeParticipation = {
  /** `SessionCleanupNotices.heard` */
  heard(tx: Database, sessionId: string): Promise<boolean>;
  /** Before any of the session's content goes, on every try. */
  begin(tx: Database, sessionId: string): Promise<void>;
  clear(
    tx: Database,
    session: { sessionId: string; turnIds: readonly number[] },
  ): Promise<number>;
  /** Nothing of its content is left. */
  purged(tx: Database, sessionId: string): Promise<void>;
};

type Purged = {
  [Table in keyof typeof SESSION_TABLES_ON_PURGE]: (typeof SESSION_TABLES_ON_PURGE)[Table] extends "purge"
    ? Table
    : never;
}[keyof typeof SESSION_TABLES_ON_PURGE];

/**
 * Who deletes each purged table's rows of a session: this file by the
 * table's session_id, in the order written here, which their foreign keys
 * allow; this file another way; the folder that owns the table; or the
 * delete of another table, by a cascade or its trigger. A table classed
 * purge with no line here does not compile.
 */
export const PURGED_BY = {
  permission_grants: "session_id",
  approval_spends: "session_id",
  pending_requests: "here",
  approval_checkpoint_voids: "session_id",
  approval_checkpoints: "session_id",
  control_intents: "session_id",
  queue_messages: "session_id",
  events: "here",
  session_carried_turns: "here",
  session_ending_notices: "cascade",
  session_endings: "session_id",
  session_event_archives: "session_id",
  session_title_requests: "session_id",
  session_repository_attachments: "session_id",
  session_repository_commands: "session_id",
  session_repository_pins: "session_id",
  session_signal_windows: "session_id",
  session_stops: "session_id",
  assistant_drafts: "handoffs",
  session_posts: "session_id",
  session_progress_notes: "session_id",
  session_unread_files: "session_id",
  session_opened_files: "session_id",
  session_package_notices: "session_id",
  session_package_versions: "session_id",
  session_sent_files: "session_id",
  told_errors: "session_id",
  session_file_origins: "session_id",
  message_files: "here",
  unassigned_sessions: "session_id",
  web_addresses: "here",
  web_read_grants: "session_id",
  no_approver_notices: "session_id",
  mcp_account_asks: "session_id",
  mcp_connection_waits: "session_id",
  retired_catalog_mcp_notices: "session_id",
  routine_cards: "session_id",
  session_shares: "session_id",
  session_share_targets: "cascade",
  turn_continuations: "here",
  checkpoint_outputs: "session_id",
  checkpoint_output_expiries: "session_id",
  checkpoint_output_objects: "cascade",
  checkpoints: "checkpoints",
  checkpoint_restore_check: "checkpoints",
  checkpoint_bundle_verdicts: "cascade",
  checkpoint_file_changes: "cascade",
  worker_credentials: "here",
  worker_launches: "here",
  executions: "session_id",
  memory_mounts: "memory",
  // By a trigger, as the cleanup is set to purged.
  push_follow_ups: "cascade",
  push_intents: "cascade",
  push_requests: "cascade",
  session_pushes: "action",
  slack_outbox: "surface",
  task_thread_mirrors: "surface",
} as const satisfies Record<
  Purged,
  | "session_id"
  | "here"
  | "action"
  | "checkpoints"
  | "handoffs"
  | "memory"
  | "surface"
  | "cascade"
>;

// A denied permission request stays, emptied: the metrics count its tool call
// as denied by the session, the tool use and this decision.
const DENIED = sql`(kind = 'permission' AND (answer ->> 'decision') = 'deny'
  AND tool_use_id IS NOT NULL)`;

/** `c` is purged, and not marked as gone over to its end. */
const PURGED_BEFORE = sql`(c.state = 'purged' AND c.cleared_at IS NULL)`;

const iso = (value: Date | string) => new Date(value).toISOString();

/**
 * The purge of sessions deleted as long unused, with the parts of the
 * surface their threads are on. Refused without them, before any statement.
 */
export function createPostgresSessionPurge(
  db: Database,
  records: DeletionRecords,
  close: SessionCloseParticipation,
  surface: SessionPurgeParticipation,
): SessionPurge {
  refuseCloseWithoutSurface(close);
  if (typeof surface?.clear !== "function") {
    throw new Error("a session purge needs its surface's part");
  }

  /** The rows `statement` deletes, counted in the database. */
  const gone = async (statement: SQL) => {
    const [row] = rowsOf<{ n: number }>(
      await db.execute(sql`
        WITH gone AS (${statement} RETURNING 1)
        SELECT count(*)::int AS n FROM gone`),
    );
    return Number(row?.n ?? 0);
  };

  /**
   * Takes a session for this run, judged under its lock. A deleted one must
   * be closed, with nothing keeping it and its workspace given up; one
   * already being purged is taken over once its claim is old, whatever
   * else, as there is no way back from there.
   */
  function claimOne(sessionId: string) {
    return transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (!session) return null;
      const [row] = rowsOf<{
        state: string;
        due: boolean;
        stale: boolean;
        hidden: boolean;
        ready: boolean;
      }>(
        await tx.execute(sql`
          SELECT c.state,
            c.purge_after <= now() AND c.slack_notice <> 'pending' AS due,
            coalesce(c.purge_claimed_at <= now() - make_interval(
              secs => ${SESSION_PURGE_CLAIM_MS / 1000}::int), false) AS stale,
            ${sessionHiddenByAdmin(sql`s.id`)} AS hidden,
            s.admission_state = 'closed'
              AND ${cleanupKeep(close)} = 'none'
              AND (s.workspace_retained_until IS NULL
                OR s.workspace_retained_until <= now())
              AND s.workspace_reclaim_id IS NULL AS ready
          FROM ${sessions} s
          JOIN session_cleanups c ON c.session_id = s.id
          WHERE s.id = ${sessionId}::uuid`),
      );
      if (!row) return null;
      const takenOver = row.state === "purging";
      if (takenOver ? !row.stale : !(row.state === "deleted" && row.due)) {
        return null;
      }
      if (!takenOver && !row.ready) return "waiting" as const;
      // The cleanup lets go of one nobody hears of.
      if (!takenOver && !row.hidden && !(await surface.heard(tx, sessionId))) {
        return "waiting" as const;
      }
      const claimed = rowsOf(
        await tx.execute(sql`
          UPDATE session_cleanups c
          SET state = 'purging', cause = ${removalCause},
            purge_claimed_at = now()${
              // Of one taken over the share may be gone already.
              takenOver
                ? sql``
                : sql`, share_scope = (SELECT ${readScope(sql`s`)}
                  FROM ${sessions} s WHERE s.id = ${sessionId}::uuid)`
            }
          WHERE session_id = ${sessionId}::uuid AND state = ${row.state}
          RETURNING session_id`),
      );
      if (claimed.length === 0) return null;
      return { sessionId, takenOver };
    });
  }

  return {
    async claim(onFailure) {
      const due = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT c.session_id AS id FROM session_cleanups c
          WHERE c.state IN ('deleted', 'purging') AND c.purge_after <= now()
            AND ((c.state = 'deleted' AND c.slack_notice <> 'pending'
                AND NOT ${cleanupLapsed})
              OR c.purge_claimed_at <= now()
              - make_interval(secs => ${SESSION_PURGE_CLAIM_MS / 1000}::int))
          ORDER BY random() LIMIT ${SESSION_PURGES_PER_RUN}`),
      );
      const claimed: SessionPurgeClaim[] = [];
      let waiting = 0;
      // One session failing leaves the others their turn.
      for (const { id } of due) {
        try {
          const taken = await claimOne(id);
          if (taken === "waiting") waiting += 1;
          else if (taken !== null) {
            // Taken over too: one whose record failed, or that an older
            // release began, may have none. Without it nothing is deleted,
            // and a later run takes the session over.
            await recordSessionPurge(db, records, id);
            claimed.push(taken);
          }
        } catch (error) {
          onFailure?.(error);
          // The store would keep each of the rest waiting as long.
          if (deletionRecordNotWritten(error)) break;
        }
      }
      return { claimed, waiting };
    },

    async rows(sessionId) {
      const [purging] = rowsOf(
        await db.execute(sql`
          SELECT 1 FROM session_cleanups c
          WHERE session_id = ${sessionId}::uuid
            AND (state = 'purging' OR ${PURGED_BEFORE})`),
      );
      if (!purging) throw new Error("the session is not being purged");
      await db.transaction(async (tx) => {
        // No copy of it is opened from here on, past what is kept for one.
        await failForksOf(tx, [sessionId]);
        await keepUnknownCallers(tx, sessionId);
        await surface.begin(tx, sessionId);
      });
      const of = sql`session_id = ${sessionId}::uuid`;
      const turnsOf = sql`(SELECT t.id FROM turns t WHERE t.session_id = ${sessionId}::uuid)`;
      const attemptsOf = sql`(SELECT a.id FROM attempts a WHERE a.session_id = ${sessionId}::uuid)`;
      const done: SessionPurgeRows = {
        events: 0,
        turns: 0,
        checkpoints: 0,
        other: 0,
      };

      // The request rows that stay name no approval checkpoint from here, so
      // those can go after them.
      await db.execute(sql`
        UPDATE pending_requests
        SET ${emptiedColumns(DENIED_REQUEST_SKELETON)}
        WHERE ${of} AND ${DENIED}`);
      // The first row of what it carried on stays, emptied: it says whose
      // words the sessions that carry this one on hold.
      done.other += await gone(sql`
        DELETE FROM session_carried_turns WHERE ${of} AND position > 0`);
      await db.execute(sql`
        UPDATE session_carried_turns
        SET asked = NULL, asked_by = NULL, answered = NULL,
          answer_lost = false, sources = NULL
        WHERE ${of}`);
      done.other += await gone(sql`
        DELETE FROM turn_continuations
        WHERE turn_id IN ${turnsOf} OR parked_turn_id IN ${turnsOf}`);
      done.other += await gone(sql`
        DELETE FROM worker_credentials WHERE attempt_id IN ${attemptsOf}`);
      // A launch names its session only when it was started for it; its
      // execution always does.
      done.other += await gone(sql`
        DELETE FROM worker_launches WHERE ${of}
          OR execution_id IN (SELECT e.id FROM executions e
            WHERE e.session_id = ${sessionId}::uuid)`);
      done.other += await dropWebAddressesOfSession(db, sessionId);
      done.other += await purgeMessageFiles(db, sessionId);
      for (const [table, by] of Object.entries(PURGED_BY)) {
        if (by === "session_id") {
          done.other += await gone(
            sql`DELETE FROM ${sql.identifier(table)} WHERE ${of}`,
          );
        }
        // In its place among them: after its grants, before the approval
        // checkpoints its rows name.
        if (table === "pending_requests") {
          done.other += await gone(sql`
            DELETE FROM pending_requests WHERE ${of} AND NOT ${DENIED}`);
        }
      }
      // Any of its rows, in no order: asked for the lowest ids, a plan may
      // walk every session's events by id to find them.
      for (;;) {
        const batch = await gone(sql`
          DELETE FROM events WHERE id IN (SELECT e.id FROM events e
            WHERE e.session_id = ${sessionId}::uuid
            LIMIT ${SESSION_PURGE_ROWS_PER_STATEMENT})`);
        done.events += batch;
        if (batch < SESSION_PURGE_ROWS_PER_STATEMENT) break;
      }
      done.checkpoints += await purgeSessionCheckpoints(db, sessionId);
      done.other += await db.transaction((tx) =>
        purgeSessionPushes(tx, sessionId),
      );
      done.other += await forgetMountsOf(
        db,
        rowsOf<{ id: string }>(await db.execute(attemptsOf)).map(
          (row) => row.id,
        ),
      );
      const turnIds = rowsOf<{ id: number }>(await db.execute(turnsOf)).map(
        (row) => Number(row.id),
      );
      done.other += await db.transaction((tx) =>
        surface.clear(tx, { sessionId, turnIds }),
      );

      // Each turn's text was charged to the stored bytes when it was taken
      // in; emptied in the statement that gives those bytes back, so a run
      // again finds none to give.
      const [emptied] = rowsOf<{ n: number }>(
        await db.execute(sql`
          WITH held AS (
            SELECT t.id, octet_length(t.message) AS bytes FROM turns t
            WHERE t.session_id = ${sessionId}::uuid FOR UPDATE),
          emptied AS (
            UPDATE turns SET ${emptiedColumns(TURN_SKELETON)}
            FROM held WHERE turns.id = held.id RETURNING held.bytes),
          freed AS (
            UPDATE storage_usage
            SET bytes = greatest(storage_usage.bytes
              - (SELECT coalesce(sum(bytes), 0) FROM emptied), 0),
              updated_at = now()
            WHERE scope = ${INSTALLATION_STORAGE_SCOPE}
              AND (SELECT coalesce(sum(bytes), 0) FROM emptied) > 0
            RETURNING 1)
          SELECT count(*)::int AS n FROM emptied`),
      );
      done.turns = Number(emptied?.n ?? 0);
      return done;
    },

    finish(claim, done) {
      const { sessionId } = claim;
      return transactionWithBindingRetry(db, async (tx, attempt) => {
        const session = await lockSessionForControl(tx, { sessionId, attempt });
        if (!session) return false;
        const [row] = rowsOf<{
          cause: SessionRemovalCause;
          deleted_at: Date | string;
          purged_at: Date | string;
        }>(
          await tx.execute(sql`
            UPDATE session_cleanups c SET state = 'purged', purged_at = now(),
              cleared_at = now()
            WHERE session_id = ${sessionId}::uuid AND state = 'purging'
            RETURNING ${removalCause} AS cause, deleted_at, purged_at`),
        );
        if (!row) return false;
        await tx.execute(sql`
          UPDATE ${sessions} SET ${emptiedColumns(SESSION_SKELETON)}
          WHERE id = ${sessionId}::uuid`);
        await surface.purged(tx, sessionId);
        await insertSystemReceipt(tx, {
          id: randomUUID(),
          ownerId: session.ownerId,
          operation: PURGE_INACTIVE_SESSION,
          targetRef: { session_id: sessionId, turn_id: null, request_id: null },
          status: "succeeded",
          // Ids, times and counts only: no title, text or name.
          result: {
            cause: row.cause,
            ...(row.cause === "unused" ? { by: INACTIVE_CLEANUP } : {}),
            // Whose deletion it was, and why, is said by that conversation's
            // own receipts.
            ...(row.cause === "person_deleted"
              ? { hidden_id: await sessionHidingOf(tx, sessionId) }
              : {}),
            deleted_at: iso(row.deleted_at),
            purged_at: iso(row.purged_at),
            // Its counts are then of the run that ended it alone.
            taken_over: claim.takenOver,
            events: done.rows.events,
            turns: done.rows.turns,
            checkpoints: done.rows.checkpoints,
            other_rows: done.rows.other,
            objects: done.objects.objects,
            archive_objects: done.objects.archiveObjects,
            objects_left: done.objects.objectsLeft,
          },
          requestId: null,
        });
        return true;
      });
    },

    async purgedBefore() {
      return rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT c.session_id::text AS id FROM session_cleanups c
          WHERE ${PURGED_BEFORE}
          ORDER BY random() LIMIT ${SESSIONS_CLEARED_AGAIN_PER_RUN}`),
      ).map((row) => row.id);
    },

    async cleared(sessionId) {
      await db.transaction(async (tx) => {
        // Gone as a session closes, by a release that knows of them.
        await forgetDroppedPaths(tx, sessionId);
        await tx.execute(sql`
          UPDATE ${sessions} SET ${emptiedColumns(SESSION_SKELETON)}
          WHERE id = ${sessionId}::uuid`);
        await tx.execute(sql`
          UPDATE session_cleanups c SET cleared_at = now()
          WHERE session_id = ${sessionId}::uuid AND ${PURGED_BEFORE}`);
      });
    },
  };
}
