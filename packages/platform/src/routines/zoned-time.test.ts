import { describe, expect, test } from "bun:test";
import {
  clockNote,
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

describe("clockNote", () => {
  const said = (at: string, zone: string | null) =>
    clockNote(new Date(at), zone).match(/^It is now (.+?\))\. /)?.[1];

  test("says the zone's own day on both sides of its midnight and of UTC's", () => {
    const table = [
      // Tokyo's midnight, and 09:00 there, which is UTC's.
      ["2026-12-26T14:59:00Z", "Saturday, 2026-12-26 23:59 (Asia/Tokyo)"],
      ["2026-12-26T15:00:00Z", "Sunday, 2026-12-27 00:00 (Asia/Tokyo)"],
      ["2026-12-26T21:04:00Z", "Sunday, 2026-12-27 06:04 (Asia/Tokyo)"],
      ["2026-12-26T23:59:00Z", "Sunday, 2026-12-27 08:59 (Asia/Tokyo)"],
      ["2026-12-27T00:00:00Z", "Sunday, 2026-12-27 09:00 (Asia/Tokyo)"],
    ] as const;
    expect(table.map(([at]) => said(at, "Asia/Tokyo"))).toEqual(
      table.map(([, text]) => text),
    );
    // West of UTC the day is still the one before.
    expect(said("2027-01-01T07:59:00Z", "America/Los_Angeles")).toBe(
      "Thursday, 2026-12-31 23:59 (America/Los_Angeles)",
    );
  });

  test("follows a zone's daylight saving: midnight comes an hour earlier in UTC in summer", () => {
    const zone = "America/New_York";
    expect([
      said("2027-01-15T04:30:00Z", zone),
      said("2027-07-15T04:30:00Z", zone),
      // The spring change, 01:59 to 03:00, and the autumn one, 01:59 to 01:00.
      said("2027-03-14T06:59:00Z", zone),
      said("2027-03-14T07:00:00Z", zone),
      said("2027-11-07T05:59:00Z", zone),
      said("2027-11-07T06:00:00Z", zone),
    ]).toEqual([
      "Thursday, 2027-01-14 23:30 (America/New_York)",
      "Thursday, 2027-07-15 00:30 (America/New_York)",
      "Sunday, 2027-03-14 01:59 (America/New_York)",
      "Sunday, 2027-03-14 03:00 (America/New_York)",
      "Sunday, 2027-11-07 01:59 (America/New_York)",
      "Sunday, 2027-11-07 01:00 (America/New_York)",
    ]);
  });

  test("says UTC, by name, where the zone is not known", () => {
    const at = "2026-12-26T21:04:00Z";
    expect(said(at, null)).toBe("Saturday, 2026-12-26 21:04 (UTC)");
    expect(said(at, "Nowhere/Land")).toBe("Saturday, 2026-12-26 21:04 (UTC)");
  });

  test("has its reader say a date is in UTC only where nobody's zone is known", () => {
    const told = (zone: string | null) =>
      clockNote(new Date("2026-12-26T21:04:00Z"), zone).includes(
        "whenever you answer with a day, a date or a time, say that it is in UTC",
      );
    expect([null, "Nowhere/Land", "UTC", "Asia/Tokyo"].map(told)).toEqual([
      true,
      true,
      false,
      false,
    ]);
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
