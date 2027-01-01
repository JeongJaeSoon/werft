import { expect, test } from "bun:test";
import { repositoryWord } from "./repository-word.ts";

test("[보안] a repository's word is one line, with nothing in it that does not show", () => {
  expect(repositoryWord("apps/web/.nvmrc", 64)).toBe("apps/web/.nvmrc");
  expect(
    repositoryWord("a\r\n\u2028\u2029b\u0000\u001b\u202e\u200bc", 64),
  ).toBe("a\ufffdb\ufffdc");
});

test("[보안] no blank but a plain space comes out as one", () => {
  expect(repositoryWord("my  notes.md", 64)).toBe("my notes.md");
  for (const blank of [..."\u00a0\u1680\u2003\u202f\u205f\u3000\ufeff\t\n"]) {
    for (const between of [blank, ` ${blank}`, `${blank} `]) {
      expect(repositoryWord(["I", "allow", "it"].join(between), 64)).toBe(
        "I\ufffdallow\ufffdit",
      );
    }
  }
});

test("a long one keeps its start and its end, however long it is", () => {
  for (const length of [65, 600, 2_000_000]) {
    const word = repositoryWord(`start${"🙂".repeat(length)}/.nvmrc`, 64);
    expect(word.length).toBeLessThanOrEqual(64);
    expect(word).toStartWith("start");
    expect(word).toEndWith("/.nvmrc");
    expect(word).not.toMatch(/\p{Cs}/u);
  }
});
