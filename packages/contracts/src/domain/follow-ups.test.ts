import { describe, expect, test } from "bun:test";
import { TASK_INTERPRETATION_TEXT_MAX } from "../domain/task.ts";
import { SLACK_UNHEARD_REASON_VALUES } from "../surface/slack/slack-audience.ts";
import {
  FOLLOW_UP_CHAIN_HOLD_VALUES,
  FOLLOW_UP_EARLIEST_MINUTES,
  FOLLOW_UP_HOLD_REASON_VALUES,
  FOLLOW_UP_SET_REFUSAL_VALUES,
  followUpDueAt,
  followUpToolArgsSchema,
} from "./follow-ups.ts";

const takes = (args: unknown) => followUpToolArgsSchema.safeParse(args).success;

describe("the follow-up tool's arguments", () => {
  test("a follow-up at any positive time with a note, or a cancel, is taken", () => {
    expect(FOLLOW_UP_EARLIEST_MINUTES).toBe(1);
    for (const args of [
      { action: "set", after_minutes: 10, note: "Is the PR merged?" },
      { action: "set", after_minutes: 0.5, note: "n" },
      { action: "set", after_minutes: 9, note: "n" },
      { action: "set", after_minutes: 10.5, note: "n" },
      { action: "set", after_minutes: 60 * 24 * 30, note: "n" },
      {
        action: "set",
        after_minutes: 10,
        note: "a".repeat(TASK_INTERPRETATION_TEXT_MAX),
      },
      { action: "cancel" },
    ]) {
      expect(takes(args)).toBe(true);
    }
  });

  test("no time after now, no time a date holds, no note, a long note or another field is refused", () => {
    for (const args of [
      { action: "set", after_minutes: 0, note: "n" },
      { action: "set", after_minutes: -10, note: "n" },
      { action: "set", after_minutes: Number.MAX_SAFE_INTEGER, note: "n" },
      { action: "set", after_minutes: 1.5e11, note: "n" },
      { action: "set", after_minutes: "10", note: "n" },
      { action: "set", after_minutes: 10 },
      { action: "set", after_minutes: 10, note: "" },
      { action: "set", after_minutes: 10, note: "   " },
      {
        action: "set",
        after_minutes: 10,
        note: "a".repeat(TASK_INTERPRETATION_TEXT_MAX + 1),
      },
      { action: "set", after_minutes: 10, note: "n", channel: "C1" },
      { action: "cancel", note: "n" },
      { action: "snooze" },
      {},
    ]) {
      expect(takes(args)).toBe(false);
    }
  });
});

describe("when a follow-up wakes", () => {
  const now = Date.UTC(2026, 11, 15, 9);

  test("its time is the minutes after it was set, while a date holds it", () => {
    expect(followUpDueAt(now, 10)?.toISOString()).toBe(
      "2026-12-15T09:10:00.000Z",
    );
    expect(followUpDueAt(now, 1.5e11)).toBeNull();
  });

  test("a time sooner than a minute is raised to one minute; a minute stays", () => {
    expect(followUpDueAt(now, 0.5)?.toISOString()).toBe(
      "2026-12-15T09:01:00.000Z",
    );
    expect(followUpDueAt(now, 0.0001)?.toISOString()).toBe(
      "2026-12-15T09:01:00.000Z",
    );
    expect(followUpDueAt(now, 1)?.toISOString()).toBe(
      "2026-12-15T09:01:00.000Z",
    );
    expect(followUpDueAt(now, 1.00002)?.toISOString()).toBe(
      "2026-12-15T09:01:00.001Z",
    );
  });
});

describe("why a turn may not set one", () => {
  test("the audience reasons are the channel's unheard reasons, word for word", () => {
    for (const reason of SLACK_UNHEARD_REASON_VALUES) {
      expect(FOLLOW_UP_SET_REFUSAL_VALUES).toContain(reason);
    }
  });

  test("a held chain refuses its woken turn's set for the reason it is held", () => {
    expect(FOLLOW_UP_CHAIN_HOLD_VALUES).toEqual([
      "waits_for_person",
      "thread_quiet",
    ]);
    for (const reason of FOLLOW_UP_CHAIN_HOLD_VALUES) {
      expect(FOLLOW_UP_SET_REFUSAL_VALUES).toContain(reason);
      expect(FOLLOW_UP_HOLD_REASON_VALUES).toContain(reason);
    }
  });
});
