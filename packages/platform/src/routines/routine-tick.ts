import type {
  RoutineSchedule,
  RoutineSkipReason,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import { nextRunAt } from "./routine-schedule.ts";

// What one pass does with a routine whose next scheduled time has come. Pure;
// times are epoch ms.

/** How long a one-time routine waits to look again whether its run may open. */
const ONCE_WAIT_MS = 30_000;

/**
 * One skipped record. `at` is the first scheduled time it covers and `count`
 * how many scheduled times it covers: more than one only for `server_down`.
 */
export type RoutineSkip = {
  at: number;
  reason: RoutineSkipReason;
  count: number;
};

export type RoutineTickInput = {
  schedule: RoutineSchedule;
  timeZone: RoutineTimeZone;
  /** The first scheduled time not yet handled. */
  dueAt: number;
  nowMs: number;
  /** How late after its scheduled time a pass may still start a run. */
  graceMs: number;
  /** A person stopped the routine: nothing runs and nothing is recorded. */
  paused: boolean;
  /** The run before this one is still running, waiting on a person, or cut. */
  previousRunOpen: boolean;
};

export type RoutineTick = {
  /** The scheduled time to start a run for now, at most one. */
  start: number | null;
  skipped: RoutineSkip | null;
  /**
   * The next `dueAt`: the first scheduled time after `nowMs`, or, for a
   * one-time routine behind an open run, when to look again.
   */
  nextRunAt: number | null;
};

/**
 * Never starts a run late and never starts two. A run starts only when one
 * scheduled time has come, within `graceMs`. When more have come or it is
 * later than that, the server was down: none starts and the one skipped
 * record counts them all. Behind an open run a time is skipped, but a
 * one-time routine's, which has no other, waits.
 */
export function routineTick(input: RoutineTickInput): RoutineTick {
  const { schedule, timeZone, nowMs } = input;
  if (!Number.isFinite(input.graceMs) || input.graceMs < 0) {
    throw new Error("routine tick: graceMs must be zero or more");
  }
  const passed: number[] = [];
  let next: number | null = input.dueAt;
  while (next !== null && next <= nowMs) {
    passed.push(next);
    next = nextRunAt(schedule, timeZone, next);
  }
  const first = passed[0];
  if (input.paused || first === undefined) {
    return { start: null, skipped: null, nextRunAt: next };
  }
  if (passed.length > 1 || nowMs - first > input.graceMs) {
    return {
      start: null,
      skipped: { at: first, reason: "server_down", count: passed.length },
      nextRunAt: next,
    };
  }
  if (input.previousRunOpen) {
    // Its one time is not lost to a run before it: it waits for that to end.
    if (schedule.kind === "once") {
      return { start: null, skipped: null, nextRunAt: nowMs + ONCE_WAIT_MS };
    }
    return {
      start: null,
      skipped: { at: first, reason: "previous_run_open", count: 1 },
      nextRunAt: next,
    };
  }
  return { start: first, skipped: null, nextRunAt: next };
}

/** The record for a scheduled time whose run could not be opened. It is not retried. */
export function failedRunSkip(at: number): RoutineSkip {
  return { at, reason: "failed", count: 1 };
}
