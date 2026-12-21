import { describe, expect, test } from "bun:test";
import { addBusinessDays } from "./slack-uninstall-deadline.ts";

const friday = new Date("2026-12-04T18:00:00.000Z");

describe("addBusinessDays", () => {
  test("counts from a Friday past the weekend", () => {
    expect(addBusinessDays(friday, 1).toISOString()).toBe(
      "2026-12-07T18:00:00.000Z",
    );
  });

  test("counts 14 business days across two weekends and no holidays", () => {
    expect(addBusinessDays(friday, 14).toISOString()).toBe(
      "2026-12-24T18:00:00.000Z",
    );
  });

  test("an event on a weekend starts counting on Monday", () => {
    const saturday = new Date("2026-12-05T00:00:00.000Z");
    expect(addBusinessDays(saturday, 1).toISOString()).toBe(
      "2026-12-07T00:00:00.000Z",
    );
  });
});
