import { and, eq, gt, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, installationConfig, turns } from "../schema.ts";

/**
 * When every control-host of the installation was last known to be of a
 * release that marks what a turn let out: written by one command alone
 * (`cut-turn-retry-since`), once the upgrade's rollout is over. Not a console
 * setting: the console reads only the keys it shows.
 */
export const CUT_TURN_RETRY_SINCE_KEY = "cut_turn_retry_since";

const since = sql`(SELECT (${installationConfig.value} #>> '{}')::timestamptz FROM ${installationConfig} WHERE ${installationConfig.key} = ${CUT_TURN_RETRY_SINCE_KEY})`;

/**
 * Sets the time to now, over whatever was there: a later time only narrows
 * what is run again. Returns it as the database wrote it.
 */
export async function markCutTurnRetrySince(db: Database): Promise<string> {
  const [row] = await db
    .insert(installationConfig)
    .values({
      key: CUT_TURN_RETRY_SINCE_KEY,
      value: sql`to_jsonb(clock_timestamp())`,
      updatedAt: sql`clock_timestamp()`,
    })
    .onConflictDoUpdate({
      target: installationConfig.key,
      set: {
        value: sql`to_jsonb(clock_timestamp())`,
        updatedAt: sql`clock_timestamp()`,
      },
    })
    .returning({ at: sql<string>`${installationConfig.value} #>> '{}'` });
  if (!row) throw new Error("cut_turn_retry_since was not written");
  return row.at;
}

/**
 * Whether the turn, and the attempt it ran on, both began after that time:
 * neither then had a control-host of an older release answer for it. Not
 * when the time was never written, or the attempt is not found.
 */
export async function cutTurnAfterRetrySince(
  tx: Database,
  turnRowId: number,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: turns.id })
    .from(turns)
    .innerJoin(
      attempts,
      and(
        eq(attempts.id, turns.attemptId),
        eq(attempts.sessionId, turns.sessionId),
      ),
    )
    .where(
      and(
        eq(turns.id, turnRowId),
        gt(turns.createdAt, since),
        gt(attempts.startedAt, since),
      ),
    )
    .limit(1);
  return row !== undefined;
}
