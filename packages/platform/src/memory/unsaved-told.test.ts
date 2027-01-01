import { expect, test } from "bun:test";
import {
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
} from "@werft-ai/contracts";
import { type UnsavedMemoryFile, unsavedMemoryTold } from "./unsaved-told.ts";

const file = (more: Partial<UnsavedMemoryFile> = {}): UnsavedMemoryFile => ({
  path: "team/a.md",
  reason: "size",
  way: null,
  lines: [],
  ...more,
});
const linesOf = (...files: UnsavedMemoryFile[]) =>
  (unsavedMemoryTold(files) ?? "").split("\n").slice(1);

test("every reason a file is not saved for is told beside its name, each in words of its own", () => {
  const reasons = [
    ...MEMORY_HARVEST_REFUSAL_REASON_VALUES,
    ...MEMORY_HARVEST_TURN_REFUSAL_VALUES,
    "held" as const,
  ];
  const told = linesOf(...reasons.map((reason) => file({ reason })));
  expect(told).toHaveLength(reasons.length);
  for (const line of told) {
    expect(line).toMatch(/^- team\/a\.md: [a-z].{20,}\.$/);
    expect(line).not.toContain("undefined");
  }
  expect(new Set(told).size).toBe(reasons.length);
});

test("a secret is told by the lines it is on, and one in another session's version by what was merged", () => {
  expect(linesOf(file({ reason: "secret", lines: [3] }))[0]).toContain(
    "(line 3 of what you wrote)",
  );
  const many = Array.from({ length: 12 }, (_, at) => at + 1);
  expect(linesOf(file({ reason: "secret", lines: many }))[0]).toContain(
    "(lines 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 2 more of what you wrote)",
  );
  expect(linesOf(file({ way: "merged" }))[0]).toContain(
    "merged with another session's changes",
  );
  expect(linesOf(file({ way: "held_apart" }))[0]).toContain(
    "yours is kept apart for a person",
  );
});

test("a name that is not to be said is left out, the folder itself is called that, and files past the first 20 are counted", () => {
  expect(linesOf(file({ path: null }))[0]).toStartWith(
    "- (a file whose name is left out",
  );
  expect(linesOf(file({ path: "(turn)", reason: "path" }))[0]).toStartWith(
    "- (the folder itself): ",
  );
  const told = linesOf(...Array.from({ length: 22 }, () => file()));
  expect(told).toHaveLength(21);
  expect(told[20]).toBe("- and 2 more");
  expect(unsavedMemoryTold([])).toBeNull();
});
