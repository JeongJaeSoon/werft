import { describe, expect, test } from "bun:test";

import { formatSettingLabel } from "./format-timestamp.ts";

describe("formatSettingLabel", () => {
  test("reads the server's Seoul second as the date and minute it was saved", () => {
    expect(formatSettingLabel("2026-11-12_03:04:23", "ko")).toBe(
      "11월 12일 03:04",
    );
  });

  test("keeps two saves in one second apart", () => {
    expect(formatSettingLabel("2026-11-12_03:04:23-2", "ko")).toBe(
      "11월 12일 03:04 (2)",
    );
  });

  test.each([
    ["ko", "11월 12일 03:04:23"],
    ["ja", "11月12日 3:04:23"],
    ["en", "Nov 12, 3:04:23 AM"],
  ] as const)(
    "says the second in %s when a neighbour shares the minute",
    (locale, expected) => {
      expect(
        formatSettingLabel("2026-11-12_03:04:23", locale, [
          "2026-11-12_03:04:23",
          "2026-11-12_03:04:50",
        ]),
      ).toBe(expected);
    },
  );

  test("keeps the minute when neighbours differ by it or only by a tie", () => {
    expect(
      formatSettingLabel("2026-11-12_03:04:23", "ko", [
        "2026-11-12_03:04:23",
        "2026-11-12_03:04:23-2",
        "2026-11-12_03:05:23",
      ]),
    ).toBe("11월 12일 03:04");
  });

  test("leaves a name of another shape as it came", () => {
    expect(formatSettingLabel("2026-11-12T03:04:23.000Z")).toBe(
      "2026-11-12T03:04:23.000Z",
    );
    expect(formatSettingLabel("")).toBe("");
  });
});
