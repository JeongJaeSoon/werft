import { expect, test } from "bun:test";
import {
  type TextAuthor,
  textAuthorsOf,
  UNKNOWN_AUTHOR,
} from "./turn-text-authors.ts";

const MEMBER: TextAuthor = {
  kind: "slack_user",
  team_id: "T1",
  id: "U1",
  standing: "member",
};

test("a turn's authors read back as they were kept", () => {
  const kept = [MEMBER, UNKNOWN_AUTHOR];
  expect(textAuthorsOf(kept)).toEqual(kept);
  expect(textAuthorsOf([])).toEqual([]);
});

test.each([
  ["no list", "?"],
  ["an element of no shape", [MEMBER, null]],
  ["a kind it does not know", [{ ...MEMBER, kind: "app" }]],
  ["a standing it does not know", [{ ...MEMBER, standing: "owner" }]],
])("%s is one unknown author", (_, stored) => {
  expect(textAuthorsOf(stored)).toEqual([UNKNOWN_AUTHOR]);
});
