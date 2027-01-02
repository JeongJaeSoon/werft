import type {
  RoutineSchedule,
  RoutineScheduleInput,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import { nextRunAt, readRoutineSchedule } from "./routine-schedule.ts";

// What a request says of when a routine runs, refused in the words the API
// gives.

export const badRequest = (reason: string, message: string) =>
  new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reason,
  });

/** Of a person's routine whose state takes no such change. */
export const STATE_REFUSED =
  "The routine is a draft not started yet, or its one run is past";

export function scheduleOf(
  input: RoutineScheduleInput,
  rawTimeZone: string,
): { schedule: RoutineSchedule; timeZone: RoutineTimeZone } {
  const read = readRoutineSchedule(input, rawTimeZone);
  if (!("problem" in read)) return read;
  switch (read.problem) {
    case "bad_time_zone":
      throw badRequest(read.problem, "The time zone is not one known here");
    case "bad_date":
      throw badRequest(read.problem, "The date is not a day of the calendar");
    default:
      throw badRequest(read.problem, "The schedule can never run as written");
  }
}

export const NOT_LOOK_AROUND = () =>
  badRequest(
    "sources_not_look_around",
    "Only a look-around routine watches places",
  );

/** When it next runs, epoch ms; refused when no run is left. */
export function nextRunOf(
  { schedule, timeZone }: ReturnType<typeof scheduleOf>,
  now: number,
): number {
  const next = nextRunAt(schedule, timeZone, now);
  if (next === null) {
    throw badRequest("no_run_left", "The schedule's one run is past");
  }
  return next;
}
