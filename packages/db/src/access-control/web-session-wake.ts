import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/**
 * Wakes the API's open event streams signed in with these login sessions, on
 * the channel new session events use, with the login session id as payload:
 * a woken stream re-checks its sign-in at once instead of at its next timed
 * check, and sends nothing until that check answers. Sent inside the revoking
 * transaction, so it goes out when the revocation commits.
 */
export async function wakeRevokedWebSessions(
  tx: Database,
  sessions: readonly { id: string }[],
): Promise<void> {
  if (sessions.length === 0) return;
  const list = sql.join(
    sessions.map(({ id }) => sql`${id}`),
    sql`, `,
  );
  await tx.execute(
    sql`SELECT pg_notify('session_events', id) FROM unnest(ARRAY[${list}]::text[]) AS id`,
  );
}
