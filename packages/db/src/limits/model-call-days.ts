import { type SQL, sql } from "drizzle-orm";
import { placeMostlySeen } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  modelCallAddedDays,
  modelCallArchives,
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

/** The eight columns a row of model_call_day_sums is of, in a workspace. */
export const CALL_SUMMED_BY = sql`${CALL_DAY} AS day, c.agent_id,
  c.connection_id, c.model, c.kind, c.ended_as,
  CASE WHEN c.ended_as = 'error' THEN c.http_status END AS http_status,
  ${CALL_SLOW} AS slow`;
export const CALL_HOUR = sql`date_trunc('hour', c.ended_at, 'UTC')`;

/** A day's calls that are added up. By workspace, as their index is. */
const addedOf = (day: string) => sql`(SELECT * FROM ${modelCalls} c
  WHERE c.workspace_id IN (SELECT ${workspaces.id} FROM ${workspaces})
    AND c.ended_at >= ${day}::date::timestamp AT TIME ZONE 'UTC'
    AND c.ended_at < (${day}::date + 1)::timestamp AT TIME ZONE 'UTC'
    AND ${PLACED} AND NOT ${CALL_LEFT_OUT}) c`;

const waitsOf = (what: SQL) => sql`COALESCE(array_agg(${what} ORDER BY wait_ms)
  FILTER (WHERE wait_ms IS NOT NULL), '{}')`;

/** Writes a day's three tables and its own row, of one moment, all or none. */
const write = (db: Database, day: string, { anew }: { anew: boolean }) =>
  db.transaction(
    async (tx) => {
      const calls = addedOf(day);
      if (anew) {
        const ofDay = sql`day = ${day}::date`;
        await tx.delete(modelCallAddedDays).where(ofDay);
        await tx.delete(modelCallDayPlaces).where(ofDay);
        await tx.delete(modelCallDaySums).where(ofDay);
        await tx.delete(modelCallDayHours).where(ofDay);
      }
      await tx.execute(sql`INSERT INTO ${modelCallAddedDays} (day, calls)
        SELECT ${day}::date, count(*) FROM ${calls}`);
      await tx.execute(sql`INSERT INTO ${modelCallDayPlaces}
          (workspace_id, day, open, session_id, conversation_id, calls)
        SELECT workspace_id, day,
          ${placeMostlySeen(sql`asked.session_id`, sql`asked.conversation_id`)},
          session_id, conversation_id, calls
        FROM (SELECT c.workspace_id, ${CALL_DAY} AS day, c.session_id,
            c.conversation_id, count(*) AS calls
          FROM ${calls} GROUP BY 1, 2, 3, 4) asked ORDER BY 1, 3`);
      // Asked of the places just written, and not joined with them: taken for
      // a few, they would each be gone through for every call.
      const open = sql`(c.workspace_id, COALESCE(c.session_id, c.conversation_id))
        IN (SELECT workspace_id, COALESCE(session_id, conversation_id)
          FROM ${modelCallDayPlaces} WHERE day = ${day}::date AND open)`;
      await tx.execute(sql`INSERT INTO ${modelCallDaySums}
          (workspace_id, open, day, agent_id, connection_id, model, kind,
           ended_as, http_status, slow, waits_ms, waits_calls, calls,
           input_tokens, output_tokens, cache_creation_input_tokens,
           cache_read_input_tokens)
        SELECT workspace_id, open, day, agent_id, connection_id, model, kind,
          ended_as, http_status, slow, ${waitsOf(sql`wait_ms`)},
          ${waitsOf(sql`calls`)}, sum(calls), sum(input), sum(output),
          sum(created), sum(read)
        FROM (SELECT c.workspace_id, ${open} AS open, ${CALL_SUMMED_BY},
            ${CALL_DAY_WAIT} AS wait_ms,
            count(*)::integer AS calls, sum(c.input_tokens) AS input,
            sum(c.output_tokens) AS output,
            sum(c.cache_creation_input_tokens) AS created,
            sum(c.cache_read_input_tokens) AS read
          FROM ${calls} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11) by_wait
        GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 ORDER BY 1, 2`);
      await tx.execute(sql`INSERT INTO ${modelCallDayHours}
          (workspace_id, open, day, hour, connection_id, model, ended_as, calls)
        SELECT c.workspace_id, ${open}, ${CALL_DAY}, ${CALL_HOUR},
          c.connection_id, c.model, c.ended_as, count(*)
        FROM ${calls} GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY 1, 2`);
    },
    { isolationLevel: "repeatable read" },
  );

/**
 * Adds up the calls of each day (UTC) once two hours past its end, the newest
 * first, until `budgetMs` is spent; every day since the first call is in turn.
 * A day an earlier pass added is counted again once, for a call whose write
 * was still under way then, and written anew when the count is another. A day
 * that fails holds up none of the others: they are done first, and it is
 * thrown at the end.
 */
export async function addUpModelCallDays(
  db: Database,
  { budgetMs }: { budgetMs: number },
): Promise<{ added: number; rewritten: number }> {
  const until = performance.now() + budgetMs;
  const told = { added: 0, rewritten: 0 };
  const failures: unknown[] = [];
  const inTurn = async <Day>(
    days: readonly Day[],
    work: (day: Day) => Promise<void>,
  ) => {
    for (const day of days) {
      if (performance.now() >= until) return;
      await work(day).catch((error: unknown) => failures.push(error));
    }
  };
  const unchecked = rowsOf<{ day: string; calls: number }>(
    await db.execute(sql`SELECT day::text AS day, calls
      FROM ${modelCallAddedDays} WHERE NOT checked ORDER BY 1 DESC`),
  );
  await inTurn(unchecked, async ({ day, calls }) => {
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
  });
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
        -- What is left of a day partly moved would be told as all of it.
        AND NOT EXISTS (SELECT 1 FROM ${modelCallArchives} moved
          WHERE moved.day = due.day::date)
      ORDER BY 1 DESC`),
  );
  await inTurn(due, async ({ day }) => {
    await write(db, day, { anew: false });
    told.added += 1;
  });
  if (failures.length > 0) throw failures[0];
  return told;
}
