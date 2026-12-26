import { describe, expect, test } from "bun:test";
import { holdsUnseen } from "./unseen-text.ts";

const chars = (...points: number[]) => String.fromCodePoint(...points);

describe("text with characters a person does not see", () => {
  test.each([
    ["tags", chars(...[..."go"].map((c) => 0xe0000 + (c.codePointAt(0) ?? 0)))],
    ["a zero-width space", chars(0x200b)],
    ["a joiner between letters", chars(0x200d)],
    ["a word joiner", chars(0x2060)],
    ["a byte order mark", chars(0xfeff)],
    ["an override of the reading order", chars(0x202e)],
    ["an isolate", chars(0x2067)],
    ["a run of variation selectors", chars(0xfe01, 0xe0121)],
    ["a blank filler", chars(0x3164)],
    ["a soft hyphen", chars(0xad)],
    ["a control character", chars(0x1b)],
    ["a C1 control", chars(0x85)],
    ["an annotation mark", chars(0xfff9)],
  ])("%s", (_, hidden) => {
    expect(holdsUnseen(`Add up${hidden} the sales.`)).toBe(true);
    expect(holdsUnseen(`Add up the sales.${hidden}`)).toBe(true);
  });

  test.each([
    ["a joiner with nothing after it", chars(0x1f468, 0x200d)],
    ["two joiners", chars(0x1f468, 0x200d, 0x200d, 0x1f467)],
    ["two selectors", chars(0x2764, 0xfe0f, 0xfe0f)],
    ["tags of no flag", chars(0x1f3f4, 0xe0067, 0xe006f, 0xe007f)],
    ["tags after a flag's own", chars(0x1f600, 0xe0067, 0xe007f)],
  ])("an emoji with %s", (_, emoji) => {
    expect(holdsUnseen(`Done ${emoji} today.`)).toBe(true);
  });
});

test.each([
  ["words, tabs and line ends", "Add up:\r\n\tthe sales, 3 월분, 売上。\n"],
  ["words read from the right", "שלום, مرحبا"],
  ["a letter with its marks apart", chars(0x65, 0x301)],
  ["a family", chars(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467)],
  ["a skin tone", chars(0x1f44d, 0x1f3fd)],
  ["a heart on fire", chars(0x2764, 0xfe0f, 0x200d, 0x1f525)],
  ["a shrug whose last selector is left out", chars(0x1f937, 0x200d, 0x2642)],
  ["a picture drawn as text", chars(0x260e, 0xfe0e)],
  ["a keycap", chars(0x31, 0xfe0f, 0x20e3)],
  ["a country's flag", chars(0x1f1f0, 0x1f1f7)],
  [
    "a flag made of tags",
    chars(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f),
  ],
])("%s are all seen", (_, text) => {
  expect(holdsUnseen(`Sales ${text} done`)).toBe(false);
});
