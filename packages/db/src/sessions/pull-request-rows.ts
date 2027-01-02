import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/**
 * The type of a pull request of the first versions whose state GitHub has not
 * told yet: recorded, but no outcome. What lists outcomes or counts them
 * leaves it out. Its first read makes it a `github_pull_request`.
 */
export const UNREAD_PULL_REQUEST = "github_pull_request_unread";

/**
 * Whether an outcome of this `type` is a pull request its session opened, read
 * or not: for what asks which ones there are, and never says their state.
 */
export const isPullRequestRow = (type: SQLWrapper) =>
  sql`${type} IN ('github_pull_request', 'github_pull_request_unread')`;

/**
 * Has the state of `these`, a condition on outcome `o`, read next. A read
 * under way from before has no say.
 */
export const readStatesNext = (db: Database, these: SQL) =>
  db.execute(sql`
    UPDATE session_outcomes o SET state_checked_at = NULL,
      lease_token = NULL, lease_expires_at = NULL
    WHERE ${these}`);
