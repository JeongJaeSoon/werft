import { describe, expect, test } from "bun:test";
import { UNRESTORED_PATH_PATTERN, unrestoredPathsOf } from "./neutral-event.ts";

// Slack shows a name inside backticks, and an engine reads it as text: a name
// that holds one of these could close the code span or read as markup.
const MARKUP_NAMES = [
  "a`b.txt",
  "```x",
  "<!channel>.txt",
  "<@U0ADA>",
  "<http://evil.com|x>",
  "*b*.txt",
  "~s~.txt",
  // One bracket alone: a pattern that lets either through still refuses the
  // pairs above by the other, so each needs a name of its own.
  "<a",
  "a>",
];

describe("UNRESTORED_PATH_PATTERN", () => {
  for (const name of MARKUP_NAMES) {
    test(`refuses ${JSON.stringify(name)}`, () => {
      expect(UNRESTORED_PATH_PATTERN.test(name)).toBe(false);
    });
  }

  test("accepts plain names", () => {
    for (const name of ["dist/", "@channel.txt", "_it_.txt", "a.b@c.com"]) {
      expect(UNRESTORED_PATH_PATTERN.test(name)).toBe(true);
    }
  });
});

describe("unrestoredPathsOf", () => {
  test("drops names with markup from the list and still counts them", () => {
    expect(
      unrestoredPathsOf({
        type: "system",
        subtype: "workspace_paths_not_restored",
        paths: ["dist/", ...MARKUP_NAMES],
        count: MARKUP_NAMES.length + 1,
      }),
    ).toEqual({ paths: ["dist/"], count: MARKUP_NAMES.length + 1 });
  });
});
