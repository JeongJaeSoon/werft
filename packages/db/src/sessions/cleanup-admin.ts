import {
  receiptActorOf,
  type SessionCleanupAdminStore,
  type SessionCleanupCounts,
  type SessionCleanupList,
  type SessionCleanupRow,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sessionVisibleTo } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  decodeSessionCleanupCursor,
  encodeSessionCleanupCursor,
  microsecondText,
  rethrowCursorCastError,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionHidingOf } from "./admin-hidden.ts";
import { sessionHiddenByAdmin } from "./cleanup-hidden.ts";
import { lockSessionForControl } from "./control-locks.ts";
import { insertPrincipalReceipt } from "./receipt-writes.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/** The receipt of a deleted session an admin brought back. */
export const RESTORE_INACTIVE_SESSION = "restore_inactive_session";

/** What the list needs from the folder that knows titles. */
export type SessionCleanupAdminParts = Pick<
  SessionSourceParticipation,
  "servedTitle"
>;

// Put back by the cleanup and not told again since; one an admin restored
// has no deferred_at.
const DEFERRED = sql`(c.state = 'restored' AND c.deferred_at IS NOT NULL)`;

// The workspace's, but for a session an admin hid with its conversation: that
// one is kept, purged and brought back with the conversation.
const cleanedUpOf = (workspaceId: string) =>
  sql`c.workspace_id = ${workspaceId}::uuid AND NOT ${sessionHiddenByAdmin(sql`c.session_id`)}`;

// Each list's rows and the time it pages on, soonest first (the deferred,
// first put off first). A notice whose line is not settled has no delete
// time yet and comes last.
const LISTS: Record<SessionCleanupList, { rows: SQL; at: SQL }> = {
  notified: { rows: sql`c.state = 'notified'`, at: sql`c.delete_after` },
  deleted: {
    rows: sql`c.state IN ('deleted', 'purging')`,
    at: sql`c.purge_after`,
  },
  deferred: { rows: DEFERRED, at: sql`c.deferred_at` },
};

type Row = {
  session_id: string;
  state: SessionCleanupRow["state"];
  title: string | null;
  agent_id: string | null;
  requested_by_user_id: string | null;
  slack_permalink: string | null;
  last_used_at: Date | string;
  notified_at: Date | string;
  delete_after: Date | string | null;
  slack_notice: SessionCleanupRow["slackNotice"];
  deleted_at: Date | string | null;
  purge_after: Date | string | null;
  restorable: boolean;
  deferred_at: Date | string | null;
  deferred_reason: SessionCleanupRow["deferredReason"];
  at_text: string;
};

const dateOrNull = (value: Date | string | null) =>
  value === null ? null : new Date(value);

async function countsOf(
  db: Database,
  workspaceId: string,
): Promise<SessionCleanupCounts> {
  const rows = rowsOf<{ state: string; n: number }>(
    await db.execute(sql`
      SELECT CASE WHEN ${DEFERRED} THEN 'deferred' ELSE c.state END AS state,
        count(*)::int AS n
      FROM session_cleanups c
      WHERE ${cleanedUpOf(workspaceId)}
        AND (c.state IN ('notified', 'deleted', 'purging', 'purged')
          OR ${DEFERRED})
      GROUP BY 1`),
  );
  const of = (state: string) =>
    Number(rows.find((row) => row.state === state)?.n ?? 0);
  return {
    notified: of("notified"),
    deleted: of("deleted"),
    purging: of("purging"),
    purged: of("purged"),
    deferred: of("deferred"),
  };
}

export function createPostgresSessionCleanupAdmin(
  db: Database,
  parts: SessionCleanupAdminParts,
): SessionCleanupAdminStore {
  return {
    async list({ workspaceId, viewer, list, cursor, limit }) {
      const visible = sessionVisibleTo(db, viewer);
      const counts = await countsOf(db, workspaceId);
      const { rows: which, at } = LISTS[list];
      const after =
        cursor === undefined
          ? undefined
          : decodeSessionCleanupCursor(cursor, list);
      const sortAt = sql`coalesce(${at}, 'infinity'::timestamptz)`;
      const rows = rowsOf<Row>(
        await db
          .execute(sql`
            SELECT c.session_id, c.state, c.last_used_at, c.notified_at,
              c.delete_after, c.slack_notice, c.deleted_at, c.purge_after,
              (c.state = 'deleted' AND c.purge_after > now()) AS restorable,
              c.deferred_at, c.deferred_reason,
              CASE WHEN ${visible}
                THEN ${parts.servedTitle("sessions")} END AS title,
              ${agentIdOfRelease(sql`${sessions}.agent_release_id`)} AS agent_id,
              ${sessions}.created_by_user_id AS requested_by_user_id,
              CASE WHEN ${visible} THEN (
                SELECT ft.slack_message->>'permalink' FROM turns ft
                WHERE ft.session_id = c.session_id
                ORDER BY ft.sequence LIMIT 1) END AS slack_permalink,
              CASE WHEN ${at} IS NULL THEN 'infinity'
                ELSE ${microsecondText(at)} END AS at_text
            FROM session_cleanups c
            JOIN ${sessions} ON ${sessions}.id = c.session_id
            WHERE ${cleanedUpOf(workspaceId)} AND ${which}
              ${
                after === undefined
                  ? sql``
                  : sql`AND (${sortAt}, c.session_id)
                      > (${after.at}::timestamptz, ${after.id}::uuid)`
              }
            ORDER BY ${sortAt}, c.session_id
            LIMIT ${limit + 1}`)
          .catch(rethrowCursorCastError),
      );
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        counts,
        items: page.map((row) => ({
          sessionId: row.session_id,
          state: row.state,
          title: row.title,
          agentId: row.agent_id,
          requestedByUserId: row.requested_by_user_id,
          slackPermalink: row.slack_permalink,
          lastUsedAt: new Date(row.last_used_at),
          notifiedAt: new Date(row.notified_at),
          deleteAfter: dateOrNull(row.delete_after),
          slackNotice: row.slack_notice,
          deletedAt: dateOrNull(row.deleted_at),
          purgeAfter: dateOrNull(row.purge_after),
          restorable: row.restorable,
          deferredAt: dateOrNull(row.deferred_at),
          deferredReason: row.deferred_reason,
        })),
        nextCursor:
          rows.length > limit && last !== undefined
            ? encodeSessionCleanupCursor({
                list,
                at: last.at_text,
                id: last.session_id,
              })
            : null,
      };
    },

    restore({ workspaceId, sessionId, userId, principal, receiptId }) {
      return transactionWithBindingRetry(db, async (tx, attempt) => {
        // The purge takes the same lock before it claims: one of the two wins.
        const session = await lockSessionForControl(tx, {
          sessionId,
          ownerId: workspaceId,
          attempt,
        });
        if (!session || (await sessionHidingOf(tx, sessionId)) !== null) {
          return { outcome: "not_found" as const };
        }
        const [row] = rowsOf<{
          restored_at: Date | string;
          deleted_at: Date | string;
        }>(
          await tx.execute(sql`
            UPDATE session_cleanups SET state = 'restored',
              restored_at = now(), restored_by_user_id = ${userId}::uuid
            WHERE session_id = ${sessionId}::uuid AND state = 'deleted'
              AND purge_after > now()
            RETURNING restored_at, deleted_at`),
        );
        if (row === undefined) {
          const [found] = rowsOf<{
            state: string;
            restored_at: Date | string | null;
          }>(
            await tx.execute(sql`
              SELECT c.state, c.restored_at FROM session_cleanups c
              WHERE c.session_id = ${sessionId}::uuid`),
          );
          if (found?.state === "restored" && found.restored_at !== null) {
            return {
              outcome: "restored" as const,
              restoredAt: new Date(found.restored_at),
            };
          }
          return {
            outcome: "not_restorable" as const,
            state: found?.state ?? null,
          };
        }
        const restoredAt = new Date(row.restored_at);
        await insertPrincipalReceipt(tx, principal, {
          id: receiptId,
          ownerId: session.ownerId,
          actor: receiptActorOf(principal),
          operation: RESTORE_INACTIVE_SESSION,
          targetRef: { session_id: sessionId, turn_id: null, request_id: null },
          status: "succeeded",
          // Ids and times only: no title, text or name.
          result: {
            deleted_at: new Date(row.deleted_at).toISOString(),
            restored_at: restoredAt.toISOString(),
          },
        });
        return { outcome: "restored" as const, restoredAt };
      });
    },
  };
}
