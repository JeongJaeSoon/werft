import { describe, expect, test } from "bun:test";
import type {
  RoutineLocalDate,
  RoutineLocalTime,
  RoutineSchedule,
  RoutineTimeZone,
  RoutineWeekday,
} from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  nextRunAt,
  parseRoutineLocalDate,
  parseRoutineLocalTime,
  parseRoutineTimeZone,
} from "./routine-schedule.ts";
import {
  failedRunSkip,
  type RoutineTickInput,
  routineTick,
} from "./routine-tick.ts";
import { instantOf, localDateTimeAt } from "./zoned-time.ts";

function zone(name: string): RoutineTimeZone {
  const parsed = parseRoutineTimeZone(name);
  if (parsed === null) throw new Error(`not a zone: ${name}`);
  return parsed;
}

function date(value: string): RoutineLocalDate {
  const parsed = parseRoutineLocalDate(value);
  if (parsed === null) throw new Error(`not a date: ${value}`);
  return parsed;
}

function time(value: string): RoutineLocalTime {
  const parsed = parseRoutineLocalTime(value);
  if (parsed === null) throw new Error(`not a time: ${value}`);
  return parsed;
}

const SEOUL = zone("Asia/Seoul");
const NEW_YORK = zone("America/New_York");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function tick(
  overrides: Partial<Omit<RoutineTickInput, "dueAt">> & { dueAt: string },
) {
  const { dueAt, ...rest } = overrides;
  return routineTick({
    schedule: { kind: "daily", time: time("09:00") },
    timeZone: SEOUL,
    nowMs: Date.parse(dueAt),
    graceMs: 5_000,
    paused: false,
    previousRunOpen: false,
    ...rest,
    dueAt: Date.parse(dueAt),
  });
}

const iso = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString();

describe("routineTick", () => {
  // Daily 09:00 in Seoul is 00:00Z.
  const DUE = "2026-12-14T00:00:00Z";
  const dueMs = Date.parse(DUE);

  test("nothing happens before the scheduled time", () => {
    expect(tick({ dueAt: DUE, nowMs: dueMs - 1 })).toEqual({
      start: null,
      skipped: null,
      nextRunAt: dueMs,
    });
  });

  test("starts the run when the pass picks it up within graceMs, at the edge too", () => {
    const next = Date.parse("2026-12-15T00:00:00Z");
    expect(
      [0, 1_000, 5_000].map((late) =>
        tick({ dueAt: DUE, nowMs: dueMs + late }),
      ),
    ).toEqual(
      [0, 1, 2].map(() => ({ start: dueMs, skipped: null, nextRunAt: next })),
    );
  });

  test("past graceMs the server was down: no run, one skipped record, no late run", () => {
    expect(tick({ dueAt: DUE, nowMs: dueMs + 5_001 })).toEqual({
      start: null,
      skipped: { at: dueMs, reason: "server_down", count: 1 },
      nextRunAt: Date.parse("2026-12-15T00:00:00Z"),
    });
  });

  test("graceMs 0 starts a run only at its exact time", () => {
    expect([
      tick({ dueAt: DUE, nowMs: dueMs, graceMs: 0 }).start,
      tick({ dueAt: DUE, nowMs: dueMs + 1, graceMs: 0 }).start,
    ]).toEqual([dueMs, null]);
    expect(tick({ dueAt: DUE, nowMs: dueMs + 1, graceMs: 0 }).skipped).toEqual({
      at: dueMs,
      reason: "server_down",
      count: 1,
    });
  });

  test("two or more scheduled times passed: none runs, even the latest, and one record counts them", () => {
    const nextDay = Date.parse("2026-12-15T00:00:00Z");
    expect(tick({ dueAt: DUE, nowMs: nextDay })).toEqual({
      start: null,
      skipped: { at: dueMs, reason: "server_down", count: 2 },
      nextRunAt: Date.parse("2026-12-16T00:00:00Z"),
    });
  });

  test("an hourly routine down for a week leaves one record of 169", () => {
    const hourly: RoutineSchedule = {
      kind: "every_hours",
      hours: 1,
      date: date("2026-12-14"),
      time: time("09:00"),
    };
    expect(
      tick({
        schedule: hourly,
        dueAt: DUE,
        nowMs: dueMs + 7 * DAY + 2_000,
      }),
    ).toEqual({
      start: null,
      skipped: { at: dueMs, reason: "server_down", count: 169 },
      nextRunAt: dueMs + 7 * DAY + HOUR,
    });
  });

  test("counts the scheduled times that passed across a daylight saving change", () => {
    const daily = (at: string): RoutineSchedule => ({
      kind: "daily",
      time: time(at),
    });
    // 09:00 New York: 14:00Z before 2027-03-14, 13:00Z from it.
    const spring = tick({
      schedule: daily("09:00"),
      timeZone: NEW_YORK,
      dueAt: "2027-03-10T14:00:00Z",
      nowMs: Date.parse("2027-03-17T12:00:00Z"),
    });
    // 01:30 New York is read twice on 2027-11-07; it runs once.
    const fall = tick({
      schedule: daily("01:30"),
      timeZone: NEW_YORK,
      dueAt: "2027-11-05T05:30:00Z",
      nowMs: Date.parse("2027-11-09T00:00:00Z"),
    });
    expect([
      spring.skipped?.count,
      iso(spring.nextRunAt),
      fall.skipped?.count,
      iso(fall.nextRunAt),
    ]).toEqual([7, "2027-03-17T13:00:00.000Z", 4, "2027-11-09T06:30:00.000Z"]);
  });

  test("an open previous run skips this one and starts nothing", () => {
    expect(tick({ dueAt: DUE, previousRunOpen: true })).toEqual({
      start: null,
      skipped: { at: dueMs, reason: "previous_run_open", count: 1 },
      nextRunAt: Date.parse("2026-12-15T00:00:00Z"),
    });
  });

  test("server_down wins over an open previous run, and is still one record", () => {
    expect(
      tick({
        dueAt: DUE,
        nowMs: Date.parse("2026-12-16T00:00:00Z"),
        previousRunOpen: true,
      }).skipped,
    ).toEqual({ at: dueMs, reason: "server_down", count: 3 });
  });

  test("a paused routine runs nothing and records nothing, but moves on", () => {
    const paused = (nowMs: number, previousRunOpen: boolean) =>
      tick({ dueAt: DUE, nowMs, paused: true, previousRunOpen });
    expect([paused(dueMs, false), paused(dueMs + 5 * DAY, true)]).toEqual([
      { start: null, skipped: null, nextRunAt: dueMs + DAY },
      { start: null, skipped: null, nextRunAt: dueMs + 6 * DAY },
    ]);
  });

  test("a once routine starts, then has no next time", () => {
    const once: RoutineSchedule = {
      kind: "once",
      date: date("2026-12-14"),
      time: time("09:00"),
    };
    expect(tick({ schedule: once, dueAt: DUE })).toEqual({
      start: dueMs,
      skipped: null,
      nextRunAt: null,
    });
    // Its only time: behind an open run it is looked at again, not skipped.
    expect(tick({ schedule: once, dueAt: DUE, previousRunOpen: true })).toEqual(
      { start: null, skipped: null, nextRunAt: dueMs + 30_000 },
    );
  });

  test("refuses a graceMs that is negative or not a number", () => {
    expect(
      [-1, Number.NaN, Number.POSITIVE_INFINITY].map((graceMs) =>
        (() => {
          try {
            tick({ dueAt: DUE, graceMs });
            return "ok";
          } catch (error) {
            return (error as Error).message;
          }
        })(),
      ),
    ).toEqual(Array(3).fill("routine tick: graceMs must be zero or more"));
  });
});

describe("failedRunSkip", () => {
  test("records the scheduled time as skipped with the failed reason", () => {
    expect(failedRunSkip(1_234)).toEqual({
      at: 1_234,
      reason: "failed",
      count: 1,
    });
  });
});

const ZONES = [
  "Asia/Seoul",
  "America/New_York",
  "Europe/Berlin",
  "Australia/Lord_Howe",
  "Pacific/Chatham",
  "UTC",
].map(zone);
const FROM = Date.parse("2000-01-01T00:00:00Z");
const TO = Date.parse("2099-12-31T00:00:00Z");

const pad = (n: number) => String(n).padStart(2, "0");
const timeArb = fc
  .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
  .map(([h, m]) => time(`${pad(h)}:${pad(m)}`));
const weekdayArb = fc.constantFrom<RoutineWeekday>(0, 1, 2, 3, 4, 5, 6);
const calendarArb = fc.oneof(
  timeArb.map((t): RoutineSchedule => ({ kind: "daily", time: t })),
  timeArb.map((t): RoutineSchedule => ({ kind: "weekdays", time: t })),
  fc
    .tuple(fc.uniqueArray(weekdayArb, { minLength: 1 }), timeArb)
    .map(([days, t]): RoutineSchedule => ({ kind: "weekly", days, time: t })),
  fc
    .tuple(fc.integer({ min: 1, max: 31 }), timeArb)
    .map(([day, t]): RoutineSchedule => ({ kind: "monthly", day, time: t })),
);
const everyHoursArb = fc
  .tuple(
    fc.integer({ min: 1, max: 24 * 40 }),
    fc.integer({ min: FROM, max: TO }),
    timeArb,
  )
  .map(
    ([hours, ms, t]): RoutineSchedule => ({
      kind: "every_hours",
      hours,
      date: date(new Date(ms).toISOString().slice(0, 10)),
      time: t,
    }),
  );

const GRACES = [0, 1, 2_000, 60_000];
const scenarioArb = fc.record({
  schedule: fc.oneof(calendarArb, everyHoursArb),
  timeZone: fc.constantFrom(...ZONES),
  after: fc.integer({ min: FROM, max: TO }),
  // Mostly a pass a moment after the time, sometimes weeks of downtime.
  elapsed: fc.oneof(
    fc.integer({ min: -2 * DAY, max: 70_000 }),
    fc.integer({ min: 0, max: 60 * DAY }),
  ),
  graceMs: fc.constantFrom(...GRACES),
  paused: fc.boolean(),
  previousRunOpen: fc.boolean(),
});

/** Scheduled times in [from, to], counted from the calendar rather than by stepping. */
function passedBetween(
  schedule: RoutineSchedule,
  timeZone: RoutineTimeZone,
  from: number,
  to: number,
): number {
  if (schedule.kind === "once") return from <= to ? 1 : 0;
  if (schedule.kind === "every_hours") {
    return Math.floor((to - from) / (schedule.hours * HOUR)) + 1;
  }
  const [hour, minute] = schedule.time.split(":").map(Number) as [
    number,
    number,
  ];
  const start = localDateTimeAt(timeZone, from);
  let count = 0;
  for (let offset = 0; ; offset++) {
    const day = new Date(
      Date.UTC(start.year, start.month - 1, start.day + offset),
    );
    const local = {
      year: day.getUTCFullYear(),
      month: day.getUTCMonth() + 1,
      day: day.getUTCDate(),
      hour,
      minute,
    };
    const at = instantOf(timeZone, local);
    if (at > to && offset > 1) return count;
    const weekday = day.getUTCDay();
    const lastDay = new Date(Date.UTC(local.year, local.month, 0)).getUTCDate();
    const runs = {
      daily: true,
      weekdays: weekday >= 1 && weekday <= 5,
      weekly:
        schedule.kind === "weekly" &&
        schedule.days.includes(weekday as RoutineWeekday),
      monthly:
        schedule.kind === "monthly" &&
        local.day === Math.min(schedule.day, lastDay),
    }[schedule.kind];
    if (runs && at >= from && at <= to) count++;
  }
}

/** A one-time routine whose time came, on time, behind an open run. */
const waits = (
  s: Pick<
    RoutineTickInput,
    "schedule" | "paused" | "previousRunOpen" | "graceMs"
  >,
  dueAt: number,
  nowMs: number,
) =>
  s.schedule.kind === "once" &&
  s.previousRunOpen &&
  !s.paused &&
  dueAt <= nowMs &&
  nowMs - dueAt <= s.graceMs;

describe("routineTick properties", () => {
  test("a pass starts at most one run, never a late one, and never one that is not the latest scheduled time", () => {
    assertProperty(
      fc.property(scenarioArb, (s) => {
        const dueAt = nextRunAt(s.schedule, s.timeZone, s.after);
        if (dueAt === null) throw new Error("none");
        const nowMs = dueAt + s.elapsed;
        const input: RoutineTickInput = { ...s, dueAt, nowMs };
        const result = routineTick(input);
        expect(routineTick(input)).toEqual(result);
        expect(result.nextRunAt).toBe(
          waits(s, dueAt, nowMs)
            ? nowMs + 30_000
            : nextRunAt(s.schedule, s.timeZone, Math.max(nowMs, dueAt - 1)),
        );
        if (result.start === null) return;
        expect(result.skipped).toBeNull();
        expect(s.paused).toBe(false);
        expect(s.previousRunOpen).toBe(false);
        expect(result.start).toBe(dueAt);
        expect(result.start).toBeLessThanOrEqual(nowMs);
        expect(nowMs - result.start).toBeLessThanOrEqual(s.graceMs);
        expect(result.nextRunAt === null || result.nextRunAt > nowMs).toBe(
          true,
        );
      }),
    );
  });

  test("a passed time is either run, or skipped in one record, or left alone for a pause or a one-time routine that waits", () => {
    assertProperty(
      fc.property(scenarioArb, (s) => {
        const dueAt = nextRunAt(s.schedule, s.timeZone, s.after);
        if (dueAt === null) throw new Error("none");
        const nowMs = dueAt + s.elapsed;
        const result = routineTick({ ...s, dueAt, nowMs });
        const hasPassed = dueAt <= nowMs;
        if (!hasPassed || s.paused || waits(s, dueAt, nowMs)) {
          expect([result.start, result.skipped]).toEqual([null, null]);
          return;
        }
        expect((result.start !== null) !== (result.skipped !== null)).toBe(
          true,
        );
      }),
    );
  });

  test("server_down is one record whose count is the scheduled times that passed", () => {
    assertProperty(
      fc.property(scenarioArb, (s) => {
        const dueAt = nextRunAt(s.schedule, s.timeZone, s.after);
        if (dueAt === null) throw new Error("none");
        const nowMs = dueAt + Math.abs(s.elapsed);
        const result = routineTick({
          ...s,
          paused: false,
          dueAt,
          nowMs,
        });
        const passed = passedBetween(s.schedule, s.timeZone, dueAt, nowMs);
        if (passed > 1 || nowMs - dueAt > s.graceMs) {
          expect(result.start).toBeNull();
          expect(result.skipped).toEqual({
            at: dueAt,
            reason: "server_down",
            count: passed,
          });
        } else {
          expect(result.skipped?.reason).not.toBe("server_down");
        }
      }),
    );
  });

  test("an open previous run starts nothing and an on-time pass skips it for that", () => {
    assertProperty(
      fc.property(scenarioArb, (s) => {
        const dueAt = nextRunAt(s.schedule, s.timeZone, s.after);
        if (dueAt === null) throw new Error("none");
        const nowMs = dueAt + s.elapsed;
        const result = routineTick({
          ...s,
          paused: false,
          previousRunOpen: true,
          dueAt,
          nowMs,
        });
        expect(result.start).toBeNull();
        if (result.skipped?.reason === "previous_run_open") {
          expect(result.skipped).toEqual({
            at: dueAt,
            reason: "previous_run_open",
            count: 1,
          });
          expect(nowMs - dueAt).toBeLessThanOrEqual(s.graceMs);
          expect(passedBetween(s.schedule, s.timeZone, dueAt, nowMs)).toBe(1);
        }
      }),
    );
  });
});
