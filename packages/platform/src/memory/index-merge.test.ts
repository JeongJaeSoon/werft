import { describe, expect, test } from "bun:test";
import { mergeIndexLines, newIndexLines } from "./index-merge.ts";

// A fixed seed, so a failure names the case that broke.
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const file = (lines: readonly string[]) =>
  lines.length === 0 ? "" : `${lines.join("\n")}\n`;
const lineSet = (text: string) => new Set(text.split("\n").filter(Boolean));

/** Two sessions' edits of one base: each drops some lines and adds its own. */
function edits(seed: number) {
  const next = random(seed);
  const base = Array.from(
    { length: Math.floor(next() * 8) },
    (_, i) => `- base ${i}`,
  );
  const side = (name: string) => {
    const kept = base.filter(() => next() > 0.3);
    const added = Array.from(
      { length: Math.floor(next() * 4) },
      (_, i) => `- ${name} ${i}`,
    );
    return { file: file([...kept, ...added]), added };
  };
  return { base: file(base), a: side("a"), b: side("b") };
}

describe("merging two sessions' changes to the index file", () => {
  test("a line either session added is kept, whichever lands first", () => {
    for (let seed = 1; seed <= 500; seed++) {
      const { base, a, b } = edits(seed);
      const afterA = mergeIndexLines({ current: base, base, mine: a.file });
      const both = mergeIndexLines({ current: afterA, base, mine: b.file });
      for (const line of [...a.added, ...b.added]) {
        expect(lineSet(both).has(line), `seed ${seed}: ${line}`).toBe(true);
      }
    }
  });

  test("both orders end with the same lines", () => {
    for (let seed = 1; seed <= 500; seed++) {
      const { base, a, b } = edits(seed);
      const ab = mergeIndexLines({
        current: mergeIndexLines({ current: base, base, mine: a.file }),
        base,
        mine: b.file,
      });
      const ba = mergeIndexLines({
        current: mergeIndexLines({ current: base, base, mine: b.file }),
        base,
        mine: a.file,
      });
      expect(lineSet(ab), `seed ${seed}`).toEqual(lineSet(ba));
    }
  });

  test("a line one session took out goes, and the rest keep their places", () => {
    expect(
      mergeIndexLines({
        current: "- one\n- two\n- three\n- theirs\n",
        base: "- one\n- two\n- three\n",
        mine: "- one\n- three\n- mine\n",
      }),
    ).toBe("- one\n- three\n- theirs\n- mine\n");
  });

  test("the new lines of a revision are the non-blank ones its previous one lacks", () => {
    expect(newIndexLines("- a\n", "- a\n\n- b\n- b\n")).toEqual(["- b"]);
  });
});
