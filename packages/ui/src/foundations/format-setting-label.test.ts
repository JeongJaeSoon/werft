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

  test("leaves a name of another shape as it came", () => {
    expect(formatSettingLabel("2026-11-12T03:04:23.000Z")).toBe(
      "2026-11-12T03:04:23.000Z",
    );
    expect(formatSettingLabel("")).toBe("");
  });
});
