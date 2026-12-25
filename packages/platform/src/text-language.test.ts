import { describe, expect, test } from "bun:test";
import { textLanguage } from "./text-language.ts";

describe("which language a text reads as", () => {
  test.each([
    ["결제 시험이 자주 실패해서 원인을 찾아보겠습니다.", "ko"],
    ["決済のテストがよく失敗するので、原因を調べます。", "ja"],
    ["The checkout test is flaky. I can fix it.", "en"],
    // Names of things keep their own script.
    ["handbook 저장소에 CONTRIBUTING.md를 추가하는 PR을 열겠습니다", "ko"],
    ["GitHub Actions の CI を直します", "ja"],
    ["I can fix the 결제 test that fails on main", "en"],
    // Han alone is Japanese here: Korean text is written in Hangul.
    ["配信完了", "ja"],
    ["漢字 병기한 한국어 글입니다", "ko"],
  ] as const)("%s", (text, language) => {
    expect(textLanguage(text)).toBe(language);
  });

  test.each([
    "",
    "PR #512",
    "handbook",
    "https://example.com/a/long/path/of/words",
    "```\nthe code says nothing of it\n```",
    "`bun run typecheck` packages/platform/src/index.ts",
    "<https://example.com|the label of a link>",
  ])("nothing said by %j", (text) => {
    expect(textLanguage(text)).toBeNull();
  });
});
