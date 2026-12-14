import type { z } from "zod";

// A routine runs an agent's task on a schedule, in a time zone; each time it
// runs is one run. Types only: a value here would ride in every contracts
// bundle before anything reads it.

/** An IANA time zone name the runtime knows, such as `Asia/Seoul`. */
export type RoutineTimeZone = string & z.$brand<"RoutineTimeZone">;
/** A calendar date in the routine's time zone: `YYYY-MM-DD`. */
export type RoutineLocalDate = string & z.$brand<"RoutineLocalDate">;
/** A wall-clock time in the routine's time zone: `HH:MM`, 24-hour. */
export type RoutineLocalTime = string & z.$brand<"RoutineLocalTime">;

/** 0 is Sunday, 6 is Saturday. */
export type RoutineWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Why a scheduled time did not run through: the run before it is still open,
 * the server was down when it came (or too late to run it), or the run failed,
 * either while opening or after it opened.
 */
export type RoutineSkipReason = "previous_run_open" | "server_down" | "failed";

/**
 * What a press on a run's [Pause] came to: the routine paused, or why not
 * (it was paused or deleted already, the presser may not pause it, or it
 * cannot pause now).
 */
export type RoutinePauseResult =
  | "paused"
  | "already_paused"
  | "deleted"
  | "refused"
  | "unavailable";

/**
 * When a routine runs, read in its time zone. `monthly` on a day a month
 * lacks runs on that month's last day. `every_hours` counts elapsed hours from
 * its first run, so its wall-clock time moves when the zone's offset does.
 */
export type RoutineSchedule =
  | { kind: "once"; date: RoutineLocalDate; time: RoutineLocalTime }
  | { kind: "daily"; time: RoutineLocalTime }
  | { kind: "weekdays"; time: RoutineLocalTime }
  | {
      kind: "weekly";
      days: readonly RoutineWeekday[];
      time: RoutineLocalTime;
    }
  | { kind: "monthly"; day: number; time: RoutineLocalTime }
  | {
      kind: "every_hours";
      hours: number;
      date: RoutineLocalDate;
      time: RoutineLocalTime;
    };
