import { describe, expect, test } from "bun:test";
import {
  instantOf,
  localDateTimeAt,
  resolvedTimeZone,
  zonedTimeText,
} from "./zoned-time.ts";

const iso = (ms: number) => new Date(ms).toISOString();

describe("resolvedTimeZone", () => {
  test("keeps a zone the runtime knows, in its own spelling, and refuses the rest", () => {
    const table = [
      ["Asia/Seoul", "Asia/Seoul"],
      ["asia/seoul", "Asia/Seoul"],
      ["America/New_York", "America/New_York"],
      ["UTC", "UTC"],
      ["+09:00", null],
      ["Mars/Olympus_Mons", null],
      ["", null],
    ] as const;
    expect(table.map(([name]) => resolvedTimeZone(name))).toEqual(
      table.map(([, resolved]) => resolved),
    );
  });
});

describe("instantOf", () => {
  test("reads a wall time in a zone with no daylight saving", () => {
    expect(
      iso(
        instantOf("Asia/Seoul", {
          year: 2026,
          month: 12,
          day: 14,
          hour: 9,
          minute: 0,
        }),
      ),
    ).toBe("2026-12-14T00:00:00.000Z");
  });

  test("puts a skipped wall time as far past it as the gap is long", () => {
    // New York skips 02:00-03:00 on 2027-03-14; Lord Howe skips 02:00-02:30
    // on 2026-10-04.
    expect(
      iso(
        instantOf("America/New_York", {
          year: 2027,
          month: 3,
          day: 14,
          hour: 2,
          minute: 30,
        }),
      ),
    ).toBe("2027-03-14T07:30:00.000Z");
    expect(
      iso(
        instantOf("Australia/Lord_Howe", {
          year: 2026,
          month: 10,
          day: 4,
          hour: 2,
          minute: 15,
        }),
      ),
    ).toBe("2026-10-03T15:45:00.000Z");
  });

  test("takes the earlier of a wall time read twice", () => {
    // New York reads 01:00-02:00 twice on 2027-11-07: EDT, then EST.
    expect(
      iso(
        instantOf("America/New_York", {
          year: 2027,
          month: 11,
          day: 7,
          hour: 1,
          minute: 30,
        }),
      ),
    ).toBe("2027-11-07T05:30:00.000Z");
  });
});

describe("zonedTimeText", () => {
  test("names the zone whose date it says, UTC where none is known", () => {
    const at = new Date("2027-01-01T23:05:00Z");
    expect(zonedTimeText(at, "Asia/Seoul")).toBe(
      "2027-01-02 08:05 (Asia/Seoul)",
    );
    expect(zonedTimeText(at, null)).toBe("2027-01-01 23:05 (UTC)");
    expect(zonedTimeText(at, "Nowhere/Land")).toBe("2027-01-01 23:05 (UTC)");
  });
});

describe("localDateTimeAt", () => {
  test("reads the zone's wall clock on both sides of a change", () => {
    expect([
      localDateTimeAt("America/New_York", Date.parse("2027-11-07T05:30:00Z")),
      localDateTimeAt("America/New_York", Date.parse("2027-11-07T06:30:00Z")),
      localDateTimeAt("Asia/Seoul", Date.parse("2026-12-31T15:00:00Z")),
    ]).toEqual([
      { year: 2027, month: 11, day: 7, hour: 1, minute: 30 },
      { year: 2027, month: 11, day: 7, hour: 1, minute: 30 },
      { year: 2027, month: 1, day: 1, hour: 0, minute: 0 },
    ]);
  });
});
