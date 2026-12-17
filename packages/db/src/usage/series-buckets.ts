import type { UsageSeriesUnit } from "@werft-ai/contracts";
import { type AnyColumn, type SQL, sql } from "drizzle-orm";

const STEP: Record<UsageSeriesUnit, SQL> = {
  hour: sql`interval '1 hour'`,
  day: sql`interval '1 day'`,
  week: sql`interval '7 days'`,
};

/**
 * A series' buckets over [since, until) in UTC wall-clock time (timestamp
 * without time zone), so neither a DST jump nor a half-hour offset of the
 * database session's time zone moves a boundary. Weeks count back from the
 * period's last day: the last ends at until and the first may be shorter.
 *
 * `key(createdAt)` is the start of the bucket a row falls in; `slots` lists
 * every bucket by that start, with its span cut to the period (`since`,
 * `until`), its first UTC day (`date`) and the UTC days it touches (`days`).
 */
export function seriesBuckets(unit: UsageSeriesUnit, since: SQL, until: SQL) {
  const from = sql`(${since} AT TIME ZONE 'UTC')`;
  const to = sql`(${until} AT TIME ZONE 'UTC')`;
  const first = sql`${from}::date`;
  const last = sql`(${to} - interval '1 microsecond')::date`;
  const weekOf = (day: SQL) => sql`(${last} - 6 - (${last} - ${day}) / 7 * 7)`;
  const key = (createdAt: AnyColumn): SQL => {
    const at = sql`(${createdAt} AT TIME ZONE 'UTC')`;
    if (unit === "hour") return sql`date_trunc('hour', ${at})`;
    if (unit === "day") return sql`${at}::date::timestamp`;
    return sql`${weekOf(sql`${at}::date`)}::timestamp`;
  };
  // date + integer: a generate_series over dates steps timestamptz in the
  // session's time zone, and a DST jump at midnight skips a day.
  const starts = {
    hour: sql`SELECT generate_series(date_trunc('hour', ${from}),
      date_trunc('hour', ${to} - interval '1 microsecond'), interval '1 hour') AS start`,
    day: sql`SELECT (${first} + n)::timestamp AS start
      FROM generate_series(0, ${last} - ${first}) n`,
    week: sql`SELECT ${weekOf(sql`${first}`)}::timestamp + 7 * n * interval '1 day' AS start
      FROM generate_series(0, (${last} - ${first}) / 7) n`,
  }[unit];
  const slots = sql`
    SELECT start, to_char(cut_since, 'YYYY-MM-DD') AS date,
           cut_since AT TIME ZONE 'UTC' AS since,
           cut_until AT TIME ZONE 'UTC' AS until,
           (cut_until - interval '1 microsecond')::date - cut_since::date + 1 AS days
    FROM (
      SELECT start, greatest(start, ${from}) AS cut_since,
             least(start + ${STEP[unit]}, ${to}) AS cut_until
      FROM (${starts}) starts
    ) cut`;
  return { key, slots };
}
