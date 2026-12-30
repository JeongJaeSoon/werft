import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { packageUpdateSessions, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import { sessionCarriedTurns } from "./schema-carried.ts";
import { workClosedToGuests } from "./session-projections.ts";

/**
 * Whether the session `sessionId` was started to update a repository's
 * packages, or holds what one that was says, through however many others: it
 * was copied or carried on from it, was told of it, or was opened from a
 * conversation that was told of it by then. `told` narrows what counts as told,
 * of a row `r` of `agent_work_reads`. That a session was started so is no
 * longer on record once it is cleaned up, so one closed to guests is then taken
 * for such.
 */
const fromUpdate = (sessionId: SQL, told: SQL): SQL => sql`(
  WITH RECURSIVE source(id) AS (
    SELECT ${sessionId}
    UNION
    SELECT past.id FROM source
    CROSS JOIN LATERAL (
      SELECT f.forked_from_session_id AS id FROM ${sessions} f
      WHERE f.id = source.id AND f.forked_from_session_id IS NOT NULL
      UNION ALL
      SELECT c.from_session_id FROM ${sessionCarriedTurns} c
      WHERE c.session_id = source.id
      UNION ALL
      SELECT r.work_id FROM agent_work_reads r
      WHERE r.session_id = source.id AND ${told}
      UNION ALL
      SELECT r.work_id FROM conversation_turn_sessions ts
      JOIN conversation_turns ot ON ot.id = ts.turn_id
      JOIN conversation_turns ct ON ct.topic_id = ot.topic_id
        AND (ct.created_at, ct.id) <= (ot.created_at, ot.id)
      JOIN agent_work_reads r ON r.turn_id = ct.id
      WHERE ts.session_id = source.id AND ${told}
    ) past
  )
  SELECT EXISTS (SELECT 1 FROM source
      JOIN ${packageUpdateSessions} u ON u.session_id = source.id)
    OR EXISTS (SELECT 1 FROM source JOIN ${sessions} o ON o.id = source.id
      WHERE o.closed_to_guests AND ${sessionCleanedUp(sql`o.id`)}))`;

/**
 * Whether what the session `workId` says closes to guests whatever is told of
 * it: it is closed to them itself, and for a package update, or for none of the
 * channels it was told of.
 */
export const updateWorkClosedToGuests = (workId: SQL): SQL =>
  sql`(${workClosedToGuests(workId)} AND (
    EXISTS (SELECT 1 FROM ${sessions} own
      WHERE own.id = ${workId} AND own.told_channel_ids = '{}')
    OR ${fromUpdate(workId, sql`true`)}))`;

/**
 * Whether the session holds the words of one that updates packages, as
 * `fromUpdate` finds them: more than that there is one and how it stands.
 */
export async function goesOnFromUpdate(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ found: boolean }>(
    await db.execute(
      sql`SELECT ${fromUpdate(sql`${sessionId}::uuid`, sql`r.told_words`)} AS found`,
    ),
  );
  return row?.found === true;
}
