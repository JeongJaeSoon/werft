import type { RoutineDigestPlace } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { channelKindOf, openToChannel } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessionCleanedUp, sessionHiddenByAdmin } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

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
 * The ids of the rows that tell of the session's runs, whatever their channel
 * and day. A digest is of the install its routines are of, which never changes.
 */
export async function routineRowsOf(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  const runs = rowsOf<{ id: string; installation_id: string }>(
    await db.execute(sql`
      SELECT rr.id, r.installation_id
      FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
      WHERE rr.session_id = ${sessionId}::uuid`),
  );
  if (runs.length === 0) return [];
  const ids = `{${runs.map(({ id }) => id).join(",")}}`;
  const installations = `{${[...new Set(runs.map((run) => run.installation_id))].join(",")}}`;
  const lines = `{${runs.map(({ id }) => routineContinueKey(id)).join(",")}}`;
  return rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT id FROM slack_outbox WHERE dedupe_key = ANY(${lines}::text[])
      UNION ALL
      SELECT id FROM slack_outbox
      WHERE installation_id = ANY(${installations}::uuid[])
        AND kind = 'routine_notice' AND dedupe_key LIKE ${`${DIGEST}%`}
        AND body -> 'run_ids' ?| ${ids}::text[]`),
  ).map(({ id }) => id);
}

/** The kind of `routine`'s channel now, null when none is known. */
const kindOfChannel = (routine: SQL): SQL => sql`(
  SELECT ${channelKindOf(sql.raw("made_in"))} FROM (
    SELECT ${routine}.workspace_id, ri.team_id, ${routine}.channel_id
    FROM slack_installations ri
    WHERE ri.id = ${routine}.installation_id) made_in)`;

/**
 * Whether a run of `routine` is not for everyone in the channel of `place`, a
 * row as `openToChannel` takes: that is asked of `session`, the run's
 * `sessions` row, which may not be cleaned up either. All of it is null for a
 * run without one, told outside its routine's channel only while that is known
 * to be public.
 */
export const keptFromChannel = (
  db: Database,
  session: SQL,
  routine: SQL,
  place: SQL,
): SQL => sql`(CASE WHEN ${session}.id IS NULL
  THEN ${place}.channel_id <> ${routine}.channel_id
    AND ${kindOfChannel(routine)} IS DISTINCT FROM 'public_channel'
  ELSE ${sessionCleanedUp(sql`${session}.id`)} OR NOT EXISTS (
    SELECT 1 FROM sessions WHERE sessions.id = ${session}.id
      AND ${openToChannel(db, place, { ownOfAnyAgent: true })}) END)`;

/**
 * Whether a message `session` rests on was deleted since the words of `row`
 * were read, which is a moment before the row was written.
 */
const sourceDeletedSince = (row: SQL, session: SQL): SQL =>
  sql`coalesce(${session}.source_deleted_at > ${row}.created_at - interval '1 minute', false)`;

/** Whether `row` tells of a run of routine `r`, of session `s` if any, that is `so`. */
const tellsOfRun = (row: SQL, so: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
  LEFT JOIN sessions s ON s.id = rr.session_id
  WHERE rr.id = ANY(ARRAY(
      SELECT jsonb_array_elements_text(${row}.body -> 'run_ids')::uuid
      UNION ALL SELECT (${row}.body ->> 'continue_run_id')::uuid))
    AND ${so})`;

/**
 * Whether `row` tells of a run that is kept from its channel by now, or holds
 * words that may rest on a message deleted since.
 */
export const tellsKeptRun = (db: Database, row: SQL): SQL =>
  tellsOfRun(
    row,
    sql`(${keptFromChannel(db, sql.raw("s"), sql.raw("r"), row)}
      OR ${sourceDeletedSince(row, sql.raw("s"))})`,
  );

/** Whether `row` tells of a run an owner hid. */
export const tellsHiddenRun = (row: SQL): SQL =>
  tellsOfRun(row, sessionHiddenByAdmin(sql`s.id`));
