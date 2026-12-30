import { expect, test } from "bun:test";
import { timeChainOver } from "./wait-rules.ts";
import { waitTimeAt } from "./wait-time.ts";

// 22:30 on the 27th in Seoul, 08:30 that morning in New York.
const NOW = new Date("2026-12-27T13:30:00Z");
const DAY = 86_400_000;

test("a time from now needs no time zone", () => {
  expect(waitTimeAt(NOW, { afterMinutes: 180 }, null)).toEqual(
    new Date("2026-12-27T16:30:00Z"),
  );
});

test("a day is counted from the person's today, and its time is on their clock", () => {
  const nine = { inDays: 1, hour: 9, minute: 0 };
  expect(waitTimeAt(NOW, nine, "Asia/Seoul")).toEqual(
    new Date("2026-12-28T00:00:00Z"),
  );
  expect(waitTimeAt(NOW, nine, "America/New_York")).toEqual(
    new Date("2026-12-28T14:00:00Z"),
  );
  // Past the end of the month and the year.
  expect(waitTimeAt(NOW, { ...nine, inDays: 7 }, "Asia/Seoul")).toEqual(
    new Date("2027-01-03T00:00:00Z"),
  );
});

test("a time that is none to wait for says why", () => {
  const today = { inDays: 0, hour: 9, minute: 0 };
  expect(waitTimeAt(NOW, today, "Asia/Seoul")).toBe("past_end");
  expect(waitTimeAt(NOW, today, null)).toBe("no_time_zone");
  expect(waitTimeAt(NOW, today, "Nowhere/Here")).toBe("no_time_zone");
  expect(waitTimeAt(NOW, { ...today, inDays: 366 }, "Asia/Seoul")).toBe(
    "too_far",
  );
  expect(waitTimeAt(NOW, { afterMinutes: 366 * 24 * 60 }, null)).toBe(
    "too_far",
  );
});

test("a chain is over after three answers alike in a row, or a week with no person", () => {
  const over = (answers: (string | null)[], quiet = 0) =>
    timeChainOver({
      now: NOW,
      lastPersonAt: new Date(NOW.getTime() - quiet),
      answers,
    });
  expect(over(["Still red.", "Still red."])).toBe(false);
  expect(over(["Still red.", "Still red.", "Still red."])).toBe(true);
  expect(over(["Still red.", "Still red.", "Now green."])).toBe(false);
  expect(over(["Green.", "Still red.", "Still red.", "Still red."])).toBe(true);
  expect(over([null, null, null])).toBe(false);
  expect(over([], 7 * DAY - 1)).toBe(false);
  expect(over([], 7 * DAY)).toBe(true);
  expect(timeChainOver({ now: NOW, lastPersonAt: null, answers: [] })).toBe(
    true,
  );
});
