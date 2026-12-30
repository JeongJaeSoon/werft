import { describe, expect, test } from "bun:test";
import { mergeMemoryLines } from "./index-merge.ts";
import { alikeLines } from "./line-likeness.ts";
import {
  followMemoryLines,
  goneMemoryLines,
  hiddenMemoryLines,
  knownMemoryLines,
  MarkedLines,
  type MemoryLine,
  memoryBodyOf,
  memoryLinesOf,
  shownMemoryBody,
  storedLineSessions,
} from "./line-sessions.ts";
import { memoryLineTexts } from "./removed-lines.ts";

type Files = Record<string, MemoryLine[]>;
const NOBODY: ReadonlySet<string> = new Set();
const body = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");

/** The folder once `who` left its files as `after`, having been shown all. */
function turn(
  before: Files,
  who: string | null,
  after: Record<string, string>,
) {
  const said = memoryLineTexts(Object.values(after).join("\n"));
  const files = Object.values(before);
  return Object.fromEntries(
    Object.entries(after).map(([path, next]) => [
      path,
      followMemoryLines({
        next: next.split("\n"),
        current: before[path] ?? [],
        leftOut: NOBODY,
        before: {
          known: knownMemoryLines(files.map((lines) => ({ lines }))),
          gone: files.flatMap((lines) => goneMemoryLines(lines, said)),
        },
        who,
      }),
    ]),
  );
}

const shown = (files: Files, ...hidden: string[]) =>
  Object.values(files)
    .flatMap((lines) => shownMemoryBody(lines, new Set(hidden)) ?? [])
    .join("");

const REFUND = "- Refunds are taken for 14 days after the payment";
const PART = "- Hand partial refunds to the settlement helper";

describe("what a line is from", () => {
  type Step = [who: string | null, after: Record<string, string>];
  test.each<[string, Step[], string[], string]>([
    [
      "a line another session added stays",
      [
        ["A", { r: body(REFUND) }],
        ["B", { r: body(REFUND, PART) }],
      ],
      ["A"],
      body(PART),
    ],
    [
      "a number another session changed goes too",
      [
        ["A", { r: body(REFUND) }],
        ["B", { r: body(REFUND.replace("14", "7")) }],
      ],
      ["A"],
      "",
    ],
    [
      "a line moved to another file goes too",
      [
        ["A", { r: body(REFUND) }],
        ["B", { r: "", policy: body(REFUND, PART) }],
      ],
      ["A"],
      body(PART),
    ],
    [
      "a file put in another order goes line by line",
      [
        ["A", { r: body(REFUND, "- Put the order number in every answer") }],
        [
          "B",
          {
            r: body(
              "* Put the order number in every answer",
              PART,
              REFUND.replace("-", "*"),
            ),
          },
        ],
      ],
      ["A"],
      body(PART),
    ],
    [
      "a line that was there stays when the later session is hidden",
      [
        ["A", { r: body(REFUND) }],
        ["B", { r: body(PART, REFUND) }],
      ],
      ["B"],
      body(REFUND),
    ],
    [
      "a line a person changed goes too",
      [
        ["A", { r: body(REFUND) }],
        [null, { r: body(REFUND.replace("14", "30")) }],
      ],
      ["A"],
      "",
    ],
    [
      "and once an agent changed that again",
      [
        ["A", { r: body(REFUND) }],
        [null, { r: body(REFUND.replace("14", "30")) }],
        ["B", { r: body(REFUND.replace("14 days", "30 days alone")) }],
      ],
      ["A"],
      "",
    ],
    [
      "a line a person added stays",
      [
        ["A", { r: body(REFUND) }],
        [null, { r: body(REFUND, "- Weekend mail waits until Monday") }],
      ],
      ["A"],
      body("- Weekend mail waits until Monday"),
    ],
    [
      "a line two sessions made stays away while either is hidden",
      [
        ["A", { r: body(REFUND) }],
        ["B", { r: body(REFUND.replace("14", "7")) }],
      ],
      ["B"],
      "",
    ],
    [
      "a line split in two goes whole",
      [
        [
          "A",
          {
            r: body(
              "- Refunds run 14 days, hand partial refunds to the settlement helper",
            ),
          },
        ],
        ["B", { r: body("- Refunds run 14 days", PART) }],
      ],
      ["A"],
      "",
    ],
    [
      "a line in the place of one with nothing in common stays",
      [
        ["A", { r: body(REFUND) }],
        ["B", { r: body("- We ship every Thursday afternoon") }],
      ],
      ["A"],
      body("- We ship every Thursday afternoon"),
    ],
  ])("%s", (_, steps, hidden, left) => {
    let files: Files = {};
    for (const [who, after] of steps) files = turn(files, who, after);
    expect(shown(files, ...hidden)).toBe(left);
    // Shown whole again once nobody of theirs is hidden.
    expect(shown(files)).toBe(Object.values(steps.at(-1)?.[1] ?? {}).join(""));
  });

  test("a line of its own for a file with nothing to tell it by follows all that wrote the file", () => {
    const [line] = followMemoryLines({
      next: [REFUND],
      current: [],
      leftOut: NOBODY,
      before: { known: new Map(), gone: [] },
      who: "C",
      unknown: ["A", "B", "C"],
    });
    expect(line?.of).toEqual(["A", "B", "C"]);
  });

  test("is kept beside the body, each line at its place", () => {
    const lines: MemoryLine[] = [
      { text: "# Refunds", of: ["A"] },
      { text: "", of: [] },
      { text: REFUND, of: ["B", "A"] },
      { text: PART, of: ["B"], again: true },
      { text: "", of: [] },
    ];
    const stored = storedLineSessions(lines);
    expect(stored.sessions).toEqual(["A", "B"]);
    expect(memoryLinesOf(memoryBodyOf(lines), stored)).toEqual(lines);
  });
});

describe("a file with lines left out", () => {
  const line = (text: string, ...of: string[]): MemoryLine => ({ text, of });
  const FILE = [
    line("---"),
    line("name: Refunds", "B"),
    line("description: what Mina asked", "A"),
    line("---"),
    line(REFUND, "A"),
    line(PART, "B"),
    line(""),
  ];

  test("keeps its name when only its description is hidden", () => {
    expect(shownMemoryBody(FILE, new Set(["A"]))).toBe(
      body("---", "name: Refunds", "---", PART),
    );
  });

  test("has no head once all of it is hidden", () => {
    const file = [...FILE];
    file[1] = line("name: Refunds", "A");
    expect(shownMemoryBody(file, new Set(["A"]))).toBe(body(PART));
  });

  test("is not there once no line of its text is shown", () => {
    const file = [...FILE];
    file[5] = line("");
    expect(shownMemoryBody(file, new Set(["A"]))).toBeNull();
  });

  /** The file after a session that was not shown A's lines left it as `mine`. */
  const handedIn = (from: MemoryLine[], mine: string, who = "C") => {
    const leftOut = new Set(["A"]);
    const marked = new MarkedLines(leftOut);
    const next = marked.read(marked.putBack(from, mine, mergeMemoryLines));
    return followMemoryLines({
      next,
      current: from,
      leftOut,
      before: {
        known: new Map(),
        gone: goneMemoryLines(from, memoryLineTexts(mine), leftOut),
      },
      who,
    });
  };

  test("keeps them where they stood when a session changes the rest", () => {
    const after = handedIn(
      FILE,
      body("---", "name: Refunds", "---", PART, "- Ship on Thursdays"),
    );
    expect(memoryBodyOf(after)).toBe(
      body(
        "---",
        "name: Refunds",
        "description: what Mina asked",
        "---",
        REFUND,
        PART,
        "- Ship on Thursdays",
      ),
    );
    expect(after.map(({ of }) => of.join())).toEqual([
      "",
      "B",
      "A",
      "",
      "A",
      "B",
      "C",
      "",
    ]);
  });

  test("keeps them when a session takes all it was shown out", () => {
    expect(memoryBodyOf(hiddenMemoryLines(FILE, new Set(["A"])))).toBe(
      body("---", "description: what Mina asked", "---", REFUND),
    );
  });

  test("shows a fact told again, once where it reads the same as the hidden one, and both where it does not", () => {
    const start = [line(REFUND, "A"), line(PART, "B"), line("")];
    const same = handedIn(start, body(REFUND, PART));
    expect(shownMemoryBody(same, new Set(["A"]))).toBe(body(REFUND, PART));
    expect(shownMemoryBody(same, NOBODY)).toBe(body(REFUND, PART));
    const other = REFUND.replace("14", "7");
    const both = handedIn(start, body(other, PART));
    expect(shownMemoryBody(both, new Set(["A"]))).toBe(body(other, PART));
    expect(shownMemoryBody(both, NOBODY)).toBe(body(REFUND, other, PART));
  });
});

test("two lines read alike by half of their words or characters, and any two past the steps", () => {
  const alike = alikeLines();
  expect(alike("환불은 14일까지 받는다", "환불은 7일까지만 받아요")).toBe(true);
  expect(alike("환불은 14일까지 받는다", "배포는 목요일 오후에")).toBe(false);
  expect(alike("Refunds run 14 days", "We ship on Thursdays")).toBe(false);
  for (let at = 0; at < 100_000; at++) alike("a", "b");
  expect(alike("Refunds run 14 days", "We ship on Thursdays")).toBe(true);
});
