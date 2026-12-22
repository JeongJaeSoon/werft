import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Drops the values an earlier build copied into sessions that have not closed.
 * Names and versions stay. The reconciler runs it every pass, at most `limit`
 * sessions at a time. Returns how many sessions it changed; a dry run counts
 * them, rows another transaction holds included.
 */
export async function purgeExpiredEnvStart(
  db: Database,
  options: { limit: number; dryRun: boolean },
): Promise<number> {
  // The last two conditions repeat the predicate of
  // sessions_env_start_values_idx (migration 0271), so the pass reads only
  // sessions that still hold a value. Change one and the other follows.
  const holding = sql`
    SELECT id FROM sessions
    WHERE admission_state <> 'closed'
      AND env_start IS NOT NULL
      AND env_start IS DISTINCT FROM env_start_without_values(env_start)
    ORDER BY id
    LIMIT ${options.limit}`;
  const result = await db.execute(
    options.dryRun
      ? holding
      : sql`
    UPDATE sessions SET env_start = env_start_without_values(env_start)
    WHERE id IN (${holding} FOR UPDATE SKIP LOCKED)
    RETURNING id`,
  );
  return rowsOf<{ id: string }>(result).length;
}
