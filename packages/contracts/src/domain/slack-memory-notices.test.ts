import { expect, test } from "bun:test";
import { memoryMovedText } from "./slack-memory-notices.ts";

const LOCALES = ["ko", "en", "ja"] as const;
const PERSON = "Fixture Person";
const TEAM = "Fixture Team";

test("only the words for members say who, how many and where; the plain ones say none of it", () => {
  for (const locale of LOCALES) {
    for (const back of [false, true]) {
      for (const to of [
        { kind: "everyone" },
        { kind: "team", name: TEAM },
      ] as const) {
        const { plain, members } = memoryMovedText(
          locale,
          { person: PERSON, to, count: 37 },
          back,
        );
        expect(plain).not.toMatch(/Fixture|37/);
        expect(members).toContain(PERSON);
        expect(members).toContain("37");
        expect(members?.includes(TEAM)).toBe(to.kind === "team");
      }
    }
  }
});

test("a folder the channel is not told of is told in the plain words alone", () => {
  for (const locale of LOCALES) {
    for (const back of [false, true]) {
      const told = { person: PERSON, to: { kind: "other" }, count: 2 } as const;
      expect(memoryMovedText(locale, told, back)).toEqual({
        plain: memoryMovedText(
          locale,
          { ...told, to: { kind: "everyone" } },
          back,
        ).plain,
        members: null,
      });
    }
  }
});

test("one file is one file", () => {
  const { members } = memoryMovedText("en", {
    person: PERSON,
    to: { kind: "everyone" },
    count: 1,
  });
  expect(members).toContain("1 file learned");
});
