// Wall-clock time in an IANA time zone and the instant it names, from the
// runtime's Intl alone. Times are epoch ms.

export type LocalDateTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The zone's wall clock at `ms`, written as if it were UTC, to the second. */
function wallClockMs(timeZone: string, ms: number): number {
  const parts = formatterFor(timeZone).formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

function offsetMs(timeZone: string, ms: number): number {
  return wallClockMs(timeZone, ms) - Math.floor(ms / 1000) * 1000;
}

/**
 * The resolved name when the runtime knows the zone, else null. Offsets such
 * as `+09:00` are refused: a routine keeps a named zone.
 */
export function resolvedTimeZone(name: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(name)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: name,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function localDateTimeAt(timeZone: string, ms: number): LocalDateTime {
  const wall = new Date(wallClockMs(timeZone, ms));
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
    hour: wall.getUTCHours(),
    minute: wall.getUTCMinutes(),
  };
}

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** `at` in the zone, `2027-01-02 08:00 (Asia/Seoul)`; in UTC without one. */
export function zonedTimeText(at: Date, timeZone: string | null): string {
  const zone = resolvedTimeZone(timeZone ?? "") ?? "UTC";
  const { year, month, day, hour, minute } = localDateTimeAt(
    zone,
    at.getTime(),
  );
  return `${year}-${twoDigits(month)}-${twoDigits(day)} ${twoDigits(hour)}:${twoDigits(minute)} (${zone})`;
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * What a turn's engine is told of the time, in the zone its days are counted
 * in; without one in UTC, which its answer then says. The engine tells its
 * model a date of its own, off the UTC clock of the machine it runs on, which
 * this overrules.
 */
export function clockNote(at: Date, timeZone: string | null): string {
  const known = resolvedTimeZone(timeZone ?? "");
  const zone = known ?? "UTC";
  const { year, month, day } = localDateTimeAt(zone, at.getTime());
  const weekday =
    WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  const note = `It is now ${weekday}, ${zonedTimeText(at, zone)}. Go by this for "today", "yesterday", "tomorrow" and every other day or time that names no zone, over any other date you were given: the clock of the machine you run on is in UTC and can be on another day.`;
  return known === null
    ? `${note} The time zone of whoever you answer is not known, and their day can be another one: whenever you answer with a day, a date or a time, say that it is in UTC.`
    : note;
}

/**
 * The instant the zone's clock reads `local`. A wall time the zone skipped
 * (a spring-forward gap) lands as far past it as the gap is long; one it read
 * twice (a fall-back overlap) is the earlier instant. Assumes no zone changes
 * its offset twice within a day and a half.
 */
export function instantOf(timeZone: string, local: LocalDateTime): number {
  const wall = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
  );
  const withOffsetBefore = wall - offsetMs(timeZone, wall - DAY_MS);
  const withOffsetAfter = wall - offsetMs(timeZone, wall + DAY_MS);
  const readsWall = [withOffsetBefore, withOffsetAfter].filter(
    (ms) => wallClockMs(timeZone, ms) === wall,
  );
  return readsWall.length === 0 ? withOffsetBefore : Math.min(...readsWall);
}
