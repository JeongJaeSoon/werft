import { expect, test } from "bun:test";
import {
  captureBudgetMs,
  END_REPORT_MS,
  INTERRUPT_CAPTURE_MS,
} from "./yield-preflight.ts";

/** The budget with `leftMs` of the drain to go. */
const budget = (leftMs: number) =>
  captureBudgetMs({}, performance.now() + leftMs);

test("a capture gets all a drain has left but the end report, and half once that is less", () => {
  expect(captureBudgetMs({})).toBe(INTERRUPT_CAPTURE_MS);
  expect(budget(INTERRUPT_CAPTURE_MS + END_REPORT_MS + 1_000)).toBe(
    INTERRUPT_CAPTURE_MS,
  );
  // A capture longer than half of what is left still has its time.
  expect(budget(20_000)).toBeGreaterThan(20_000 - END_REPORT_MS - 100);
  expect(budget(20_000)).toBeLessThanOrEqual(20_000 - END_REPORT_MS);
  expect(budget(6_000)).toBeGreaterThan(2_900);
  expect(budget(6_000)).toBeLessThanOrEqual(3_000);
});
