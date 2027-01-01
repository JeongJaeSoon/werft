import { expect, test } from "bun:test";
import { repositoryWord } from "./repository-word.ts";

test("[보안] a repository's word is one line, with nothing in it that does not show", () => {
  expect(repositoryWord("apps/web/.nvmrc", 64)).toBe("apps/web/.nvmrc");
  expect(
    repositoryWord("a\r\n\u2028\u2029b\u0000\u001b\u202e\u200bc", 64),
  ).toBe("a b c");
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
