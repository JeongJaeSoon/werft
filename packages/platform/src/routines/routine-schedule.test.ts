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
  type RoutineScheduleProblem,
  routineCounts,
  routineScheduleProblem,
  routineScheduleText,
  runsWithinDay,
} from "./routine-schedule.ts";
import { localDateTimeAt } from "./zoned-time.ts";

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
const LORD_HOWE = zone("Australia/Lord_Howe");

function next(
  schedule: RoutineSchedule,
  timeZone: RoutineTimeZone,
  after: string,
): string | null {
  const at = nextRunAt(schedule, timeZone, Date.parse(after));
  return at === null ? null : new Date(at).toISOString();
}

describe("routine schedule words", () => {
  test("describes each schedule in the routine's local time", () => {
    const at = time("14:00");
    const day = date("2026-12-22");
    const cases: Array<[RoutineSchedule, string]> = [
      [{ kind: "once", date: day, time: at }, "Once on 2026-12-22 at 14:00"],
      [{ kind: "daily", time: at }, "Daily at 14:00"],
      [{ kind: "weekdays", time: at }, "Weekdays at 14:00"],
      [
        { kind: "weekly", days: [3, 1], time: at },
        "Weekly on Mon, Wed at 14:00",
      ],
      [{ kind: "monthly", day: 22, time: at }, "Monthly on day 22 at 14:00"],
      [
        { kind: "every_hours", hours: 2, date: day, time: at },
        "Repeats every 2 h starting 2026-12-22 at 14:00",
      ],
    ];
    for (const [schedule, text] of cases)
      expect(routineScheduleText(schedule)).toBe(text);
  });
  test("parseRoutineLocalDate takes only a real calendar date", () => {
    const table = [
      ["2026-12-14", "2026-12-14"],
      ["2028-02-29", "2028-02-29"],
      ["2026-02-29", null],
      ["2026-13-01", null],
      ["2026-00-10", null],
      ["2026-1-01", null],
      ["0999-01-01", null],
      ["2026-12-14T00:00", null],
    ] as const;
    expect(
      table.map(([value]): string | null => parseRoutineLocalDate(value)),
    ).toEqual(table.map(([, parsed]) => parsed));
  });

  test("parseRoutineLocalTime takes HH:MM on a 24-hour clock", () => {
    const table = [
      ["00:00", "00:00"],
      ["09:05", "09:05"],
      ["23:59", "23:59"],
      ["24:00", null],
      ["09:60", null],
      ["9:00", null],
      ["09:00:00", null],
    ] as const;
    expect(
      table.map(([value]): string | null => parseRoutineLocalTime(value)),
    ).toEqual(table.map(([, parsed]) => parsed));
  });

  test("parseRoutineTimeZone keeps a named zone and refuses an offset", () => {
    expect(
      ["Asia/Seoul", "+09:00", "Nowhere/Town"].map((name): string | null =>
        parseRoutineTimeZone(name),
      ),
    ).toEqual(["Asia/Seoul", null, null]);
  });
});

describe("routineScheduleProblem", () => {
  const at = time("09:00");
  test("names what keeps a schedule from ever running, literally", () => {
    const table: [RoutineSchedule, RoutineScheduleProblem | null][] = [
      [{ kind: "once", date: date("2026-12-24"), time: at }, null],
      [{ kind: "daily", time: at }, null],
      [{ kind: "weekdays", time: at }, null],
      [{ kind: "weekly", days: [1, 3], time: at }, null],
      [{ kind: "weekly", days: [], time: at }, "no_days"],
      [{ kind: "weekly", days: [7 as RoutineWeekday], time: at }, "bad_day"],
      [{ kind: "monthly", day: 1, time: at }, null],
      [{ kind: "monthly", day: 31, time: at }, null],
      [{ kind: "monthly", day: 0, time: at }, "bad_day"],
      [{ kind: "monthly", day: 32, time: at }, "bad_day"],
      [{ kind: "monthly", day: 1.5, time: at }, "bad_day"],
      [
        { kind: "every_hours", hours: 1, date: date("2026-12-14"), time: at },
        null,
      ],
      [
        { kind: "every_hours", hours: 0, date: date("2026-12-14"), time: at },
        "bad_hours",
      ],
      [
        { kind: "every_hours", hours: 1.5, date: date("2026-12-14"), time: at },
        "bad_hours",
      ],
    ];
    expect(table.map(([schedule]) => routineScheduleProblem(schedule))).toEqual(
      table.map(([, problem]) => problem),
    );
  });

  test("nextRunAt refuses a schedule that can never run", () => {
    expect(() =>
      nextRunAt({ kind: "weekly", days: [], time: at }, SEOUL, 0),
    ).toThrow("routine schedule: no_days");
    expect(() =>
      nextRunAt(
        { kind: "every_hours", hours: 0, date: date("2026-12-14"), time: at },
        SEOUL,
        0,
      ),
    ).toThrow("routine schedule: bad_hours");
  });
});

describe("nextRunAt", () => {
  const nine = time("09:00");

  test("daily runs at the local time, strictly after the given instant", () => {
    const daily: RoutineSchedule = { kind: "daily", time: nine };
    expect([
      next(daily, SEOUL, "2026-12-13T23:59:00Z"),
      next(daily, SEOUL, "2026-12-14T00:00:00Z"),
    ]).toEqual(["2026-12-14T00:00:00.000Z", "2026-12-15T00:00:00.000Z"]);
  });

  test("weekdays passes over the weekend", () => {
    // 2026-12-18 is a Friday, 2026-12-21 a Monday.
    expect(
      next({ kind: "weekdays", time: nine }, SEOUL, "2026-12-18T00:00:00Z"),
    ).toBe("2026-12-21T00:00:00.000Z");
  });

  test("weekly runs on each listed day", () => {
    const tueThu: RoutineSchedule = {
      kind: "weekly",
      days: [2, 4],
      time: nine,
    };
    // 2026-12-14 is a Monday.
    expect([
      next(tueThu, SEOUL, "2026-12-14T00:00:00Z"),
      next(tueThu, SEOUL, "2026-12-15T00:00:00Z"),
      next(tueThu, SEOUL, "2026-12-17T00:00:00Z"),
    ]).toEqual([
      "2026-12-15T00:00:00.000Z",
      "2026-12-17T00:00:00.000Z",
      "2026-12-22T00:00:00.000Z",
    ]);
  });

  test("monthly runs on a day a month lacks on that month's last day", () => {
    const thirtyFirst: RoutineSchedule = {
      kind: "monthly",
      day: 31,
      time: nine,
    };
    expect([
      next(thirtyFirst, SEOUL, "2027-01-31T00:00:00Z"),
      next(thirtyFirst, SEOUL, "2027-02-28T00:00:00Z"),
      next(thirtyFirst, SEOUL, "2028-01-31T00:00:00Z"),
      next(
        { kind: "monthly", day: 15, time: nine },
        SEOUL,
        "2026-12-15T00:00:00Z",
      ),
    ]).toEqual([
      "2027-02-28T00:00:00.000Z",
      "2027-03-31T00:00:00.000Z",
      "2028-02-29T00:00:00.000Z",
      "2027-01-15T00:00:00.000Z",
    ]);
  });

  test("once runs at its date and time, then never", () => {
    const once: RoutineSchedule = {
      kind: "once",
      date: date("2026-12-24"),
      time: time("18:00"),
    };
    expect([
      next(once, SEOUL, "2026-12-12T00:00:00Z"),
      next(once, SEOUL, "2026-12-24T09:00:00Z"),
    ]).toEqual(["2026-12-24T09:00:00.000Z", null]);
  });

  test("every_hours counts from its first run", () => {
    const sixHours: RoutineSchedule = {
      kind: "every_hours",
      hours: 6,
      date: date("2026-12-14"),
      time: nine,
    };
    expect([
      next(sixHours, SEOUL, "2026-12-13T00:00:00Z"),
      next(sixHours, SEOUL, "2026-12-14T07:00:00Z"),
      next(sixHours, SEOUL, "2026-12-14T12:00:00Z"),
    ]).toEqual([
      "2026-12-14T00:00:00.000Z",
      "2026-12-14T12:00:00.000Z",
      "2026-12-14T18:00:00.000Z",
    ]);
  });

  test("keeps the local time across a daylight saving change", () => {
    // New York moves to EDT on 2027-03-14 and back to EST on 2027-11-07.
    const daily: RoutineSchedule = { kind: "daily", time: nine };
    expect([
      next(daily, NEW_YORK, "2027-03-13T14:00:00Z"),
      next(daily, NEW_YORK, "2027-11-06T13:00:00Z"),
    ]).toEqual(["2027-03-14T13:00:00.000Z", "2027-11-07T14:00:00.000Z"]);
  });

  test("runs a skipped local time as far past it as the gap is long, once", () => {
    expect([
      next(
        { kind: "daily", time: time("02:30") },
        NEW_YORK,
        "2027-03-13T07:30:00Z",
      ),
      next(
        { kind: "daily", time: time("02:30") },
        NEW_YORK,
        "2027-03-14T07:30:00Z",
      ),
      next(
        { kind: "daily", time: time("02:15") },
        LORD_HOWE,
        "2026-10-02T15:45:00Z",
      ),
    ]).toEqual([
      "2027-03-14T07:30:00.000Z",
      "2027-03-15T06:30:00.000Z",
      "2026-10-03T15:45:00.000Z",
    ]);
  });

  test("runs a local time read twice only at the earlier reading", () => {
    const daily: RoutineSchedule = { kind: "daily", time: time("01:30") };
    expect([
      next(daily, NEW_YORK, "2027-11-06T05:30:00Z"),
      next(daily, NEW_YORK, "2027-11-07T05:30:00Z"),
    ]).toEqual(["2027-11-07T05:30:00.000Z", "2027-11-08T06:30:00.000Z"]);
  });

  test("every_hours counts elapsed hours, so its local time moves with the offset", () => {
    const daily: RoutineSchedule = {
      kind: "every_hours",
      hours: 24,
      date: date("2027-03-13"),
      time: nine,
    };
    expect(next(daily, NEW_YORK, "2027-03-13T14:00:00Z")).toBe(
      "2027-03-14T14:00:00.000Z",
    );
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
const timeArb = (minHour: number) =>
  fc
    .tuple(
      fc.integer({ min: minHour, max: 23 }),
      fc.integer({ min: 0, max: 59 }),
    )
    .map(([h, m]) => time(`${pad(h)}:${pad(m)}`));
const weekdayArb = fc.constantFrom<RoutineWeekday>(0, 1, 2, 3, 4, 5, 6);
const calendarArb = (minHour: number) =>
  fc.oneof(
    timeArb(minHour).map((t): RoutineSchedule => ({ kind: "daily", time: t })),
    timeArb(minHour).map(
      (t): RoutineSchedule => ({ kind: "weekdays", time: t }),
    ),
    fc
      .tuple(fc.uniqueArray(weekdayArb, { minLength: 1 }), timeArb(minHour))
      .map(([days, t]): RoutineSchedule => ({ kind: "weekly", days, time: t })),
    fc
      .tuple(fc.integer({ min: 1, max: 31 }), timeArb(minHour))
      .map(([day, t]): RoutineSchedule => ({ kind: "monthly", day, time: t })),
  );
const everyHoursArb = fc
  .tuple(
    fc.integer({ min: 1, max: 24 * 40 }),
    fc.integer({ min: FROM, max: TO }),
    timeArb(0),
  )
  .map(([hours, ms, t]): RoutineSchedule => {
    const d = new Date(ms).toISOString().slice(0, 10);
    return { kind: "every_hours", hours, date: date(d), time: t };
  });

describe("nextRunAt properties", () => {
  test("the next run is after the instant, the same every time, and none comes between", () => {
    assertProperty(
      fc.property(
        fc.oneof(calendarArb(0), everyHoursArb),
        fc.constantFrom(...ZONES),
        fc.integer({ min: FROM, max: TO }),
        fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
        (schedule, timeZone, after, between) => {
          const at = nextRunAt(schedule, timeZone, after);
          expect(at).not.toBeNull();
          if (at === null) return;
          expect(at).toBeGreaterThan(after);
          expect(nextRunAt(schedule, timeZone, after)).toBe(at);
          const inside = after + Math.floor(between * (at - after));
          expect(nextRunAt(schedule, timeZone, inside)).toBe(at);
        },
      ),
    );
  });

  test("a calendar schedule runs at its local time on a day it names", () => {
    // From 04:00 no zone here moves its clock, so the wall time always exists.
    assertProperty(
      fc.property(
        calendarArb(4),
        fc.constantFrom(...ZONES),
        fc.integer({ min: FROM, max: TO }),
        (schedule, timeZone, after) => {
          const at = nextRunAt(schedule, timeZone, after);
          if (at === null || schedule.kind === "once") throw new Error("none");
          if (schedule.kind === "every_hours") throw new Error("not calendar");
          const local = localDateTimeAt(timeZone, at);
          expect(`${pad(local.hour)}:${pad(local.minute)}`).toBe(schedule.time);
          const weekday = new Date(
            Date.UTC(local.year, local.month - 1, local.day),
          ).getUTCDay();
          const lastDay = new Date(
            Date.UTC(local.year, local.month, 0),
          ).getUTCDate();
          const onItsDay = {
            daily: true,
            weekdays: weekday >= 1 && weekday <= 5,
            weekly:
              schedule.kind === "weekly" &&
              schedule.days.some((d) => d === weekday),
            monthly:
              schedule.kind === "monthly" &&
              local.day === Math.min(schedule.day, lastDay),
          }[schedule.kind];
          expect(onItsDay).toBe(true);
        },
      ),
    );
  });

  test("every_hours runs a whole number of steps from its first run, within one step", () => {
    assertProperty(
      fc.property(
        everyHoursArb,
        fc.constantFrom(...ZONES),
        fc.integer({ min: FROM, max: TO }),
        (schedule, timeZone, after) => {
          if (schedule.kind !== "every_hours")
            throw new Error("not every_hours");
          const first = nextRunAt(schedule, timeZone, Number.MIN_SAFE_INTEGER);
          const at = nextRunAt(schedule, timeZone, after);
          if (first === null || at === null) throw new Error("none");
          const step = schedule.hours * 3_600_000;
          expect((at - first) % step).toBe(0);
          if (after < first) expect(at).toBe(first);
          else expect(at - after).toBeLessThanOrEqual(step);
        },
      ),
    );
  });
});

describe("runsWithinDay", () => {
  // In Seoul (no daylight saving) 09:00 is 00:00Z; 2026-12-14 is a Monday.
  const count = (
    schedule: RoutineSchedule,
    now: string,
    timeZone: RoutineTimeZone = SEOUL,
  ) => runsWithinDay(schedule, timeZone, Date.parse(now));
  const nine = time("09:00");

  test("counts runs after now up to and including 24 hours later, in all six kinds", () => {
    const table: [string, RoutineSchedule, string, number][] = [
      [
        "once, exactly 24h ahead",
        { kind: "once", date: date("2026-12-14"), time: nine },
        "2026-12-13T00:00:00Z",
        1,
      ],
      [
        "once, 1ms past 24h",
        { kind: "once", date: date("2026-12-14"), time: nine },
        "2026-12-12T23:59:59.999Z",
        0,
      ],
      [
        "once, at its time",
        { kind: "once", date: date("2026-12-14"), time: nine },
        "2026-12-14T00:00:00Z",
        0,
      ],
      [
        "daily, at its time",
        { kind: "daily", time: nine },
        "2026-12-14T00:00:00Z",
        1,
      ],
      [
        "daily, between",
        { kind: "daily", time: nine },
        "2026-12-14T00:30:00Z",
        1,
      ],
      [
        "weekdays, Friday after its time",
        { kind: "weekdays", time: nine },
        "2026-12-18T00:30:00Z",
        0,
      ],
      [
        "weekdays, Sunday at 09:00",
        { kind: "weekdays", time: nine },
        "2026-12-20T00:00:00Z",
        1,
      ],
      [
        "weekly Mon/Wed, Monday after",
        { kind: "weekly", days: [1, 3], time: nine },
        "2026-12-14T01:00:00Z",
        0,
      ],
      [
        "weekly Mon/Wed, Tuesday after",
        { kind: "weekly", days: [1, 3], time: nine },
        "2026-12-15T00:30:00Z",
        1,
      ],
      [
        "monthly 31st in February",
        { kind: "monthly", day: 31, time: nine },
        "2027-02-27T01:00:00Z",
        1,
      ],
      [
        "monthly 31st, two days before",
        { kind: "monthly", day: 31, time: nine },
        "2027-02-26T01:00:00Z",
        0,
      ],
      [
        "every hour, on a run",
        {
          kind: "every_hours",
          hours: 1,
          date: date("2026-12-14"),
          time: time("00:00"),
        },
        "2026-12-14T00:00:00Z",
        24,
      ],
      [
        "every hour, between runs",
        {
          kind: "every_hours",
          hours: 1,
          date: date("2026-12-14"),
          time: time("00:00"),
        },
        "2026-12-14T00:30:00Z",
        24,
      ],
      [
        "every hour, first run 23h ahead",
        {
          kind: "every_hours",
          hours: 1,
          date: date("2026-12-15"),
          time: time("08:00"),
        },
        "2026-12-14T00:00:00Z",
        2,
      ],
      [
        "every 5 hours, on a run",
        { kind: "every_hours", hours: 5, date: date("2026-12-14"), time: nine },
        "2026-12-14T00:00:00Z",
        4,
      ],
      [
        "every 25 hours, on a run",
        {
          kind: "every_hours",
          hours: 25,
          date: date("2026-12-14"),
          time: nine,
        },
        "2026-12-14T00:00:00Z",
        0,
      ],
    ];
    expect(table.map(([name, s, now]) => [name, count(s, now)])).toEqual(
      table.map(([name, , , n]) => [name, n]),
    );
  });

  test("counts elapsed hours across daylight saving: a daily run shows 0 before fall back and 2 before spring forward", () => {
    const daily: RoutineSchedule = { kind: "daily", time: nine };
    // 2027-11-07 falls back: from 09:30 EDT on the 6th, 24h later is 08:30 EST.
    expect(count(daily, "2027-11-06T13:30:00Z", NEW_YORK)).toBe(0);
    // 2027-03-14 springs forward: from 08:30 EST on the 13th, 24h later is 09:30 EDT.
    expect(count(daily, "2027-03-13T13:30:00Z", NEW_YORK)).toBe(2);
    const hourly: RoutineSchedule = {
      kind: "every_hours",
      hours: 1,
      date: date("2027-03-13"),
      time: time("00:00"),
    };
    expect(count(hourly, "2027-03-14T05:00:00Z", NEW_YORK)).toBe(24);
    expect(count(hourly, "2027-11-07T05:00:00Z", NEW_YORK)).toBe(24);
  });

  test("on a run, every_hours counts the whole steps in 24 hours in any zone", () => {
    assertProperty(
      fc.property(
        everyHoursArb,
        fc.constantFrom(...ZONES),
        (schedule, timeZone) => {
          if (schedule.kind !== "every_hours")
            throw new Error("not every_hours");
          const first = nextRunAt(schedule, timeZone, Number.MIN_SAFE_INTEGER);
          if (first === null) throw new Error("none");
          expect(runsWithinDay(schedule, timeZone, first)).toBe(
            Math.floor(24 / schedule.hours),
          );
        },
      ),
    );
  });
});

describe("routineCounts", () => {
  const now = Date.parse("2026-12-14T00:30:00.000Z");
  const at = time("10:00");
  const daily = { kind: "daily", time: at } as const;
  const sixHourly = {
    kind: "every_hours",
    hours: 6,
    date: date("2026-12-01"),
    time: time("00:00"),
  } as const;

  test("counts the routines on and their runs within a day, literally", () => {
    const cases: [
      {
        state: "on" | "paused" | "ended" | "deleted";
        schedule: RoutineSchedule;
      }[],
      { on: number; runsWithinDay: number },
    ][] = [
      [[], { on: 0, runsWithinDay: 0 }],
      [[{ state: "on", schedule: daily }], { on: 1, runsWithinDay: 1 }],
      [
        [
          { state: "on", schedule: daily },
          { state: "on", schedule: sixHourly },
        ],
        { on: 2, runsWithinDay: 5 },
      ],
      [
        [
          { state: "paused", schedule: sixHourly },
          { state: "ended", schedule: daily },
          { state: "deleted", schedule: daily },
        ],
        { on: 0, runsWithinDay: 0 },
      ],
      [
        [{ state: "on", schedule: { kind: "weekly", days: [], time: at } }],
        { on: 1, runsWithinDay: 0 },
      ],
      [
        [{ state: "on", schedule: { kind: "monthly", day: 32, time: at } }],
        { on: 1, runsWithinDay: 0 },
      ],
    ];
    for (const [routines, counts] of cases) {
      expect(
        routineCounts(
          routines.map((r) => ({ ...r, timeZone: SEOUL })),
          now,
        ),
      ).toEqual(counts);
    }
  });
});
