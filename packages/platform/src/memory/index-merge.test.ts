import { describe, expect, test } from "bun:test";
import { mergeMemoryLines, newIndexLines } from "./index-merge.ts";

type Versions = Parameters<typeof mergeMemoryLines>[0];
const linedUp = (input: Versions) => {
  const both = mergeMemoryLines(input);
  if (both === null) throw new Error("changed too much to be lined up");
  return both;
};
const mergeIndexLines = (input: Versions) => linedUp(input).body;
const unmergedLines = (input: Versions) => linedUp(input).unmerged;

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
      "# Deploys\nFreeze is Thursday.\nOwner is platform.\n",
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
      "# Deploys\nFreeze is Thursday.\nFreeze is Wednesday.\nOwner is ops.\n",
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

  test("a line lands where its session put it, a blank one too, and a line both sessions added at one place stands once", () => {
    expect(
      mergeIndexLines({
        current: "# Deploys\n\nFreeze is Friday.\nTheirs.\n",
        base: "# Deploys\n\nFreeze is Friday.\n",
        mine: "# Deploys\n\nMine, under the heading.\n\nFreeze is Friday.\nTheirs.\n",
      }),
    ).toBe(
      "# Deploys\n\nMine, under the heading.\n\nFreeze is Friday.\nTheirs.\n",
    );
  });

  test("a line this session wrote in two places the other session changed too is named once", () => {
    const input = {
      current: "A by them.\nB by them.\n",
      base: "A.\nB.\n",
      mine: "Same.\nSame.\n",
    };
    expect(mergeIndexLines(input)).toBe(
      "A by them.\nSame.\nB by them.\nSame.\n",
    );
    expect(unmergedLines(input)).toEqual(["Same."]);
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

  test("a 3,000-line file two sessions changed some lines of comes out with each change in its place: no line a session rewrote comes back, and only the lines both rewrote are named", () => {
    const was = Array.from({ length: 3_000 }, (_, i) => `was ${i}`);
    // Twenty lines rewritten, five added and ten taken out.
    const theirs = was.flatMap((line, i) =>
      i >= 100 && i < 120
        ? [`theirs ${i}`]
        : i === 1_500
          ? [line, "t1", "t2", "t3", "t4", "t5"]
          : i >= 2_000 && i < 2_010
            ? []
            : [line],
    );
    // Twenty rewritten, ten of them the other session's too, and three added.
    const mine = was.flatMap((line, i) =>
      i >= 110 && i < 130
        ? [`mine ${i}`]
        : i === 2_500
          ? [line, "m1", "m2", "m3"]
          : [line],
    );
    const both = mergeMemoryLines({
      base: file(was),
      current: file(theirs),
      mine: file(mine),
    });
    const lines = both?.body.split("\n").slice(0, -1) ?? [];
    expect(lines).toHaveLength(3_008);
    expect(lines.filter((line) => line.startsWith("was "))).toHaveLength(2_960);
    expect(lines.slice(98, 112)).toEqual([
      "was 98",
      "was 99",
      "theirs 100",
      "theirs 101",
      "theirs 102",
      "theirs 103",
      "theirs 104",
      "theirs 105",
      "theirs 106",
      "theirs 107",
      "theirs 108",
      "theirs 109",
      "theirs 110",
      "mine 110",
    ]);
    expect(both?.unmerged).toEqual([
      "mine 110",
      "mine 111",
      "mine 112",
      "mine 113",
      "mine 114",
      "mine 115",
      "mine 116",
      "mine 117",
      "mine 118",
      "mine 119",
    ]);
  });

  test("two sessions that each rewrote every line of a 3,000-line file are not lined up: no file is made of them, where one would hold the lines of both twice over", () => {
    const lines = (name: string) =>
      file(Array.from({ length: 3_000 }, (_, i) => `${name} ${i}`));
    expect(
      mergeMemoryLines({
        base: lines("was"),
        current: lines("theirs"),
        mine: lines("mine"),
      }),
    ).toBeNull();
    // Each rewrote every line of 800: within what a merge lines up.
    const short = (name: string) =>
      file(Array.from({ length: 800 }, (_, i) => `${name} ${i}`));
    const both = mergeMemoryLines({
      base: short("was"),
      current: short("theirs"),
      mine: short("mine"),
    });
    expect(both?.body.split("\n")).toHaveLength(1_601);
    expect(both?.unmerged).toHaveLength(800);
  });

  test("lines both sessions put in the place of a blank line are both kept, and none is named", () => {
    const input = {
      base: "# Todo\n\n- call ops\n",
      current: "# Todo\n- theirs\n- call ops\n",
      mine: "# Todo\n- mine\n- call ops\n",
    };
    expect(mergeIndexLines(input)).toBe(
      "# Todo\n- theirs\n- mine\n- call ops\n",
    );
    expect(unmergedLines(input)).toEqual([]);
  });

  test("a line the other session wrote there too is not named, however many more of it this one wrote", () => {
    const input = {
      base: "# Todo\n- TODO\n",
      current: "# Todo\n- done\n",
      mine: "# Todo\n- done\n- done\n- mine\n",
    };
    expect(mergeIndexLines(input)).toBe("# Todo\n- done\n- done\n- mine\n");
    expect(unmergedLines(input)).toEqual(["- mine"]);
  });

  // The slowest of these takes some 15 ms on a developer's machine. CI's
  // runners are about three times slower, which leaves half the limit; the
  // merge before this one took 3.7 s of the control host's one thread.
  test("a 32 KiB file of 16,383 lines is merged, or found too changed to be, within 100 ms whatever its sessions wrote", () => {
    const next = random(7);
    const drawn = (letters: string) =>
      file(
        Array.from(
          { length: 16_383 },
          () => letters[Math.floor(next() * letters.length)] as string,
        ),
      );
    const was = drawn("abcdefghijklmnopqrstuvwxyz");
    const rewritten = (lines: number) => {
      const now = was.split("\n").slice(0, -1);
      for (let n = 0; n < lines; n++) {
        now[Math.floor(next() * now.length)] = "ABCDEFG"[n % 7] as string;
      }
      return file(now);
    };
    const cases: [string, Versions, boolean][] = [
      [
        "three files of two letters, drawn apart",
        { base: drawn("ab"), current: drawn("ab"), mine: drawn("ab") },
        false,
      ],
      [
        "three files that share no line",
        {
          base: drawn("abcdefgh"),
          current: drawn("ijklmnop"),
          mine: drawn("qrstuvwx"),
        },
        false,
      ],
      [
        "600 lines rewritten by each",
        { base: was, current: rewritten(600), mine: rewritten(600) },
        true,
      ],
    ];
    for (const [what, input, lined] of cases) {
      expect(Buffer.byteLength(input.base), what).toBe(32_766);
      let best = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 3; run++) {
        const from = performance.now();
        const both = mergeMemoryLines(input);
        best = Math.min(best, performance.now() - from);
        expect(both !== null, what).toBe(lined);
      }
      expect(best, what).toBeLessThan(100);
    }
  });
});

describe("merging a file whose lines read alike", () => {
  test("one of two lines that read alike is taken out, and only that one goes", () => {
    const input = {
      base: "# Todo\n- TODO\n- call ops\n- TODO\n",
      current: "# Todo\n- TODO\n- call ops\n- TODO\n- theirs\n",
      mine: "# Todo\n- TODO\n- call ops\n",
    };
    expect(mergeIndexLines(input)).toBe(
      "# Todo\n- TODO\n- call ops\n- theirs\n",
    );
    expect(unmergedLines(input)).toEqual([]);
  });

  test("a line added that reads like one the file has is kept beside it", () => {
    const input = {
      base: "# Todo\n- TODO\n- call ops\n",
      current: "# Todo\n- TODO\n- call ops\n- theirs\n",
      mine: "# Todo\n- TODO\n- call ops\n- TODO\n",
    };
    expect(mergeIndexLines(input)).toBe(
      "# Todo\n- TODO\n- call ops\n- theirs\n- TODO\n",
    );
    expect(unmergedLines(input)).toEqual([]);
  });

  test("a line the other session added stays when this one took out a line that reads like it, whichever lands first", () => {
    const base = "# Todo\n- TODO\n- call ops\n";
    const added = "# Todo\n- TODO\n- call ops\n- TODO\n";
    const taken = "# Todo\n- call ops\n";
    for (const input of [
      { base, current: added, mine: taken },
      { base, current: taken, mine: added },
    ]) {
      expect(mergeIndexLines(input)).toBe("# Todo\n- call ops\n- TODO\n");
      expect(unmergedLines(input)).toEqual([]);
    }
  });

  test("one of two lines that read alike, rewritten differently by both, stays in both versions beside the other, and the later one's is named", () => {
    const input = {
      base: "# Todo\n- TODO\n- TODO\n",
      current: "# Todo\n- done by them\n- TODO\n",
      mine: "# Todo\n- done by me\n- TODO\n",
    };
    expect(mergeIndexLines(input)).toBe(
      "# Todo\n- done by them\n- done by me\n- TODO\n",
    );
    expect(unmergedLines(input)).toEqual(["- done by me"]);
  });
});

// A three-way merge written apart from the product's, to hold it against.
// Lines that read alike can be lined up with the base in more than one way,
// so it tries every way and counts lines instead of comparing places.
type ModelEdit = { from: number; to: number; put: string[] };

/** Every way to line `side` up with `base` on a longest run of shared lines. */
function alignments(base: string[], side: string[]): [number, number][][] {
  const known = new Map<number, number>();
  const longest = (i: number, j: number): number => {
    if (i >= base.length || j >= side.length) return 0;
    const key = i * (side.length + 1) + j;
    const seen = known.get(key);
    if (seen !== undefined) return seen;
    const found = Math.max(
      longest(i + 1, j),
      longest(i, j + 1),
      base[i] === side[j] ? 1 + longest(i + 1, j + 1) : 0,
    );
    known.set(key, found);
    return found;
  };
  const ways: [number, number][][] = [];
  const walk = (i: number, j: number, pairs: [number, number][]) => {
    const left = longest(i, j);
    if (left === 0) {
      ways.push(pairs);
      return;
    }
    for (let p = i; p < base.length; p++) {
      for (let q = j; q < side.length; q++) {
        if (base[p] === side[q] && 1 + longest(p + 1, q + 1) === left) {
          walk(p + 1, q + 1, [...pairs, [p, q]]);
        }
      }
    }
  };
  walk(0, 0, []);
  return ways;
}

function modelEdits(
  base: string[],
  side: string[],
  pairs: [number, number][],
): ModelEdit[] {
  const found: ModelEdit[] = [];
  let i = 0;
  let j = 0;
  for (const [p, q] of [...pairs, [base.length, side.length]] as const) {
    if (p > i || q > j) found.push({ from: i, to: p, put: side.slice(j, q) });
    i = p + 1;
    j = q + 1;
  }
  return found;
}

// A base line k is slot 2k + 1 and the gap before it slot 2k: an edit holds
// the slots of the lines it takes out and the gaps between them, or the one
// gap it puts lines in. Two edits meet when they hold a slot together.
const slots = (edit: ModelEdit): number[] =>
  edit.from === edit.to
    ? [2 * edit.from]
    : Array.from(
        { length: 2 * (edit.to - edit.from) - 1 },
        (_, at) => 2 * edit.from + 1 + at,
      );

const count = (lines: readonly string[], text: string) =>
  lines.filter((line) => line === text).length;

/**
 * Whether `result` loses no edit under one way of lining both sides up:
 * every base line either side took out is gone, every line either side put
 * in is there, and only lines both put in where their edits meet may stand
 * once for the two.
 */
function keepsEveryEdit(
  base: string[],
  theirs: ModelEdit[],
  mine: ModelEdit[],
  result: string[],
): boolean {
  const out = new Set<number>();
  for (const edit of [...theirs, ...mine]) {
    for (let at = edit.from; at < edit.to; at++) out.add(at);
  }
  const left = base.filter((_, at) => !out.has(at));
  // Groups of edits that meet, across the two sides.
  const group = new Map<ModelEdit, number>();
  [...theirs, ...mine].forEach((edit, at) => {
    group.set(edit, at);
  });
  for (let again = true; again; ) {
    again = false;
    for (const a of theirs) {
      for (const b of mine) {
        const held = new Set(slots(a));
        if (slots(b).some((slot) => held.has(slot))) {
          const [ga, gb] = [group.get(a) as number, group.get(b) as number];
          if (ga !== gb) {
            for (const [edit, g] of group) {
              if (g === Math.max(ga, gb)) group.set(edit, Math.min(ga, gb));
            }
            again = true;
          }
        }
      }
    }
  }
  const texts = new Set([
    ...base,
    ...result,
    ...theirs.flatMap((edit) => edit.put),
    ...mine.flatMap((edit) => edit.put),
  ]);
  for (const text of texts) {
    const most =
      count(left, text) +
      count(
        theirs.flatMap((edit) => edit.put),
        text,
      ) +
      count(
        mine.flatMap((edit) => edit.put),
        text,
      );
    let alike = 0;
    for (const g of new Set(group.values())) {
      const of = (side: ModelEdit[]) =>
        count(
          side
            .filter((edit) => group.get(edit) === g)
            .flatMap((edit) => edit.put),
          text,
        );
      alike += Math.min(of(theirs), of(mine));
    }
    const has = count(result, text);
    if (has > most || has < most - alike) return false;
  }
  return true;
}

/** Two sessions' edits of one short file whose lines are few and read alike. */
function alikeEdits(seed: number) {
  const next = random(seed);
  const texts = ["- TODO", "- call ops", "- ship"];
  const pick = () => texts[Math.floor(next() * texts.length)] as string;
  const base = Array.from({ length: 3 + Math.floor(next() * 5) }, pick);
  const side = () => {
    const lines = [...base];
    for (let edits = 1 + Math.floor(next() * 3); edits > 0; edits--) {
      const at = Math.floor(next() * (lines.length + 1));
      const roll = next();
      if (roll < 0.35) lines.splice(at, 0, pick());
      else if (roll < 0.7) lines.splice(at, 1);
      else if (at < lines.length) lines[at] = pick();
    }
    return lines;
  };
  return { base, a: side(), b: side() };
}

describe("held against a three-way merge written apart from it", () => {
  test("of 6,000 files whose lines read alike, no merge loses a line either session added or keeps one either took out", () => {
    const lost: number[] = [];
    let alike = 0;
    for (let seed = 1; seed <= 6_000; seed++) {
      const { base, a, b } = alikeEdits(seed);
      const input = { base: file(base), current: file(a), mine: file(b) };
      const result = mergeIndexLines(input).split("\n").slice(0, -1);
      const kept = alignments(base, a).some((theirs) =>
        alignments(base, b).some((mine) =>
          keepsEveryEdit(
            base,
            modelEdits(base, a, theirs),
            modelEdits(base, b, mine),
            result,
          ),
        ),
      );
      if (!kept) lost.push(seed);
      if (
        new Set(base).size < base.length &&
        file(a) !== file(base) &&
        file(b) !== file(base)
      ) {
        alike += 1;
      }
    }
    expect(lost).toEqual([]);
    // Not an empty claim: this many have a repeated line both sessions edited around.
    expect(alike).toBe(4_539);
  });

  test("a file only one session changed is that session's, and no line is named", () => {
    for (let seed = 1; seed <= 4_000; seed++) {
      const { base, a } = alikeEdits(seed);
      const [was, now] = [file(base), file(a)];
      expect(mergeIndexLines({ base: was, current: was, mine: now })).toBe(now);
      expect(mergeIndexLines({ base: was, current: now, mine: was })).toBe(now);
      expect(unmergedLines({ base: was, current: was, mine: now })).toEqual([]);
      expect(unmergedLines({ base: was, current: now, mine: was })).toEqual([]);
    }
  });

  test("the model itself tells a lost edit: a copy not taken out, a copy not added, another session's line taken out", () => {
    const check = (
      base: string[],
      a: string[],
      b: string[],
      result: string[],
    ) =>
      alignments(base, a).some((theirs) =>
        alignments(base, b).some((mine) =>
          keepsEveryEdit(
            base,
            modelEdits(base, a, theirs),
            modelEdits(base, b, mine),
            result,
          ),
        ),
      );
    const [todo, ops, theirs] = ["- TODO", "- call ops", "- theirs"];
    expect(
      check(
        [todo, ops, todo],
        [todo, ops, todo, theirs],
        [todo, ops],
        [todo, ops, todo, theirs],
      ),
    ).toBe(false);
    expect(
      check(
        [todo, ops],
        [todo, ops, theirs],
        [todo, ops, todo],
        [todo, ops, theirs],
      ),
    ).toBe(false);
    expect(check([todo, ops], [todo, ops, todo], [ops], [ops])).toBe(false);
    expect(check([todo, ops], [todo, ops, todo], [ops], [ops, todo])).toBe(
      true,
    );
  });
});
