import { describe, expect, test } from "bun:test";
import {
  type CleanupFacts,
  type CleanupKeep,
  type CleanupState,
  type CleanupVerdict,
  cleanupVerdict,
} from "./cleanup-verdict.ts";

const STATES: readonly CleanupState[] = [
  "none",
  "notified",
  "deleted",
  "purging",
  "purged",
  "restored",
];
const KEEPS: readonly CleanupKeep[] = [
  "none",
  "hidden",
  "person",
  "running",
  "recovery",
  "unanswered_input",
  "open_wait",
];

/** Every combination of what the verdict reads. */
const FACTS: readonly CleanupFacts[] = [false, true].flatMap((on) =>
  STATES.flatMap((state) =>
    [false, true].flatMap((due) =>
      KEEPS.map((keep) => ({ on, state, due, keep })),
    ),
  ),
);

/**
 * The cleanup's transition table, a row each, written apart from the
 * verdict: the first row a session matches wins.
 */
const TABLE: [
  row: string,
  matches: (f: CleanupFacts) => boolean,
  verdict: CleanupVerdict,
][] = [
  [
    "booked, purging or purged already",
    (f) => ["deleted", "purging", "purged"].includes(f.state),
    "none",
  ],
  ["off or not yet due", (f) => !f.on || !f.due, "none"],
  ["due, something keeps it", (f) => f.keep !== "none", "wait"],
  ["due", () => true, "book"],
];

describe("cleanupVerdict, every combination of what it reads", () => {
  test("answers as the transition table, row by row, for all 168", () => {
    expect(FACTS).toHaveLength(2 * 6 * 2 * 7);
    const differing = FACTS.flatMap((f) => {
      const row = TABLE.find(([, matches]) => matches(f));
      const verdict = cleanupVerdict(f);
      return row?.[2] === verdict ? [] : [{ f, row: row?.[0], verdict }];
    });
    expect(differing).toEqual([]);
  });

  test("books 3, waits on 18, and leaves the rest", () => {
    const counts: Record<string, number> = {};
    for (const f of FACTS) {
      const verdict = cleanupVerdict(f);
      counts[verdict] = (counts[verdict] ?? 0) + 1;
    }
    expect(counts).toEqual({ book: 3, wait: 18, none: 147 });
  });

  test("one told by an earlier release, or brought back, is judged as one with no row", () => {
    for (const f of FACTS.filter((f) => f.state === "none")) {
      for (const state of ["restored", "notified"] as const) {
        expect(cleanupVerdict({ ...f, state })).toBe(cleanupVerdict(f));
      }
    }
  });
});
