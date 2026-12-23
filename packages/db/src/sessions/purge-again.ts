import { randomUUID } from "node:crypto";
import type { SessionPurgeRecord } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { claimDeletionRecord } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { lockSessionForControl } from "./control-locks.ts";
import { closeSessionRow } from "./recovery-control.ts";

// Apart from cleanup-purge.ts: the folder's index gives these out, and the
// cleanup's modules build SQL from other folders' as they load.

/**
 * Leaves a closed session to the purge, which takes over a claim this old at
 * once. There is no restore from there.
 */
export async function leaveToPurge(
  tx: Database,
  sessionId: string,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id,
      period_days, last_used_at, notified_at, slack_notice, deleted_at,
      purge_after, purge_claimed_at)
    SELECT s.id, s.workspace_id, 'purging', ${randomUUID()}::uuid, 30,
      s.updated_at, now(), 'no_thread', now(), now(), 'epoch'
    FROM sessions s WHERE s.id = ${sessionId}::uuid
    ON CONFLICT (session_id) DO UPDATE SET state = 'purging',
      deleted_at = coalesce(session_cleanups.deleted_at, now()),
      purge_after = now(), purge_claimed_at = 'epoch',
      deferred_at = NULL, deferred_reason = NULL
    WHERE session_cleanups.state NOT IN ('purging', 'purged')`);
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
