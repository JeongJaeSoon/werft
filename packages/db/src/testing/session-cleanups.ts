// Test fixtures only: a session as the cleanup of unused sessions left it.
import { sql } from "drizzle-orm";
import { matchUnusedDeletions } from "../conversations/index.ts";
import type { Database } from "../queries.ts";

export type CleanupState =
  | "notified"
  | "deleted"
  | "purging"
  | "purged"
  | "restored";

/**
 * Puts the session in `state`, told ten days ago and, past `notified`,
 * deleted three: within its restore days unless `purgeAfter` says otherwise.
 */
export async function seedSessionCleanup(
  db: Database,
  input: {
    sessionId: string;
    workspaceId: string;
    state: CleanupState;
    purgeAfter?: Date;
  },
): Promise<void> {
  const deleted = input.state !== "notified";
  const purgeAfter =
    input.purgeAfter === undefined
      ? sql`now() + interval '27 days'`
      : sql`${input.purgeAfter.toISOString()}::timestamptz`;
  await db.execute(sql`
    INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id,
      period_days, last_used_at, notified_at, slack_notice, notice_settled_at,
      delete_after, deleted_at, purge_after, purge_claimed_at, purged_at,
      restored_at)
    VALUES (${input.sessionId}::uuid, ${input.workspaceId}::uuid,
      ${input.state}, ${crypto.randomUUID()}::uuid, 90,
      now() - interval '100 days', now() - interval '10 days', 'sent',
      now() - interval '10 days', now() - interval '3 days',
      ${deleted ? sql`now() - interval '3 days'` : sql`NULL`},
      ${deleted ? purgeAfter : sql`NULL`},
      ${input.state === "purging" || input.state === "purged" ? sql`now()` : sql`NULL`},
      ${input.state === "purged" ? sql`now()` : sql`NULL`},
      ${input.state === "restored" ? sql`now()` : sql`NULL`})
    ON CONFLICT (session_id) DO UPDATE SET state = EXCLUDED.state,
      deleted_at = EXCLUDED.deleted_at, purge_after = EXCLUDED.purge_after,
      purge_claimed_at = EXCLUDED.purge_claimed_at,
      purged_at = EXCLUDED.purged_at, restored_at = EXCLUDED.restored_at`);
  await matchUnusedDeletions(db);
}

/** Takes the session out of the cleanup, as if never told. */
export async function clearSessionCleanup(db: Database, sessionId: string) {
  await db.execute(
    sql`DELETE FROM session_cleanups WHERE session_id = ${sessionId}::uuid`,
  );
  await matchUnusedDeletions(db);
}
