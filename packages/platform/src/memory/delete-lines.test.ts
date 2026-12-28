import { describe, expect, test } from "bun:test";
import { deleteMemoryLines } from "./delete-lines.ts";
import { memoryLineTexts, withoutRemovedLines } from "./removed-lines.ts";

const HEAD = "---\nname: Notes\n---\n";

describe("lines deleted from a memory file", () => {
  test.each([
    ["one line", "- a\n- b\n- c\n", [2], "- a\n- c\n", 1],
    ["two places", "- a\n- b\n- c\n- d\n", [1, 3, 4], "- b\n", 2],
    ["below the front matter", `${HEAD}- a\n- b\n`, [5], `${HEAD}- a\n`, 1],
    ["with no end of line", "- a\n- b", [2], "- a\n", 1],
    [
      "a numbered list goes on counting",
      "3. a\n4. b\n   - of b\n5. c\n\nThen:\n1. d\n",
      [2, 3],
      "3. a\n4. c\n\nThen:\n1. d\n",
      1,
    ],
    [
      "numbers in a code block are no list",
      "1. a\n2. b\n```\n7. x\n```\n",
      [1],
      "1. b\n```\n7. x\n```\n",
      1,
    ],
    [
      "a list nobody took from keeps its numbers",
      "1. a\n1. b\n- c\n",
      [3],
      "1. a\n1. b\n",
      1,
    ],
    [
      "a row of a table",
      "| h |\n| - |\n| a |\n| b |\n",
      [3],
      "| h |\n| - |\n| b |\n",
      1,
    ],
    [
      "the last row takes the head of its table",
      "- x\n\n| h |\n| - |\n| a |\n",
      [5],
      "- x\n\n",
      1,
    ],
  ])("%s", (_name, body, lines, left, parts) => {
    expect(deleteMemoryLines(body, lines)).toEqual({ body: left, parts });
  });

  test("nothing is left of a file with only its front matter", () => {
    expect(deleteMemoryLines(`${HEAD}- a\n\n`, [4])).toEqual({
      body: null,
      parts: 1,
    });
  });

  test.each([
    ["the front matter", `${HEAD}- a\n`, 2],
    ["past the end", "- a\n", 2],
    ["before the start", "- a\n", 0],
  ])("no line of the text: %s", (_name, body, line) => {
    expect(deleteMemoryLines(body, [line])).toBeNull();
  });
});

describe("a session's copy of a file with lines deleted since", () => {
  test("a line is known by what it says, not by its mark or its place", () => {
    expect([
      ...memoryLineTexts("- a\n  * a\n12) a\n# b\n\n---\n```\n| - |\n"),
    ]).toEqual(["a", "# b"]);
  });

  test("what was deleted is left out, what stands is as it stands, and the session's own is kept", () => {
    const removed = new Set(["gone", "back"]);
    expect(
      withoutRemovedLines({
        mine: "1. one\n   - gone\n2. back\n\n- mine\n",
        // Written again since by someone who said it anew.
        current: "- one\n- back\n",
        isRemoved: (text) => removed.has(text),
      }),
    ).toBe("- one\n- back\n\n- mine\n");
  });
});
