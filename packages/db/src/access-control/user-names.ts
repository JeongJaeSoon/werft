import type { NamedPerson } from "@werft-ai/contracts";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** A person's address as others are shown it: the one they had, where it went to a new account. */
export const shownEmail = (user: {
  email: SQLWrapper;
  formerEmail: SQLWrapper;
}) => sql<string>`coalesce(${user.formerEmail}, ${user.email})`;

/** A person's name as others are shown it: an email kept as a display name is none. */
export const shownName = (user: {
  displayName: SQLWrapper;
  email: SQLWrapper;
  formerEmail: SQLWrapper;
}) =>
  sql<
    string | null
  >`CASE WHEN lower(trim(${user.displayName})) IN ('', ${shownEmail(user)}) THEN NULL
    ELSE ${user.displayName} END`;

/** The display name of the person `id` names, as a scalar subquery; null for none. */
export const userDisplayName = (id: SQL) =>
  sql<string | null>`(SELECT display_name FROM users WHERE id = ${id})`;

/**
 * The workspace's members among `ids`, disabled ones too, each once. Pass only
 * ids of rows the reader is shown. A user of another workspace is left out,
 * and an email kept as a display name is none.
 */
export async function namedPeople(
  db: Database,
  workspaceId: string,
  ids: readonly (string | null)[],
): Promise<NamedPerson[]> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (wanted.length === 0) return [];
  return rowsOf<NamedPerson>(
    await db.execute(sql`
      SELECT u.id AS user_id,
        ${shownName({ displayName: sql`u.display_name`, email: sql`u.email`, formerEmail: sql`u.former_email` })} AS display_name,
        m.disabled_at IS NULL AND u.disabled_at IS NULL AS active
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${workspaceId}::uuid
        AND m.user_id IN (${sql.join(
          wanted.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
      ORDER BY u.id`),
  );
}
