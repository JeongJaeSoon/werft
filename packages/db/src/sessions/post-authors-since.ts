import {
  type TextAuthor,
  UNKNOWN_AUTHOR,
  UNRECORDED_AUTHOR,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { installationConfig, type turns } from "../schema.ts";

/**
 * When every control-host of the installation was first known to be of a
 * release that keeps who wrote what a turn is given: written with
 * `cut_turn_retry_since`, once the upgrade's rollout is over. A post with no
 * author kept, or a turn with no `text_authors`, is of an older release when
 * it is from before that time, or while no time is written.
 */
export const POST_AUTHORS_SINCE_KEY = "post_authors_since";

export const postAuthorsSince = sql`(SELECT (${installationConfig.value} #>> '{}')::timestamptz FROM ${installationConfig} WHERE ${installationConfig.key} = ${POST_AUTHORS_SINCE_KEY})`;

/** Whether what was written `at` then, with no author kept, was so by an older release. */
export const beforePostAuthors = (at: SQL): SQL =>
  sql`COALESCE(${at} < ${postAuthorsSince}, true)`;

/**
 * What a turn that is given an earlier one's input again keeps of who wrote
 * it: the earlier one's own list, or that it kept none.
 */
export const textAuthorsAgain = (
  turn: Pick<typeof turns.$inferSelect, "textAuthors" | "createdAt">,
): TextAuthor[] | SQL =>
  turn.textAuthors ??
  sql`CASE WHEN ${beforePostAuthors(sql`${turn.createdAt.toISOString()}::timestamptz`)}
    THEN ${JSON.stringify([UNRECORDED_AUTHOR])}::jsonb
    ELSE ${JSON.stringify([UNKNOWN_AUTHOR])}::jsonb END`;

/**
 * Sets the time to now when none is written, and returns the one that is: a
 * later time would take posts whose author should have been kept as an older
 * release's. `again` writes over it, for an installation that ran an older
 * release since.
 */
export async function markPostAuthorsSince(
  db: Database,
  again = false,
): Promise<string> {
  const now = sql`to_jsonb(clock_timestamp())`;
  const [row] = await db
    .insert(installationConfig)
    .values({
      key: POST_AUTHORS_SINCE_KEY,
      value: now,
      updatedAt: sql`clock_timestamp()`,
    })
    .onConflictDoUpdate({
      target: installationConfig.key,
      set: again
        ? { value: now, updatedAt: sql`clock_timestamp()` }
        : { value: sql`${installationConfig.value}` },
    })
    .returning({ at: sql<string>`${installationConfig.value} #>> '{}'` });
  if (!row) throw new Error("post_authors_since was not written");
  return row.at;
}
