import { describe, expect, test } from "bun:test";
import {
  mergeIndexLines,
  newIndexLines,
  unmergedLines,
} from "./index-merge.ts";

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

/**
 * Two sessions' edits of one topic file: each takes some lines out, adds
 * its own, and rewrites some lines of the base in place.
 */
function topicEdits(seed: number) {
  const next = random(seed);
  const base = [
    "---",
    "name: deploys",
    "---",
    "",
    ...Array.from({ length: Math.floor(next() * 8) }, (_, i) => `base ${i}.`),
  ];
  const side = (name: string) => {
    const written: string[] = [];
    const lines = base.flatMap((line, i) => {
      if (i < 4) return [line];
      const roll = next();
      if (roll < 0.2) return [];
      if (roll < 0.4) {
        written.push(`${name} rewrote ${i}.`);
        return [`${name} rewrote ${i}.`];
      }
      return [line];
    });
    const added = Array.from(
      { length: Math.floor(next() * 4) },
      (_, i) => `${name} added ${i}.`,
    );
    return {
      file: file([...lines, ...added]),
      written: [...written, ...added],
    };
  };
  return { base: file(base), a: side("a"), b: side("b") };
}

describe("merging two sessions' changes to a topic file", () => {
  const base = "# Deploys\nFreeze is Friday.\nOwner is ops.\n";
  const thursday = "# Deploys\nFreeze is Thursday.\nOwner is ops.\n";
  const platform = "# Deploys\nFreeze is Friday.\nOwner is platform.\n";
  const wednesday = "# Deploys\nFreeze is Wednesday.\nOwner is ops.\n";

  test("different lines changed by each session both stay, whichever lands first", () => {
    // The first to land is stored as it is; the second is merged into it.
    expect(mergeIndexLines({ current: thursday, base, mine: platform })).toBe(
      "# Deploys\nFreeze is Thursday.\nOwner is platform.\n",
    );
    expect(mergeIndexLines({ current: platform, base, mine: thursday })).toBe(
      "# Deploys\nOwner is platform.\nFreeze is Thursday.\n",
    );
    expect(unmergedLines({ current: thursday, base, mine: platform })).toEqual(
      [],
    );
    expect(unmergedLines({ current: platform, base, mine: thursday })).toEqual(
      [],
    );
  });

  test("one line changed differently by both stays in both versions, and the later one's is named", () => {
    expect(mergeIndexLines({ current: thursday, base, mine: wednesday })).toBe(
      "# Deploys\nFreeze is Thursday.\nOwner is ops.\nFreeze is Wednesday.\n",
    );
    expect(unmergedLines({ current: thursday, base, mine: wednesday })).toEqual(
      ["Freeze is Wednesday."],
    );
    expect(unmergedLines({ current: wednesday, base, mine: thursday })).toEqual(
      ["Freeze is Thursday."],
    );
    // Of two neighbouring lines this session rewrote, only the one the
    // other session rewrote too.
    expect(
      unmergedLines({
        current: thursday,
        base,
        mine: "# Deploys\nFreeze is Wednesday.\nOwner is platform.\n",
      }),
    ).toEqual(["Freeze is Wednesday."]);
    // The other session took the line out, this one rewrote it.
    expect(
      unmergedLines({
        current: "# Deploys\nOwner is ops.\n",
        base,
        mine: thursday,
      }),
    ).toEqual(["Freeze is Thursday."]);
  });

  test("a line only added, only taken out, changed by one session alone, or changed the same way by both is not unmerged", () => {
    const theirs = "# Deploys\nFreeze is Friday.\nOwner is ops.\nTheirs.\n";
    for (const [what, mine, current] of [
      ["only added", `${base}Mine.\n`, theirs],
      ["only taken out", "# Deploys\nOwner is ops.\n", theirs],
      [
        "both took the same line out",
        "# Deploys\nOwner is ops.\n",
        "# Deploys\nOwner is ops.\nTheirs.\n",
      ],
      ["changed by this session alone", thursday, theirs],
      ["changed by the other alone", `${base}Mine.\n`, thursday],
      ["changed the same way by both", thursday, thursday],
      ["the other left the file as it was", wednesday, base],
    ] as const) {
      expect(unmergedLines({ current, base, mine }), what).toEqual([]);
    }
  });

  test("lines are a set: an added line lands at the end, and one the file already has, a blank one included, is not added again", () => {
    expect(
      mergeIndexLines({
        current: "# Deploys\n\nFreeze is Friday.\nTheirs.\n",
        base: "# Deploys\n\nFreeze is Friday.\n",
        mine: "# Deploys\n\nMine, under the heading.\n\nFreeze is Friday.\nTheirs.\n",
      }),
    ).toBe(
      "# Deploys\n\nFreeze is Friday.\nTheirs.\nMine, under the heading.\n",
    );
  });

  test("a line either session added or rewrote is kept, whichever lands first", () => {
    for (let seed = 1; seed <= 500; seed++) {
      const { base, a, b } = topicEdits(seed);
      for (const [first, second] of [
        [a, b],
        [b, a],
      ] as const) {
        const both = mergeIndexLines({
          current: first.file,
          base,
          mine: second.file,
        });
        for (const line of [...a.written, ...b.written]) {
          expect(lineSet(both).has(line), `seed ${seed}: ${line}`).toBe(true);
        }
      }
    }
  });

  test("both orders end with the same lines", () => {
    for (let seed = 1; seed <= 500; seed++) {
      const { base, a, b } = topicEdits(seed);
      const ab = mergeIndexLines({ current: a.file, base, mine: b.file });
      const ba = mergeIndexLines({ current: b.file, base, mine: a.file });
      expect(lineSet(ab), `seed ${seed}`).toEqual(lineSet(ba));
    }
  });

  test("every unmerged line is one this session wrote and the file did not have, and none when the other session left the file as it was", () => {
    for (let seed = 1; seed <= 500; seed++) {
      const { base, a, b } = topicEdits(seed);
      const unmerged = unmergedLines({ current: a.file, base, mine: b.file });
      for (const line of unmerged) {
        expect(b.written.includes(line), `seed ${seed}: ${line}`).toBe(true);
        expect(lineSet(a.file).has(line), `seed ${seed}: ${line}`).toBe(false);
      }
      expect(unmergedLines({ current: base, base, mine: b.file })).toEqual([]);
    }
  });

  test("files too large to align line by line are one change: more lines are named, none is lost", () => {
    const lines = (name: string) =>
      file(Array.from({ length: 2_100 }, (_, i) => `${name} ${i}`));
    const [was, mine] = [lines("was"), lines("mine")];
    expect(unmergedLines({ current: was, base: was, mine })).toEqual([]);
    const named = unmergedLines({ current: lines("theirs"), base: was, mine });
    expect(named).toHaveLength(2_100);
    expect(named[0]).toBe("mine 0");
  });
});
