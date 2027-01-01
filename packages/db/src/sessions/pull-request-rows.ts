import { type SQLWrapper, sql } from "drizzle-orm";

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
