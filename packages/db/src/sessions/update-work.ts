import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { packageUpdateSessions, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCarriedTurns } from "./schema-carried.ts";

// Who was told what a session that updates a repository's packages says. It is
// kept beside each read as the read is made (`agent_work_reads.of_update`), so
// that it stays true whatever becomes of the work, and no other work closed to
// guests is taken for one.

/**
 * Whether the row `r` of `agent_work_reads` is of work that holds an update's
 * words. A row an image before the column wrote says nothing of it: the work
 * itself is asked.
 */
export const readOfUpdate = (r: SQL): SQL => sql`coalesce(${r}.of_update,
  EXISTS (SELECT 1 FROM ${packageUpdateSessions} asked_now
    WHERE asked_now.session_id = ${r}.work_id))`;

/**
 * The updates the conversation turn `turnId` was told of, as rows of
 * `agent_work_reads`: by itself, or by another turn of its topic it goes on
 * from the answers and engine session of: one made before it, or one over by
 * the time this one is, since turns do not always run in the order they were
 * made. The one judgment of whether a turn holds an update's words: whatever
 * starts work from a turn, proposes it, hands it on or gives the turn's words
 * to another asks this.
 */
export const updatesToldTurn = (turnId: SQL): SQL => sql`
  SELECT told.* FROM agent_work_reads told
  WHERE told.turn_id IN (
      SELECT ${turnId}
      UNION ALL
      SELECT earlier.id FROM conversation_turns own
      JOIN conversation_turns earlier ON earlier.topic_id = own.topic_id
        AND ((earlier.created_at, earlier.id) < (own.created_at, own.id)
          OR (earlier.id <> own.id AND earlier.ended_at <= CASE
            WHEN own.state = 'running' THEN 'infinity'
            ELSE coalesce(own.ended_at, own.created_at) END))
      WHERE own.id = ${turnId})
    AND ${readOfUpdate(sql`told`)}`;

export const turnToldOfUpdate = (turnId: SQL): SQL =>
  sql`EXISTS (${updatesToldTurn(turnId)})`;

/**
 * The same of the routine `routineId`, which has them from the turn that
 * proposed it. A person's own routine has none.
 */
export const updatesToldRoutine = (routineId: SQL): SQL => sql`
  SELECT told.* FROM routines made
  CROSS JOIN LATERAL jsonb_to_recordset(made.told_updates)
    AS told(work_id uuid, channel_ids text[], told_words boolean)
  WHERE made.id = ${routineId}`;

/**
 * Whether the session, or task proposal, `workId` holds what an update says:
 * it was started for one, was told of one, was opened by a turn that was, or
 * goes on from a session that does. `told` narrows what counts as told, of a
 * row `r` of `agent_work_reads`.
 */
const holdsUpdate = (workId: SQL, told: SQL): SQL => sql`(
  WITH RECURSIVE line(id) AS (
    SELECT ${workId}
    UNION
    SELECT past.id FROM line CROSS JOIN LATERAL (
      SELECT f.forked_from_session_id AS id FROM ${sessions} f
      WHERE f.id = line.id AND f.forked_from_session_id IS NOT NULL
      UNION ALL
      SELECT c.from_session_id FROM ${sessionCarriedTurns} c
      WHERE c.session_id = line.id
      UNION ALL
      SELECT run.session_id FROM task_proposals p
      JOIN routine_runs run ON run.id = p.routine_run_id
      WHERE p.id = line.id AND run.session_id IS NOT NULL
    ) past
  )
  SELECT EXISTS (SELECT 1 FROM line
      JOIN ${packageUpdateSessions} u ON u.session_id = line.id)
    OR EXISTS (SELECT 1 FROM line
      JOIN agent_work_reads r ON r.session_id = line.id
      WHERE ${readOfUpdate(sql`r`)} AND ${told})
    OR EXISTS (SELECT 1 FROM line CROSS JOIN LATERAL (
        SELECT ts.turn_id FROM conversation_turn_sessions ts
        WHERE ts.session_id = line.id
        UNION ALL
        SELECT p.turn_id FROM task_proposals p
        WHERE p.id = line.id AND p.turn_id IS NOT NULL
      ) opened
      CROSS JOIN LATERAL (${updatesToldTurn(sql`opened.turn_id`)}) r
      WHERE ${told}))`;

/** Whether it holds more of one than that there is one and how it stands. */
export const holdsUpdateWords = (workId: SQL): SQL =>
  holdsUpdate(workId, sql`r.told_words`);

/**
 * Whether what is told of the work `workId`, a session or a task proposal,
 * closes to guests whoever is told: it holds an update's words, and is no
 * session they may see.
 */
export const updateWorkClosedToGuests = (workId: SQL): SQL => sql`(
  NOT EXISTS (SELECT 1 FROM ${sessions} seen
    WHERE seen.id = ${workId} AND NOT seen.closed_to_guests)
  AND ${holdsUpdate(workId, sql`true`)})`;

/** `holdsUpdateWords` of one session. */
export async function goesOnFromUpdate(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ found: boolean }>(
    await db.execute(
      sql`SELECT ${holdsUpdateWords(sql`${sessionId}::uuid`)} AS found`,
    ),
  );
  return row?.found === true;
}
