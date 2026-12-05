import { type SQL, sql } from "drizzle-orm";

/** The display name of the person `id` names, as a scalar subquery; null for none. */
export const userDisplayName = (id: SQL) =>
  sql<string | null>`(SELECT display_name FROM users WHERE id = ${id})`;
