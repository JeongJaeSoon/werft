import { sql } from "drizzle-orm";
import { ENV_START_RETENTION_MS } from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * What the purge leaves of a snapshot it cannot read, for which
 * env_start_without_values gives NULL. This holds no value, and the purge
 * does not pick it again.
 */
export const UNREADABLE_ENV_START = { entries: [], unreadable: true } as const;

/**
 * Drops the copied values of sessions that kept them past retention, so a
 * paused or stopped session does not hold a variable that was deleted long
 * ago. Names and versions stay. Returns how many sessions it changed; a dry
 * run counts them, rows another transaction holds included. The reconciler
 * runs it every pass.
 */
export async function purgeExpiredEnvStart(
  db: Database,
  options: { limit: number; dryRun: boolean; retentionMs?: number },
): Promise<number> {
  const cutoff = new Date(
    (await dbNow(db)).getTime() -
      (options.retentionMs ?? ENV_START_RETENTION_MS),
  ).toISOString();
  // The last two conditions repeat the predicate of
  // sessions_env_start_values_idx (migration 0271), so the pass reads only
  // sessions that still hold a value. Change one and the other follows.
  const expired = sql`
    SELECT id FROM sessions
    WHERE admission_state <> 'closed'
      -- CASE keeps the cast from running on text that is not a timestamp. A
      -- stamp that does not parse counts as expired.
      AND CASE
        WHEN pg_input_is_valid(env_start ->> 'captured_at', 'timestamptz')
        THEN (env_start ->> 'captured_at')::timestamptz < ${cutoff}::timestamptz
        ELSE true
      END
      AND env_start IS NOT NULL
      AND env_start IS DISTINCT FROM env_start_without_values(env_start)
    ORDER BY id
    LIMIT ${options.limit}`;
  const result = await db.execute(
    options.dryRun
      ? expired
      : sql`
    UPDATE sessions SET env_start = COALESCE(
      env_start_without_values(env_start),
      ${JSON.stringify(UNREADABLE_ENV_START)}::jsonb
    )
    WHERE id IN (${expired} FOR UPDATE SKIP LOCKED)
    RETURNING id`,
  );
  return rowsOf<{ id: string }>(result).length;
}
