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
function everyFact(): CleanupFacts[] {
  const facts: CleanupFacts[] = [];
  const both = [false, true];
  for (const on of both) {
    for (const state of STATES) {
      for (const noticeDue of both) {
        for (const deleteDue of both) {
          for (const usedSinceNotice of both) {
            for (const noticeSettled of both) {
              for (const deleteAfterPassed of both) {
                for (const keep of KEEPS) {
                  facts.push({
                    on,
                    state,
                    noticeDue,
                    deleteDue,
                    usedSinceNotice,
                    noticeSettled,
                    deleteAfterPassed,
                    keep,
                  });
                }
              }
            }
          }
        }
      }
    }
  }
  return facts;
}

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
    "deleted, purging or purged: not this pass's",
    (f) => ["deleted", "purging", "purged"].includes(f.state),
    "none",
  ],
  [
    "no row or restored, off or not yet due",
    (f) => f.state !== "notified" && (!f.on || !f.noticeDue),
    "none",
  ],
  [
    "no row or restored, due, something keeps it",
    (f) => f.state !== "notified" && f.keep !== "none",
    "wait",
  ],
  ["no row or restored, due", (f) => f.state !== "notified", "notify"],
  [
    "notified, turned off, used again or no longer due",
    (f) => !f.on || f.usedSinceNotice || !f.noticeDue,
    "release",
  ],
  ["notified, something keeps it", (f) => f.keep !== "none", "wait"],
  [
    "notified, settled, its days out and unused the whole period",
    (f) => f.noticeSettled && f.deleteAfterPassed && f.deleteDue,
    "delete",
  ],
  ["anything else", () => true, "none"],
];

describe("cleanupVerdict, every combination of what it reads", () => {
  const facts = everyFact();
  const notKept = (f: CleanupFacts) => f.keep === "none";

  test("answers as the transition table, row by row, for all 2688", () => {
    expect(facts).toHaveLength(2 * 6 * 2 * 2 * 2 * 2 * 2 * 7);
    const differing = facts.flatMap((f) => {
      const row = TABLE.find(([, matches]) => matches(f));
      const verdict = cleanupVerdict(f);
      return row?.[2] === verdict ? [] : [{ f, row: row?.[0], verdict }];
    });
    expect(differing).toEqual([]);
  });

  test("tells 32, waits on 240, lets 392 go, deletes 1, and leaves the rest", () => {
    const counts: Record<string, number> = {};
    for (const f of facts) {
      const verdict = cleanupVerdict(f);
      counts[verdict] = (counts[verdict] ?? 0) + 1;
    }
    expect(counts).toEqual({
      notify: 32,
      wait: 240,
      release: 392,
      delete: 1,
      none: 2023,
    });
  });

  test("with the period off nothing is told or deleted, and a notice is let go", () => {
    for (const f of facts.filter((f) => !f.on)) {
      expect(["none", "release"]).toContain(cleanupVerdict(f));
      if (f.state === "notified") expect(cleanupVerdict(f)).toBe("release");
    }
  });

  test("deletes only a session told before, never one with no row or restored", () => {
    for (const f of facts) {
      if (cleanupVerdict(f) === "delete") expect(f.state).toBe("notified");
    }
  });

  test("never tells or deletes a session something keeps, whatever keeps it", () => {
    for (const f of facts.filter((f) => !notKept(f))) {
      expect(["notify", "delete"]).not.toContain(cleanupVerdict(f));
    }
    for (const keep of KEEPS.filter((k) => k !== "none")) {
      const due: CleanupFacts = {
        on: true,
        state: "none",
        noticeDue: true,
        deleteDue: true,
        usedSinceNotice: false,
        noticeSettled: true,
        deleteAfterPassed: true,
        keep,
      };
      expect(cleanupVerdict(due)).toBe("wait");
      expect(cleanupVerdict({ ...due, state: "notified" })).toBe("wait");
    }
  });

  test("a session spoken to after its notice is let go, not deleted", () => {
    for (const f of facts) {
      if (f.state === "notified" && f.usedSinceNotice) {
        expect(cleanupVerdict(f)).toBe("release");
      }
    }
  });

  test("no deletion before the notice settled and its days ran out, or within the period", () => {
    for (const f of facts) {
      if (!f.noticeSettled || !f.deleteAfterPassed || !f.deleteDue) {
        expect(cleanupVerdict(f)).not.toBe("delete");
      }
    }
  });

  test("a restored session is judged as one with no row, from when it was restored", () => {
    for (const f of facts.filter((f) => f.state === "none")) {
      expect(cleanupVerdict({ ...f, state: "restored" })).toBe(
        cleanupVerdict(f),
      );
    }
  });
});
