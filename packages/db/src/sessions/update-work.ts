import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { packageUpdateSessions, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { sessionCarriedTurns } from "./schema-carried.ts";

/**
 * Whether the session was started to update a repository's packages, or was
 * copied or carried on, however many times over, from one that was. That a
 * session was is no longer on record once it is cleaned up, so one closed to
 * guests is then taken for such: what goes on from it still holds its words.
 */
export async function goesOnFromUpdate(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ found: boolean }>(
    await db.execute(sql`
      WITH RECURSIVE source(id) AS (
        SELECT ${sessionId}::uuid
        UNION
        SELECT past.id FROM source
        CROSS JOIN LATERAL (
          SELECT s.forked_from_session_id AS id FROM ${sessions} s
          WHERE s.id = source.id AND s.forked_from_session_id IS NOT NULL
          UNION ALL
          SELECT c.from_session_id FROM ${sessionCarriedTurns} c
          WHERE c.session_id = source.id
        ) past
      )
      SELECT EXISTS (SELECT 1 FROM source
          JOIN ${packageUpdateSessions} u ON u.session_id = source.id)
        OR EXISTS (SELECT 1 FROM source JOIN ${sessions} s ON s.id = source.id
          WHERE s.closed_to_guests AND ${sessionCleanedUp(sql`s.id`)}) AS found`),
  );
  return row?.found === true;
}
