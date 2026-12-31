import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { CLEANED_UP, sessionCleanupHid } from "../access-control/index.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";

export { sessionCleanupHid };

/** Whether an owner hid the session with a conversation. */
export const sessionHiddenByAdmin = (sessionId: SQLWrapper): SQL =>
  sql`EXISTS (SELECT 1 FROM hidden_sessions hs
    WHERE hs.session_id = ${sessionId})`;

/** The id of a hiding the session is hidden with; null when it is not. */
export const sessionHidingOf = readEach(
  async (db, asked: [sessionId: string][]) =>
    (
      await rowsOfEach<{ id: string }>(
        db,
        { session_id: ["uuid", asked.flat()] },
        sql`SELECT hs.hidden_id::text AS id FROM hidden_sessions hs
          WHERE hs.session_id = asked.session_id ORDER BY hs.hidden_id LIMIT 1`,
      )
    ).map(([row]) => row?.id ?? null),
);

/**
 * Whether the session whose id column is `sessionId` is out of every reader's
 * sight, by the cleanup of unused sessions or by an owner: for the reads that
 * show sessions, never for usage or audit figures, which still count it.
 */
export const sessionCleanedUp = (sessionId: SQLWrapper): SQL =>
  sql`(${sessionCleanupHid(sessionId)} OR ${sessionHiddenByAdmin(sessionId)})`;

/** When the cleanup hid the owner's session; null for one it did not. */
export const sessionCleanedUpAt = readEach(
  async (db, asked: [ownerId: string, sessionId: string][]) =>
    (
      await rowsOfEach<{ deleted_at: Date | string }>(
        db,
        {
          owner_id: ["text", asked.map(([owner]) => owner)],
          session_id: ["uuid", asked.map(([, session]) => session)],
        },
        sql`SELECT cu.deleted_at FROM session_cleanups cu
          JOIN sessions s ON s.id = cu.session_id
          WHERE cu.session_id = asked.session_id
            AND s.owner_id = asked.owner_id AND cu.state IN ${CLEANED_UP}`,
      )
    ).map(([row]) => (row === undefined ? null : new Date(row.deleted_at))),
);

/** Whether the owner's session is hidden, by the cleanup or by a person. */
export const sessionOutOfSight = async (
  db: Database,
  ownerId: string,
  sessionId: string,
): Promise<boolean> =>
  (await sessionCleanedUpAt(db, ownerId, sessionId)) !== null ||
  (await sessionHidingOf(db, sessionId)) !== null;
