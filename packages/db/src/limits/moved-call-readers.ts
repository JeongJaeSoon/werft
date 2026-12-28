import { sql } from "drizzle-orm";
import { API_LISTENER, READS_MOVED_CALLS } from "../pool.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Why model calls may not be moved now: some server on this database may not
 * read a moved one, and would show its day empty. A release tells what it
 * reads by its connections' names, and one from before that tells nothing, so
 * every connection that may be a server's has to have the name, and an api
 * has to be among them: with none seen, nothing is known. Undefined when
 * nothing is in the way.
 */
export async function movedCallsUnread(
  db: Database,
): Promise<string | undefined> {
  const [seen] = rowsOf<{ apis: number; unnamed: string[] }>(
    await db.execute(sql`
      SELECT (count(*) FILTER (
          WHERE application_name = ${API_LISTENER + READS_MOVED_CALLS}))::integer AS apis,
        COALESCE(array_agg(DISTINCT application_name) FILTER (
          WHERE right(application_name, ${READS_MOVED_CALLS.length}::integer)
            <> ${READS_MOVED_CALLS}), '{}') AS unnamed
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND (usename = session_user OR starts_with(application_name, 'werft:'))`),
  );
  if (!seen || seen.apis === 0) {
    return "no api that reads moved model calls is connected to the database";
  }
  if (seen.unnamed.length === 0) return undefined;
  return `connections that may be a release that cannot read moved model calls: ${seen.unnamed
    .map((name) => name || "(no name)")
    .join(", ")}`;
}
