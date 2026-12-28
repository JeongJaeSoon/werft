import { sql } from "drizzle-orm";

/**
 * Whose words a session holds, as a relation of `(session_id, source_id)`: the
 * session it was forked from, or the one it carries on. Both rows outlive what
 * a purge deletes of a session, so a chain is followed through one that was
 * purged. Whatever asks where words came from or went to asks this.
 */
export const wordsFrom = sql`(
  SELECT id AS session_id, forked_from_session_id AS source_id
  FROM sessions WHERE forked_from_session_id IS NOT NULL
  UNION ALL
  SELECT session_id, from_session_id
  FROM session_carried_turns WHERE position = 0)`;
