import type { BudgetTimeZoneChange } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";

export const BUDGET_TIME_ZONE_KEY = "budget_time_zone";
/**
 * Written with the zone by the save that changes it, never by an admin:
 * `{previous, applies_from}`, the zone that cut months when the save came
 * and the instant the saved one takes over. The latest change only, as an
 * API older than the history below writes it too.
 */
export const BUDGET_TIME_ZONE_CHANGE_KEY = "budget_time_zone_change";
/**
 * Every change saved, oldest first, in the shape of the latest: months are
 * cut by each one's `previous` until its `applies_from`, and by the saved
 * zone after the last.
 */
export const BUDGET_TIME_ZONE_CHANGES_KEY = "budget_time_zone_changes";

// The history and the latest change, one row per `applies_from`: a save by
// an older API overwrites the latest alone, which the history lacks then.
// Two rows at one `applies_from` name the same zone, the one in force when
// either was saved.
const zoneChanges = sql`(SELECT DISTINCT ON (applies_from) previous, applies_from
  FROM (SELECT entry ->> 'previous' AS previous,
      (entry ->> 'applies_from')::timestamptz AS applies_from
    FROM ${installationConfig} AS history
    CROSS JOIN LATERAL jsonb_array_elements(history.value) AS entry
    WHERE history.key = ${BUDGET_TIME_ZONE_CHANGES_KEY}
    UNION ALL
    SELECT latest.value ->> 'previous',
      (latest.value ->> 'applies_from')::timestamptz
    FROM ${installationConfig} AS latest
    WHERE latest.key = ${BUDGET_TIME_ZONE_CHANGE_KEY}) AS each_change
  ORDER BY applies_from)`;

const savedZone = sql`coalesce((SELECT saved.value #>> '{}'
    FROM ${installationConfig} AS saved
    WHERE saved.key = ${BUDGET_TIME_ZONE_KEY}), 'UTC')`;

// The zone that cuts the month `at` falls in: the `previous` of the first
// change still ahead of it, else the saved zone. Read in the statement that
// cuts it, so the boundary never waits on a process's cached settings.
const zoneAt = (at: SQL) => sql`coalesce((SELECT change.previous
    FROM ${zoneChanges} AS change
    WHERE ${at} < change.applies_from
    ORDER BY change.applies_from LIMIT 1), ${savedZone})`;

// `at` is read once, however often the zone and the cut name it.
const atInZone = (at: SQL, select: SQL) =>
  sql`(SELECT ${select}
  FROM (SELECT (${at})::timestamptz AS at) AS clock
  CROSS JOIN LATERAL (SELECT ${zoneAt(sql`clock.at`)} AS name) AS zone
  CROSS JOIN LATERAL (SELECT date_trunc('month', clock.at AT TIME ZONE zone.name) AS first_day) AS cut)`;

// Each stretch one zone cut months over: from the change before (open for
// the first) until its change, and the saved zone's from the last change on.
const zoneSpans = sql`(SELECT coalesce(change.previous, ${savedZone}) AS name,
    lag(change.applies_from) OVER (ORDER BY change.applies_from NULLS LAST) AS since,
    change.applies_from AS until
  FROM (SELECT previous, applies_from FROM ${zoneChanges} AS each_change
    UNION ALL SELECT NULL, NULL) AS change)`;

const isoText = (at: SQL) =>
  sql<string>`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * The 1st of the month `at` falls in, as text: what a budget account row is
 * keyed by. Every place that names a budget month cuts it here.
 */
export const budgetMonthStart = (at: SQL) =>
  atInZone(at, sql`cut.first_day::date::text`) as SQL<string>;

/**
 * The first instant of the budget month `at` falls in: the earliest instant
 * `budgetMonthStart` names that month. Around a change the month can begin
 * under an earlier zone's cut, so each zone's stretch gives the part of the
 * month it cut, and the earliest of those begins it.
 */
export const budgetMonthStartInstant = (at: SQL) =>
  atInZone(
    at,
    sql`(SELECT min(greatest(span.since, cut.first_day AT TIME ZONE span.name))
      FROM ${zoneSpans} AS span
      WHERE greatest(span.since, cut.first_day AT TIME ZONE span.name)
        < least(span.until, (cut.first_day + interval '1 month') AT TIME ZONE span.name))`,
  );

// The zone in force now, and the 1st of the next month as that zone counts
// it. A second save in the same month keeps the first's `previous`, since
// the zone in force is still that one.
async function budgetTimeZoneChangeIn(
  tx: Database,
): Promise<BudgetTimeZoneChange> {
  const [row] = await tx
    .select({
      previous: sql<string>`now_zone.previous`,
      appliesFrom: isoText(sql`now_zone.applies_from`),
    })
    .from(
      sql`${atInZone(
        sql`clock_timestamp()`,
        sql`zone.name AS previous, (cut.first_day + interval '1 month') AT TIME ZONE zone.name AS applies_from`,
      )} AS now_zone`,
    );
  if (!row) throw new Error("clock_timestamp() unreadable");
  return { previous: row.previous, applies_from: row.appliesFrom };
}

/**
 * What a save of a new budget time zone writes beside it, before it writes
 * the zone: the change it makes, as the latest and at the end of the
 * history. Changes already in force stay as they are, so no instant they cut
 * moves to another month; one still waiting is the one this save replaces.
 */
export async function recordBudgetTimeZoneChangeIn(
  tx: Database,
): Promise<void> {
  const change = await budgetTimeZoneChangeIn(tx);
  const [row] = await tx
    .select({
      past: sql<BudgetTimeZoneChange[]>`coalesce(jsonb_agg(jsonb_build_object(
          'previous', change.previous,
          'applies_from', ${isoText(sql`change.applies_from`)})
        ORDER BY change.applies_from), '[]'::jsonb)`,
    })
    .from(sql`${zoneChanges} AS change`)
    .where(sql`change.applies_from <= clock_timestamp()`);
  for (const [key, value] of [
    [BUDGET_TIME_ZONE_CHANGES_KEY, [...(row?.past ?? []), change]],
    [BUDGET_TIME_ZONE_CHANGE_KEY, change],
  ] as const) {
    await tx
      .insert(installationConfig)
      .values({ key, value })
      .onConflictDoUpdate({
        target: installationConfig.key,
        set: { value, updatedAt: DB_NOW },
      });
  }
}

/** Whether the database can cut months in the zone. */
export async function databaseKnowsTimeZone(
  tx: Database,
  name: string,
): Promise<boolean> {
  const [row] = await tx
    .select({
      known: sql<boolean>`EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${name})`,
    })
    .from(sql`(SELECT 1) AS one`);
  return row?.known === true;
}

/**
 * The saved change while it waits: its `applies_from` is still ahead and it
 * names a zone other than the saved one. Null otherwise.
 */
export async function pendingBudgetTimeZoneChange(
  db: Database,
): Promise<BudgetTimeZoneChange | null> {
  const [row] = await db
    .select({
      previous: sql<string>`change.value ->> 'previous'`,
      appliesFrom: sql<string>`change.value ->> 'applies_from'`,
    })
    .from(sql`${installationConfig} AS change`)
    .leftJoin(
      sql`${installationConfig} AS saved`,
      sql`saved.key = ${BUDGET_TIME_ZONE_KEY}`,
    )
    .where(
      sql`change.key = ${BUDGET_TIME_ZONE_CHANGE_KEY}
        AND (change.value ->> 'applies_from')::timestamptz > clock_timestamp()
        AND change.value ->> 'previous' IS DISTINCT FROM coalesce(saved.value #>> '{}', 'UTC')`,
    );
  return row ? { previous: row.previous, applies_from: row.appliesFrom } : null;
}
