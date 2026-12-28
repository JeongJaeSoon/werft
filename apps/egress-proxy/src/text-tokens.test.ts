import { expect, test } from "bun:test";
import { textTokens } from "./text-tokens.ts";

// A byte of UTF-8 each, but for the letters of what is written as a word.
test.each([
  ["", 0],
  ["delivery", 6],
  ["The goods", 2 + 4],
  ["a b c", 3],
  ["SUPPLY", 6],
  ["xkq", 3],
  ["bcdfgha", 7],
  ["2026-12-29", 10],
  ["a  1", 1 + 2 + 1],
  ["é", 2],
  ["납품", 6],
  ["\u{1F600}", 6],
])("%p is counted as %i", (text, tokens) => {
  expect(textTokens(text)).toBe(tokens);
});
