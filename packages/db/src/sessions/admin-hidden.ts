import type { HiddenSessionRelation } from "@werft-ai/contracts";
import { SESSION_CLEANUP_RESTORE_DAYS } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { hiddenSessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/** Hides the sessions with the conversation of `hiddenId`, each once. */
export async function hideSessions(
  tx: Database,
  hiddenId: string,
  hidden: readonly { sessionId: string; relation: HiddenSessionRelation }[],
): Promise<void> {
  if (hidden.length === 0) return;
  await tx
    .insert(hiddenSessions)
    .values(hidden.map((session) => ({ ...session, hiddenId })))
    .onConflictDoNothing();
}

/**
 * Shows the sessions hidden with `hiddenId` again, but for one hidden with
 * another conversation as well. The cleanup of unused sessions, which left
 * them alone, starts its days over: a notice given before is given again, and
 * one it had deleted can be restored for as long as at first.
 */
export async function unhideSessions(
  tx: Database,
  hiddenId: string,
): Promise<void> {
  const shown = rowsOf<{ id: string }>(
    await tx.execute(sql`
      WITH gone AS (DELETE FROM hidden_sessions
        WHERE hidden_id = ${hiddenId}::uuid RETURNING session_id)
      SELECT session_id::text AS id FROM gone
      WHERE NOT EXISTS (SELECT 1 FROM hidden_sessions hs
        WHERE hs.session_id = gone.session_id
          AND hs.hidden_id <> ${hiddenId}::uuid)`),
  ).map((row) => row.id);
  if (shown.length === 0) return;
  const ids = sql`(${sql.join(
    shown.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
  await tx.execute(sql`
    DELETE FROM session_cleanups
    WHERE session_id IN ${ids} AND state = 'notified'`);
  await tx.execute(sql`
    UPDATE session_cleanups SET purge_after = greatest(purge_after,
      now() + make_interval(days => ${SESSION_CLEANUP_RESTORE_DAYS}::int))
    WHERE session_id IN ${ids} AND state = 'deleted'`);
}

/** The id of a hiding the session is hidden with; null when it is not. */
export async function sessionHidingOf(
  db: Database,
  sessionId: string,
): Promise<string | null> {
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT hidden_id::text AS id FROM hidden_sessions
      WHERE session_id = ${sessionId}::uuid ORDER BY hidden_id LIMIT 1`),
  );
  return row?.id ?? null;
}
