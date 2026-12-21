import { describe, expect, test } from "bun:test";
import { findMutants } from "../scripts/mutate-check.ts";

const flipped = (source: string) =>
  findMutants("sample.ts", source).map(({ text }) => text);

describe("scripts/mutate-check.ts findMutants", () => {
  test("flips each comparison and boolean operator", () => {
    const pairs = [
      ["a === b;", "a !== b;"],
      ["a !== b;", "a === b;"],
      ["a == b;", "a != b;"],
      ["a != b;", "a == b;"],
      ["a < b;", "a >= b;"],
      ["a >= b;", "a < b;"],
      ["a > b;", "a <= b;"],
      ["a <= b;", "a > b;"],
      ["a && b;", "a || b;"],
      ["a || b;", "a && b;"],
      ["!a;", "a;"],
    ];
    for (const [source, mutant] of pairs) {
      expect(flipped(source as string)).toEqual([mutant as string]);
    }
  });

  test("lists several operators in source order", () => {
    expect(flipped("a < b && c;")).toEqual(["a >= b && c;", "a < b || c;"]);
  });

  test("leaves strings, comments, types and other operators alone", () => {
    const source = `const a: Array<string> = ["x === y"]; // a && b
const c = d! ?? e + f;`;
    expect(flipped(source)).toEqual([]);
  });
});
