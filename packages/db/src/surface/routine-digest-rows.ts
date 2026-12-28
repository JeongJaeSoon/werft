import type { RoutineDigestPlace } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  channelKindOf,
  codeChannelOpenTo,
  readScope,
} from "../access-control/index.ts";
import { sessionCleanedUp, sessionHiddenByAdmin } from "../sessions/index.ts";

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

/** The kind of `routine`'s channel now, null when none is known. */
const kindOfChannel = (routine: SQL): SQL => sql`(
  SELECT ${channelKindOf(sql.raw("made_in"))} FROM (
    SELECT ${routine}.workspace_id, ri.team_id, ${routine}.channel_id
    FROM slack_installations ri
    WHERE ri.id = ${routine}.installation_id) made_in)`;

/**
 * Whether not everyone in `channelId` may open `session`, the `sessions` row
 * of a run of `routine`, all null for a run without one: any narrower scope
 * than the channel's own, a run told outside a channel that is not known to be
 * public (as `behindPrivateChannel`), one that moved to a private code channel,
 * or a hidden one.
 */
export const keptFromChannel = (
  session: SQL,
  routine: SQL,
  channelId: SQL,
): SQL => sql`(${readScope(session)} NOT IN ('workspace', 'private_channel')
  OR (${channelId} <> ${routine}.channel_id
    AND (${readScope(session)} = 'private_channel'
      OR ${kindOfChannel(routine)} IS DISTINCT FROM 'public_channel'))
  OR NOT ${codeChannelOpenTo(sql`${session}.id`, [])}
  OR ${sessionCleanedUp(sql`${session}.id`)})`;

/** Whether `row` tells of a run of routine `r`, of session `s` if any, that is `so`. */
const tellsOfRun = (row: SQL, so: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
  LEFT JOIN sessions s ON s.id = rr.session_id
  WHERE rr.id = ANY(ARRAY(
      SELECT jsonb_array_elements_text(${row}.body -> 'run_ids')::uuid
      UNION ALL SELECT (${row}.body ->> 'continue_run_id')::uuid))
    AND ${so})`;

/** Whether `row` tells of a run that is kept from its channel by now. */
export const tellsKeptRun = (row: SQL): SQL =>
  tellsOfRun(
    row,
    keptFromChannel(sql.raw("s"), sql.raw("r"), sql`${row}.channel_id`),
  );

/** Whether `row` tells of a run an admin hid. */
export const tellsHiddenRun = (row: SQL): SQL =>
  tellsOfRun(row, sessionHiddenByAdmin(sql`s.id`));
