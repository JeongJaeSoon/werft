import type { RoutineDigestPlace } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";

// The outbox rows that hold a routine run's words and name no session: the
// digest of a channel's day, and the line about work a run left undone.

const CONTINUE = "routine-continue:";
const DIGEST = "routine-digest:";

/** One line per run that left work undone, under its answer. */
export const routineContinueKey = (runId: string) => `${CONTINUE}${runId}`;

/** One digest a channel and day, `YYYY-MM-DD` where its hours end. */
export const routineDigestKey = (
  place: Pick<RoutineDigestPlace, "agentId" | "installationId" | "channelId">,
  day: string,
) =>
  `${DIGEST}${place.agentId}:${place.installationId}:${place.channelId}:${day}`;

/**
 * The keys of the rows that may hold words of the session's runs: a digest's
 * hours are a day at most, and it goes up in the routine's channel or in the
 * agent's home there.
 */
export const routineRowKeysOf = (sessionId: string): SQL => sql`(
  WITH runs AS (SELECT rr.id, rr.scheduled_at, r.agent_id, r.installation_id,
      r.channel_id
    FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
    WHERE rr.session_id = ${sessionId}::uuid)
  SELECT ${CONTINUE}::text || runs.id FROM runs
  UNION ALL
  SELECT ${DIGEST}::text || concat_ws(':', runs.agent_id, runs.installation_id,
    place.channel_id, to_char(runs.scheduled_at AT TIME ZONE 'UTC'
      + make_interval(days => day), 'YYYY-MM-DD'))
  FROM runs CROSS JOIN generate_series(-1, 2) day
  CROSS JOIN LATERAL (SELECT runs.channel_id
    UNION SELECT b.external_surface_id FROM surface_bindings b
    WHERE b.agent_id = runs.agent_id AND b.surface = 'slack'
      AND b.installation_id = runs.installation_id) place)`;

/** Whether `row` is a digest that tells of a run an admin hid since. */
export const digestOfHidden = (row: SQL): SQL => sql`(
  starts_with(${row}.dedupe_key, ${DIGEST}) AND EXISTS (
    SELECT 1 FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
    JOIN hidden_sessions hs ON hs.session_id = rr.session_id
    JOIN hidden_conversations hc ON hc.id = hs.hidden_id
    WHERE r.agent_id = ${row}.agent_id AND hc.hidden_at >= ${row}.created_at
      AND rr.scheduled_at > ${row}.created_at - interval '2 days'))`;
