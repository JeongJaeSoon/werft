import { notifyAfterCommit } from "../commit-notices.ts";
import type { Database } from "../queries.ts";

/**
 * Wakes the API's open event streams signed in with these login sessions, on
 * the channel new session events use, with the login session id as payload:
 * a woken stream re-checks its sign-in at once instead of at its next timed
 * check, and sends nothing until that check answers. Told of the revoking
 * transaction, so it goes out once the revocation has committed.
 */
export async function wakeRevokedWebSessions(
  tx: Database,
  sessions: readonly { id: string }[],
): Promise<void> {
  await notifyAfterCommit(
    tx,
    "session_events",
    ...sessions.map(({ id }) => id),
  );
}
