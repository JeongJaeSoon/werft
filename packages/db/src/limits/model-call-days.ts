import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  modelCallAddedDays,
  modelCallDayHours,
  modelCallDayPlaces,
  modelCallDaySums,
  modelCalls,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// What a call `c` is added up by. The reads that take a hidden call away
// again use the same words, or what they take is not what was added.

/** The UTC day a call ended on. */
export const CALL_DAY = sql`(c.ended_at AT TIME ZONE 'UTC')::date`;
export const CALL_SLOW = sql`COALESCE(c.duration_ms >= 10000, false)`;
/** The first response, to a tenth of a second. */
export const CALL_DAY_WAIT = sql`(c.first_header_ms + 50) / 100 * 100`;
/** In a session or a conversation: nobody sees a call in neither. */
const PLACED = sql`COALESCE(c.session_id, c.conversation_id) IS NOT NULL`;

/**
 * Never added up, whenever its day is: a call whose end may still be told,
 * and one written an hour after its day or later. What a call's own row says
 * decides it, so no call is on both sides. As model_calls_rest_idx has it.
 */
export const CALL_LEFT_OUT = sql`(c.ended_as = 'unreported'
  OR c.recorded_at >= ((date_trunc('day', c.ended_at AT TIME ZONE 'UTC')
    + interval '25 hours') AT TIME ZONE 'UTC'))`;

/** `calls` in rows of model_call_day_sums, to add (1) or to take away (-1). */
export const callDaySums = (calls: SQL, sign: 1 | -1): SQL => sql`
  SELECT c.workspace_id, ${CALL_DAY} AS day, c.agent_id, c.connection_id,
    c.model, c.kind, c.ended_as,
    CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
    ${CALL_SLOW} AS slow, ${CALL_DAY_WAIT} AS wait_ms,
    ${sql.raw(`${sign}`)} * count(*)::integer AS calls,
    ${sql.raw(`${sign}`)} * sum(c.input_tokens) AS input_tokens,
    ${sql.raw(`${sign}`)} * sum(c.output_tokens) AS output_tokens,
    ${sql.raw(`${sign}`)} * sum(c.cache_creation_input_tokens) AS cache_creation_input_tokens,
    ${sql.raw(`${sign}`)} * sum(c.cache_read_input_tokens) AS cache_read_input_tokens
  FROM ${calls} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10`;

/** `calls` in rows of model_call_day_hours, as above. */
export const callDayHours = (calls: SQL, sign: 1 | -1): SQL => sql`
  SELECT c.workspace_id, ${CALL_DAY} AS day,
    date_trunc('hour', c.ended_at, 'UTC') AS hour, c.connection_id, c.model,
    c.ended_as, ${sql.raw(`${sign}`)} * count(*)::integer AS calls
  FROM ${calls} GROUP BY 1, 2, 3, 4, 5, 6`;

/** A day's calls that are added up. By workspace, as their index is. */
const addedOf = (day: string) => sql`(SELECT * FROM ${modelCalls} c
  WHERE c.workspace_id IN (SELECT ${workspaces.id} FROM ${workspaces})
    AND c.ended_at >= ${day}::date::timestamp AT TIME ZONE 'UTC'
    AND c.ended_at < (${day}::date + 1)::timestamp AT TIME ZONE 'UTC'
    AND ${PLACED} AND NOT ${CALL_LEFT_OUT}) c`;

/** Writes a day's three tables and its own row, of one moment, all or none. */
const write = (db: Database, day: string, { anew }: { anew: boolean }) =>
  db.transaction(
    async (tx) => {
      const calls = addedOf(day);
      if (anew) {
        for (const table of [
          modelCallAddedDays,
          modelCallDayPlaces,
          modelCallDaySums,
          modelCallDayHours,
        ]) {
          await tx.execute(sql`DELETE FROM ${table} WHERE day = ${day}::date`);
        }
      }
      await tx.execute(sql`INSERT INTO ${modelCallAddedDays} (day, calls)
        SELECT ${day}::date, count(*) FROM ${calls}`);
      await tx.execute(sql`INSERT INTO ${modelCallDayPlaces}
          (workspace_id, day, session_id, conversation_id, calls)
        SELECT c.workspace_id, ${CALL_DAY}, c.session_id, c.conversation_id, count(*)
        FROM ${calls} GROUP BY 1, 2, 3, 4 ORDER BY 1`);
      await tx.execute(sql`INSERT INTO ${modelCallDaySums}
          (workspace_id, day, agent_id, connection_id, model, kind, ended_as,
           http_status, slow, wait_ms, calls, input_tokens, output_tokens,
           cache_creation_input_tokens, cache_read_input_tokens)
        ${callDaySums(calls, 1)} ORDER BY 1`);
      await tx.execute(sql`INSERT INTO ${modelCallDayHours}
          (workspace_id, day, hour, connection_id, model, ended_as, calls)
        ${callDayHours(calls, 1)} ORDER BY 1`);
    },
    { isolationLevel: "repeatable read" },
  );

/**
 * Adds up the calls of each day (UTC) once two hours past its end, the newest
 * first, until `budgetMs` is spent; every day since the first call is in turn.
 * A day an earlier pass added is counted again once, for a call whose write
 * was still under way then, and written anew when the count is another.
 */
export async function addUpModelCallDays(
  db: Database,
  { budgetMs }: { budgetMs: number },
): Promise<{ added: number; rewritten: number }> {
  const until = performance.now() + budgetMs;
  const told = { added: 0, rewritten: 0 };
  const unchecked = rowsOf<{ day: string; calls: number }>(
    await db.execute(sql`SELECT day::text AS day, calls
      FROM ${modelCallAddedDays} WHERE NOT checked ORDER BY 1 DESC`),
  );
  for (const { day, calls } of unchecked) {
    if (performance.now() >= until) return told;
    const [now] = rowsOf<{ calls: number }>(
      await db.execute(
        sql`SELECT count(*)::integer AS calls FROM ${addedOf(day)}`,
      ),
    );
    if (now?.calls === calls) {
      await db.execute(sql`UPDATE ${modelCallAddedDays} SET checked = true
        WHERE day = ${day}::date AND calls = ${calls}`);
    } else {
      await write(db, day, { anew: true });
      told.rewritten += 1;
    }
  }
  const due = rowsOf<{ day: string }>(
    await db.execute(sql`SELECT due.day::date::text AS day FROM generate_series(
        (SELECT min((first.ended_at AT TIME ZONE 'UTC')::date)
          FROM ${workspaces} CROSS JOIN LATERAL (
            SELECT c.ended_at FROM ${modelCalls} c
            WHERE c.workspace_id = ${workspaces.id} ORDER BY c.ended_at LIMIT 1
          ) first),
        ((clock_timestamp() - interval '2 hours') AT TIME ZONE 'UTC')::date - 1,
        interval '1 day'
      ) due(day)
      WHERE NOT EXISTS (SELECT 1 FROM ${modelCallAddedDays} added
        WHERE added.day = due.day::date)
      ORDER BY 1 DESC`),
  );
  for (const { day } of due) {
    if (performance.now() >= until) break;
    await write(db, day, { anew: false });
    told.added += 1;
  }
  return told;
}
