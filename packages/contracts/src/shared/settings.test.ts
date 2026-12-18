import { describe, expect, test } from "bun:test";
import {
  integerSetting,
  positiveNumberSetting,
  REMOVED_TIMER_SETTINGS,
  removedTimerSettingsWarning,
  settingProblems,
} from "./settings.ts";

describe("removedTimerSettingsWarning", () => {
  test("names the removed settings that are set, in one line, never a value", () => {
    expect(REMOVED_TIMER_SETTINGS).toHaveLength(31);
    expect(removedTimerSettingsWarning({})).toBeUndefined();
    expect(
      removedTimerSettingsWarning({
        SCHEDULER_INTERVAL_SEC: "7",
        WORKER_CLAIM_TIMEOUT_SEC: "93",
        WORKER_MAX_TURN_SEC: "60",
      }),
    ).toBe(
      "Ignored removed settings: SCHEDULER_INTERVAL_SEC, WORKER_CLAIM_TIMEOUT_SEC",
    );
  });

  test.each(["true", "1", "maybe"])(
    "the turn dispatch switch left set to %j is named, without its value",
    (value) => {
      const warning = removedTimerSettingsWarning({
        CONVERSATION_TURN_DISPATCH: value,
      });
      expect(warning).toBe(
        "Ignored removed settings: CONVERSATION_TURN_DISPATCH",
      );
      expect(warning).not.toContain(value);
    },
  );

  test("a blank one, as Compose passes an unset variable, is not named", () => {
    expect(
      removedTimerSettingsWarning({ TRACE_FENCED_GRACE_SEC: "" }),
    ).toBeUndefined();
  });
});

describe("integerSetting", () => {
  test("unset takes the default, or is required without one", () => {
    expect(integerSetting({}, "N", { min: 1, default: 5 })).toBe(5);
    expect(() => integerSetting({}, "N", { min: 1 })).toThrow("N is required");
  });

  test("a blank is a wrong value, never the default", () => {
    for (const blank of ["", "  "]) {
      expect(() =>
        integerSetting({ N: blank }, "N", { min: 0, default: 5 }),
      ).toThrow("N must be a non-negative integer");
    }
  });

  test("names the range it wanted, never the value", () => {
    expect(() => integerSetting({ N: "0" }, "N", { min: 1 })).toThrow(
      "N must be a positive integer",
    );
    expect(() => integerSetting({ N: "1.5" }, "N", { min: 0 })).toThrow(
      "N must be a non-negative integer",
    );
    expect(() => integerSetting({ N: "11" }, "N", { min: 0, max: 10 })).toThrow(
      "N must be an integer from 0 to 10",
    );
    expect(() =>
      integerSetting({ N: "9007199254740993" }, "N", { min: 1 }),
    ).toThrow("N must be a positive integer");
    expect(integerSetting({ N: "10" }, "N", { min: 0, max: 10 })).toBe(10);
  });
});

describe("positiveNumberSetting", () => {
  test("takes fractions and refuses zero, blanks and non-finite values", () => {
    expect(positiveNumberSetting({ N: "0.5" }, "N")).toBe(0.5);
    expect(positiveNumberSetting({}, "N", { default: 2 })).toBe(2);
    for (const value of ["0", "-1", "", "Infinity", "abc"]) {
      expect(() => positiveNumberSetting({ N: value }, "N")).toThrow(
        "N must be a positive number",
      );
    }
    expect(() => positiveNumberSetting({ N: "11" }, "N", { max: 10 })).toThrow(
      "N must be a positive number up to 10",
    );
  });
});

test("settingProblems keeps every problem in the order read", () => {
  const { problems, read } = settingProblems();
  expect(read(() => integerSetting({}, "A", { min: 1 }))).toBeUndefined();
  expect(read(() => integerSetting({ B: "2" }, "B", { min: 1 }))).toBe(2);
  expect(read(() => positiveNumberSetting({ C: "0" }, "C"))).toBeUndefined();
  expect(problems).toEqual(["A is required", "C must be a positive number"]);
});
