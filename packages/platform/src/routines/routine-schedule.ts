import type {
  RoutineLocalDate,
  RoutineLocalTime,
  RoutineSchedule,
  RoutineScheduleInput,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import {
  instantOf,
  type LocalDateTime,
  localDateTimeAt,
  resolvedTimeZone,
} from "./zoned-time.ts";

// A routine's schedule: its words and when it next runs. Pure; times are
// epoch ms.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function routineScheduleText(schedule: RoutineSchedule): string {
  switch (schedule.kind) {
    case "once":
      return `Once on ${schedule.date} at ${schedule.time}`;
    case "daily":
      return `Daily at ${schedule.time}`;
    case "weekdays":
      return `Weekdays at ${schedule.time}`;
    case "weekly":
      return `Weekly on ${[...schedule.days]
        .sort((a, b) => a - b)
        .map((day) => WEEKDAYS[day])
        .join(", ")} at ${schedule.time}`;
    case "monthly":
      return `Monthly on day ${schedule.day} at ${schedule.time}`;
    case "every_hours":
      return `Repeats every ${schedule.hours} h starting ${schedule.date} at ${schedule.time}`;
  }
}

export function parseRoutineTimeZone(value: string): RoutineTimeZone | null {
  return resolvedTimeZone(value) as RoutineTimeZone | null;
}

export function parseRoutineLocalDate(value: string): RoutineLocalDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return null;
  const [year, month, day] = match.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  if (year < 1000 || month < 1 || month > 12) return null;
  return day >= 1 && day <= daysInMonth(year, month)
    ? (value as RoutineLocalDate)
    : null;
}

export function parseRoutineLocalTime(value: string): RoutineLocalTime | null {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    ? (value as RoutineLocalTime)
    : null;
}

export type RoutineScheduleProblem = "no_days" | "bad_day" | "bad_hours";

/**
 * A schedule as written, read: its zone known here, its date a day of the
 * calendar, and able to run; else why not.
 */
export function readRoutineSchedule(
  input: RoutineScheduleInput,
  rawTimeZone: string,
):
  | { schedule: RoutineSchedule; timeZone: RoutineTimeZone }
  | { problem: "bad_time_zone" | "bad_date" | RoutineScheduleProblem } {
  const timeZone = parseRoutineTimeZone(rawTimeZone);
  if (timeZone === null) return { problem: "bad_time_zone" };
  const time = parseRoutineLocalTime(input.time);
  const date = "date" in input ? parseRoutineLocalDate(input.date) : undefined;
  if (time === null || date === null) return { problem: "bad_date" };
  const schedule = {
    ...input,
    time,
    ...(date === undefined ? {} : { date }),
  } as RoutineSchedule;
  const problem = routineScheduleProblem(schedule);
  return problem === null ? { schedule, timeZone } : { problem };
}

/** Why the schedule can never run as written, or null. */
export function routineScheduleProblem(
  schedule: RoutineSchedule,
): RoutineScheduleProblem | null {
  switch (schedule.kind) {
    case "weekly":
      if (schedule.days.length === 0) return "no_days";
      return schedule.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        ? null
        : "bad_day";
    case "monthly":
      return Number.isInteger(schedule.day) &&
        schedule.day >= 1 &&
        schedule.day <= 31
        ? null
        : "bad_day";
    case "every_hours":
      return Number.isSafeInteger(schedule.hours) && schedule.hours >= 1
        ? null
        : "bad_hours";
    default:
      return null;
  }
}

/**
 * The schedule's first run strictly after `afterMs`, or null when none is
 * left (a `once` already past).
 */
export function nextRunAt(
  schedule: RoutineSchedule,
  timeZone: RoutineTimeZone,
  afterMs: number,
): number | null {
  const problem = routineScheduleProblem(schedule);
  if (problem !== null) throw new Error(`routine schedule: ${problem}`);
  const time = clockOf(schedule.time);
  if (schedule.kind === "once" || schedule.kind === "every_hours") {
    const first = instantOf(timeZone, { ...dateOf(schedule.date), ...time });
    if (first > afterMs) return first;
    if (schedule.kind === "once") return null;
    const step = schedule.hours * HOUR_MS;
    return first + (Math.floor((afterMs - first) / step) + 1) * step;
  }
  const start = localDateTimeAt(timeZone, afterMs);
  // Every valid calendar schedule meets a matching day within 31 days.
  for (let offset = 0; offset <= 31; offset++) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day));
    date.setUTCDate(date.getUTCDate() + offset);
    const day = {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
    };
    if (!runsOn(schedule, day, date.getUTCDay())) continue;
    const at = instantOf(timeZone, { ...day, ...time });
    if (at > afterMs) return at;
  }
  throw new Error("routine schedule: no run within 31 days");
}

/**
 * How many runs come after `nowMs` and no later than 24 elapsed hours from
 * it. Shown as a count only, so a daily routine near a daylight saving change
 * may show 0 or 2.
 */
export function runsWithinDay(
  schedule: RoutineSchedule,
  timeZone: RoutineTimeZone,
  nowMs: number,
): number {
  const end = nowMs + DAY_MS;
  let count = 0;
  for (
    let at = nextRunAt(schedule, timeZone, nowMs);
    at !== null && at <= end;
    at = nextRunAt(schedule, timeZone, at)
  ) {
    count++;
  }
  return count;
}

/**
 * An agent's routines that are on, and their runs due within the next 24
 * hours: shown where a routine is made, never a refusal. A schedule that can
 * never run is counted on but adds no run.
 */
export function routineCounts(
  routines: readonly {
    state: string;
    schedule: RoutineSchedule;
    timeZone: RoutineTimeZone;
  }[],
  nowMs: number,
): { on: number; runsWithinDay: number } {
  const on = routines.filter((routine) => routine.state === "on");
  let runs = 0;
  for (const routine of on) {
    if (routineScheduleProblem(routine.schedule) !== null) continue;
    runs += runsWithinDay(routine.schedule, routine.timeZone, nowMs);
  }
  return { on: on.length, runsWithinDay: runs };
}

type CalendarDay = Pick<LocalDateTime, "year" | "month" | "day">;

function runsOn(
  schedule: Exclude<RoutineSchedule, { kind: "once" | "every_hours" }>,
  day: CalendarDay,
  weekday: number,
): boolean {
  switch (schedule.kind) {
    case "daily":
      return true;
    case "weekdays":
      return weekday >= 1 && weekday <= 5;
    case "weekly":
      return schedule.days.some((d) => d === weekday);
    case "monthly":
      return (
        day.day === Math.min(schedule.day, daysInMonth(day.year, day.month))
      );
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dateOf(date: RoutineLocalDate): CalendarDay {
  const [year, month, day] = date.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  return { year, month, day };
}

function clockOf(
  time: RoutineLocalTime,
): Pick<LocalDateTime, "hour" | "minute"> {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return { hour, minute };
}
