import { expect, test } from "bun:test";
import { isRecord } from "./record.ts";

test("a record is an object that is neither null nor an array", () => {
  expect(isRecord({})).toBe(true);
  expect(isRecord(Object.create(null))).toBe(true);
  expect(isRecord([])).toBe(false);
  expect(isRecord([{ a: 1 }])).toBe(false);
  expect(isRecord(null)).toBe(false);
  expect(isRecord(undefined)).toBe(false);
  expect(isRecord("x")).toBe(false);
});
