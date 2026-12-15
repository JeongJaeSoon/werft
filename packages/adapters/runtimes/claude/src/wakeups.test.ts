import { describe, expect, test } from "bun:test";
import { PendingWakeups } from "./wakeups.ts";

describe("PendingWakeups", () => {
  test("a set wakeup is pending; the next one set takes its place", () => {
    const wakeups = new PendingWakeups();
    expect(wakeups.times()).toEqual([]);

    expect(wakeups.record({ scheduledFor: 1_800_000_000_000 })).toBe(true);
    expect(wakeups.times()).toEqual([1_800_000_000_000]);

    expect(wakeups.record({ scheduledFor: 1_800_000_600_000 })).toBe(true);
    expect(wakeups.times()).toEqual([1_800_000_600_000]);
  });

  test("a stop cancels what is pending, with or without a count", () => {
    const wakeups = new PendingWakeups();
    wakeups.record({ scheduledFor: 1_800_000_000_000 });

    expect(wakeups.record({ stopped: true, cancelledWakeups: 1 })).toBe(true);
    expect(wakeups.times()).toEqual([]);

    wakeups.record({ scheduledFor: 1_800_000_000_000 });
    expect(wakeups.record({ scheduledFor: 0, stopped: true })).toBe(true);
    expect(wakeups.times()).toEqual([]);
  });

  test("an answer begun on its own at or after the wakeup's time is the one it woke; one before leaves it", () => {
    const wakeups = new PendingWakeups();
    wakeups.record({ scheduledFor: 1_800_000_000_000 });

    wakeups.answerBegan(1_799_999_999_999);
    expect(wakeups.times()).toEqual([1_800_000_000_000]);
    wakeups.answerBegan(1_800_000_000_000);
    expect(wakeups.times()).toEqual([]);

    wakeups.record({ scheduledFor: 1_800_000_000_000 });
    wakeups.answerBegan(1_800_000_060_000);
    expect(wakeups.times()).toEqual([]);
  });

  test.each([
    ["no time", { clampedDelaySeconds: 60 }],
    ["a time as text", { scheduledFor: "1800000000000" }],
    ["a time that is no number", { scheduledFor: Number.NaN }],
    ["an endless time", { scheduledFor: Number.POSITIVE_INFINITY }],
    ["a time at the epoch", { scheduledFor: 0 }],
    ["a stop that is not true", { scheduledFor: "soon", stopped: "yes" }],
    ["text", "Next wakeup scheduled for 00:20:00"],
    ["nothing", null],
  ])(
    "a result with %s is not read, and leaves what is pending",
    (_, response) => {
      const wakeups = new PendingWakeups();
      wakeups.record({ scheduledFor: 1_800_000_000_000 });

      expect(wakeups.record(response)).toBe(false);
      expect(wakeups.times()).toEqual([1_800_000_000_000]);
    },
  );
});
