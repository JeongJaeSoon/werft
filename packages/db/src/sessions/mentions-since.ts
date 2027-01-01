import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";

/**
 * When every control-host of the installation was first known to be of a
 * release that runs the turns calls on GitHub become: written with
 * `cut_turn_retry_since`, once the upgrade's rollout is over, and by migrate
 * on a database it found empty. While none is written no call becomes a turn.
 */
export const GITHUB_MENTIONS_SINCE_KEY = "github_mentions_since";

const written = eq(installationConfig.key, GITHUB_MENTIONS_SINCE_KEY);

/** Whether calls may become turns, as SQL. */
export const mentionsBegin = sql<boolean>`EXISTS (
  SELECT 1 FROM ${installationConfig} WHERE ${written})`;

/** Sets the time to now when none is written, and returns the one that is. */
export async function markMentionsSince(db: Database): Promise<string> {
  const [row] = await db
    .insert(installationConfig)
    .values({
      key: GITHUB_MENTIONS_SINCE_KEY,
      value: sql`to_jsonb(clock_timestamp())`,
      updatedAt: sql`clock_timestamp()`,
    })
    .onConflictDoUpdate({
      target: installationConfig.key,
      set: { value: sql`${installationConfig.value}` },
    })
    .returning({ at: sql<string>`${installationConfig.value} #>> '{}'` });
  if (!row) throw new Error("github_mentions_since was not written");
  return row.at;
}

/** Takes the time away; whether one was written. */
export async function dropMentionsSince(db: Database): Promise<boolean> {
  const dropped = await db
    .delete(installationConfig)
    .where(written)
    .returning({ key: installationConfig.key });
  return dropped.length > 0;
}
