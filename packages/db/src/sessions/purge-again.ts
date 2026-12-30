import { randomUUID } from "node:crypto";
import type { DeletionRecords, SessionPurgeRecord } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { readScope } from "../access-control/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import {
  claimDeletionRecord,
  madeBy,
  recordDeletion,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockSessionForControl } from "./control-locks.ts";
import { INSTALLATION_STORAGE_SCOPE } from "./input-limits.ts";
import { closeSessionRow } from "./recovery-control.ts";

// Apart from cleanup-purge.ts: the folder's index gives these out, and the
// cleanup's modules build SQL from other folders' as they load.

/**
 * Leaves a closed session to the purge, which takes over a claim this old at
 * once. There is no restore from there.
 */
async function leaveToPurge(tx: Database, sessionId: string): Promise<void> {
  await tx.execute(sql`
    INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id,
      period_days, last_used_at, notified_at, slack_notice, deleted_at,
      purge_after, purge_claimed_at, share_scope)
    SELECT s.id, s.workspace_id, 'purging', ${randomUUID()}::uuid, 30,
      s.updated_at, now(), 'no_thread', now(), now(), 'epoch',
      ${readScope(sql`s`)}
    FROM sessions s WHERE s.id = ${sessionId}::uuid
    ON CONFLICT (session_id) DO UPDATE SET state = 'purging',
      share_scope = EXCLUDED.share_scope,
      deleted_at = coalesce(session_cleanups.deleted_at, now()),
      purge_after = now(), purge_claimed_at = 'epoch',
      deferred_at = NULL, deferred_reason = NULL
    WHERE session_cleanups.state NOT IN ('purging', 'purged')`);
}

/**
 * Gives up the workspace a rule's close keeps for someone to look into. That
 * it was kept stays on the row: it marks the close as one nobody decided.
 */
export async function endWorkspaceRetention(
  tx: Database,
  sessionId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE sessions SET workspace_retained_until = now()
    WHERE id = ${sessionId}::uuid AND workspace_retained_until > now()`);
}

/**
 * Closes the session as an operator's close does and, once nothing runs for
 * it and its workspace is given up, leaves it to the session purge job, which
 * also removes its stored objects. The caller holds the session, and calls
 * again while it answers `waiting`.
 */
export async function closeToPurge(
  tx: Database,
  session: Parameters<typeof closeSessionRow>[1],
  now: Date,
  supersededBy: string,
): Promise<"waiting" | "handed"> {
  if (session.admissionState !== "closed") {
    await closeSessionRow(tx, session, now, supersededBy);
  }
  const busy = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM sessions s WHERE s.id = ${session.id}::uuid AND (
        s.workspace_retained_until > now()
        OR s.workspace_reclaim_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM worker_launches wl
          WHERE (wl.session_id = s.id OR wl.execution_id = s.execution_id)
            AND wl.slot_released_at IS NULL))`),
  );
  if (busy.length > 0) return "waiting";
  await leaveToPurge(tx, session.id);
  return "handed";
}

/**
 * Records a session's purge. Only once its state says `purging`, committed:
 * the next start of the API carries out every record there is, so there is
 * none of a session that may still be shown again. And before any of its
 * content goes. Again writes the same record.
 */
export function recordSessionPurge(
  db: Database,
  records: DeletionRecords,
  sessionId: string,
): Promise<void> {
  return db.transaction((tx) =>
    recordDeletion(tx, records, {
      kind: "session_purged",
      session_id: sessionId,
    }),
  );
}

/**
 * A session the install joined keeps its web messages and agent replies, but
 * not the talk one was told with posts of the install in it.
 * A queued or running turn still needs its Slack message, so a later pass
 * clears it and releases its bytes.
 */
export async function emptyJoinedSlackTurns(
  tx: Database,
  install: { workspace_id: string; team_id: string; installation_id: string },
  upTo?: string,
) {
  const [row] = rowsOf<{ emptied: number; unrun: number }>(
    await tx.execute(sql`
      WITH joined AS (
        SELECT l.session_id FROM session_links l
        JOIN sessions s ON s.id = l.session_id
        WHERE l.installation_id = ${install.installation_id}::uuid
          AND s.workspace_id = ${install.workspace_id}::uuid
          AND NOT (s.channel IS NOT DISTINCT FROM 'slack'
            AND l.installation_id = (SELECT f.installation_id
              FROM session_links f WHERE f.session_id = s.id
              ORDER BY f.created_at, f.id LIMIT 1))),
      untold AS (
        UPDATE turns t SET talk_before = NULL
        WHERE t.channel IS DISTINCT FROM 'slack'
          AND t.session_id IN (SELECT session_id FROM joined)
          AND t.talk_before -> 'direct'
            @> jsonb_build_array(jsonb_build_object('team_id', ${install.team_id}::text))
          ${madeBy("t.created_at", upTo)}),
      held AS (
        SELECT t.id, t.status, octet_length(t.message) AS bytes FROM turns t
        WHERE t.channel = 'slack' AND t.message <> ''
          AND t.slack_message ->> 'team_id' = ${install.team_id}
          ${madeBy("t.created_at", upTo)}
          AND t.session_id IN (SELECT session_id FROM joined)
        FOR UPDATE OF t),
      emptied AS (
        UPDATE turns SET message = '', talk_before = NULL FROM held
        WHERE turns.id = held.id AND held.status NOT IN ('queued', 'running')
        RETURNING held.bytes),
      freed AS (
        UPDATE storage_usage
        SET bytes = greatest(storage_usage.bytes
          - (SELECT coalesce(sum(bytes), 0) FROM emptied), 0),
          updated_at = now()
        WHERE scope = ${INSTALLATION_STORAGE_SCOPE}
          AND (SELECT coalesce(sum(bytes), 0) FROM emptied) > 0
        RETURNING 1)
      SELECT (SELECT count(*) FROM emptied)::int AS emptied,
        (SELECT count(*) FROM held
          WHERE status IN ('queued', 'running'))::int AS unrun`),
  );
  return { emptied: row?.emptied ?? 0, waiting: (row?.unrun ?? 0) > 0 };
}

/**
 * Carries out a recorded purge in a restored database: the session is hidden
 * from here, and the next purge takes its content and objects. False when it
 * was already.
 */
export function purgeSessionAgain(
  db: Database,
  record: SessionPurgeRecord,
): Promise<boolean> {
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    const sessionId = record.session_id;
    const session = await lockSessionForControl(tx, { sessionId, attempt });
    if (!session) return true;
    if (session.admissionState !== "closed") {
      await closeSessionRow(
        tx,
        session,
        new Date(),
        "superseded by the session's recorded deletion",
      );
    }
    await leaveToPurge(tx, sessionId);
    return true;
  });
}
