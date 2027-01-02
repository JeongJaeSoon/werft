import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionHiddenByAdmin } from "./cleanup-hidden.ts";
import type { CleanupKeep } from "./cleanup-verdict.ts";
import type { SessionCloseParticipation } from "./close-participation.ts";
import { daysOver } from "./put-away.ts";

/**
 * What keeps session `s` from the cleanup, as SQL naming a CleanupKeep, the
 * first that holds:
 * - hidden: an owner hid it with a conversation. Its days stand still until
 *   it is brought back (`bringBack`), unless they were over by then.
 * - person: a request it asked that is neither closed nor expired. One expired
 *   is judged on the clock like any other, and an answer to it starts the
 *   clock again.
 * - running: a turn queued or running, a launch for it holding its slot, a
 *   legacy pod bound to it while it is not closed, or an admission settling.
 *   execution_id and pod_id stay set once the work is gone, so the slot is
 *   what tells.
 * - recovery: it waits on a recovery decision.
 * - unanswered_input: a thread it had still keeps the input of a message
 *   never answered.
 * - open_wait: a wait it has armed is open and not past its end date, however
 *   far off that is: a person set it. Or its agent is still to look at its
 *   thread again.
 */
export const cleanupKeep = (close: SessionCloseParticipation) => sql`CASE
  WHEN ${sessionHiddenByAdmin(sql`s.id`)} AND NOT EXISTS (
    SELECT 1 FROM session_cleanups c
    WHERE c.session_id = s.id AND ${daysOver}) THEN 'hidden'
  WHEN EXISTS (SELECT 1 FROM pending_requests pr
      WHERE pr.session_id = s.id AND pr.resolved_at IS NULL
        AND pr.expires_at > now()) THEN 'person'
  WHEN EXISTS (SELECT 1 FROM turns t
      WHERE t.session_id = s.id AND t.status IN ('queued', 'running'))
    OR EXISTS (SELECT 1 FROM worker_launches wl
      WHERE (wl.session_id = s.id OR wl.execution_id = s.execution_id)
        AND wl.slot_released_at IS NULL)
    OR (s.execution_id IS NULL AND s.pod_id IS NOT NULL
      AND s.admission_state <> 'closed')
    OR s.admission_state IN ('pausing', 'stopping', 'resuming', 'closing')
    THEN 'running'
  WHEN s.admission_state = 'recovery_required' THEN 'recovery'
  WHEN ${close.keepsUnansweredInput("s")} THEN 'unanswered_input'
  WHEN ${close.hasOpenWait("s", true)} OR ${close.isLookedBackAt("s")} THEN 'open_wait'
  ELSE 'none' END`;

/** What keeps session `sessionId` from the cleanup; null for no such session. */
export async function cleanupKeepOf(
  tx: Database,
  sessionId: string,
  close: SessionCloseParticipation,
): Promise<CleanupKeep | null> {
  const [row] = rowsOf<{ keep: CleanupKeep }>(
    await tx.execute(sql`
      SELECT ${cleanupKeep(close)} AS keep FROM ${sessions} s
      WHERE s.id = ${sessionId}::uuid`),
  );
  return row?.keep ?? null;
}
