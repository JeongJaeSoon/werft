import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { installationConfig } from "../schema.ts";

export const BUDGET_TIME_ZONE_KEY = "budget_time_zone";
/**
 * Written with the zone by the save that changes it, never by an admin:
 * `{previous, applies_from}`, the zone that cut months when the save came
 * and the instant the saved one takes over.
 */
export const BUDGET_TIME_ZONE_CHANGE_KEY = "budget_time_zone_change";

// The zone that cuts the month `at` falls in, beside the saved change. Read
// in the statement that cuts it, so the boundary never waits on a process's
// cached settings.
const zoneAt = (at: SQL) => sql`(SELECT CASE
    WHEN change.value IS NOT NULL
      AND ${at} < (change.value ->> 'applies_from')::timestamptz
      THEN change.value ->> 'previous'
    ELSE coalesce(saved.value #>> '{}', 'UTC') END AS name,
    change.value ->> 'previous' AS previous,
    (change.value ->> 'applies_from')::timestamptz AS applies_from
  FROM (SELECT 1) AS one
  LEFT JOIN ${installationConfig} AS saved
    ON saved.key = ${BUDGET_TIME_ZONE_KEY}
  LEFT JOIN ${installationConfig} AS change
    ON change.key = ${BUDGET_TIME_ZONE_CHANGE_KEY})`;

// `at` is read once, however often the zone and the cut name it.
const atInZone = (at: SQL, select: SQL) =>
  sql`(SELECT ${select}
  FROM (SELECT (${at})::timestamptz AS at) AS clock
  CROSS JOIN LATERAL ${zoneAt(sql`clock.at`)} AS zone
  CROSS JOIN LATERAL (SELECT date_trunc('month', clock.at AT TIME ZONE zone.name) AS first_day) AS cut)`;

/**
 * The 1st of the month `at` falls in, as text: what a budget account row is
 * keyed by. Every place that names a budget month cuts it here.
 */
export const budgetMonthStart = (at: SQL) =>
  atInZone(at, sql`cut.first_day::date::text`) as SQL<string>;

// In the month a change takes over, the saved zone's 1st can lie before the
// change, under the previous zone's cut; that month began at the previous
// zone's 1st of it, which is the change itself when the saved zone lies east
// of the previous one.
const startedUnderPrevious = sql`clock.at >= zone.applies_from
        AND cut.first_day AT TIME ZONE zone.name < zone.applies_from`;

/**
 * The budget month `at` falls in as a FROM item: `start` as
 * budgetMonthStart gives it, and the `time_zone` whose 1st began it.
 */
export const budgetMonthRow = (at: SQL) =>
  atInZone(
    at,
    sql`cut.first_day::date::text AS start, CASE WHEN ${startedUnderPrevious}
      THEN zone.previous ELSE zone.name END AS time_zone`,
  );

/**
 * The first instant of the budget month `at` falls in: the first instant
 * `budgetMonthStart` names that month.
 */
export const budgetMonthStartInstant = (at: SQL) =>
  atInZone(
    at,
    sql`CASE WHEN ${startedUnderPrevious}
      THEN cut.first_day AT TIME ZONE zone.previous
      ELSE cut.first_day AT TIME ZONE zone.name END`,
  );

/**
 * When the budget month `at` falls in gives way to the next, as a FROM item:
 * `starts_at`, the first instant `budgetMonthStart` names the next month, and
 * `time_zone`, the zone whose 1st that is. The zone cutting at `at` names its
 * next 1st; when a change takes over there and the zone it brings reaches
 * that 1st later (west), the month runs on to the later one.
 */
export const budgetNextMonthStart = (at: SQL) =>
  sql`(SELECT CASE WHEN later.at > month_end.at THEN later.at
      ELSE month_end.at END AS starts_at,
    CASE WHEN later.at > month_end.at THEN zone_then.name
      ELSE month_end.zone END AS time_zone
  FROM ${atInZone(
    at,
    sql`cut.first_day + interval '1 month' AS first_day,
      (cut.first_day + interval '1 month') AT TIME ZONE zone.name AS at,
      zone.name AS zone`,
  )} AS month_end
  CROSS JOIN LATERAL ${zoneAt(sql`month_end.at`)} AS zone_then
  CROSS JOIN LATERAL (SELECT month_end.first_day AT TIME ZONE zone_then.name AS at) AS later)`;

/**
 * What a save of a new budget time zone writes beside it, read before it
 * writes: the zone in force now, and the 1st of the next month as that zone
 * counts it. A second save in the same month keeps the first's `previous`,
 * since the zone in force is still that one.
 */
export async function budgetTimeZoneChangeIn(
  tx: Database,
): Promise<{ previous: string; applies_from: string }> {
  const [row] = await tx
    .select({
      previous: sql<string>`now_zone.previous`,
      appliesFrom: sql<string>`to_char(now_zone.applies_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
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

/** The zone whose 1st ends the month under way: the one its refusals lift in. */
export async function budgetTimeZoneNow(tx: Database): Promise<string> {
  const [row] = await tx
    .select({ zone: sql<string>`next_month.time_zone` })
    .from(sql`${budgetNextMonthStart(sql`clock_timestamp()`)} AS next_month`);
  if (!row) throw new Error("clock_timestamp() unreadable");
  return row.zone;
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
): Promise<{ previous: string; applies_from: string } | null> {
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
