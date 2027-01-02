import { expect, test } from "bun:test";
import { wordsStandIn } from "./person-words.ts";

test.each([
  ["구글 시트로 만들어 줘", "지난달 매출을 구글 시트로\n만들어 줘!"],
  ["구글시트로", "지난달 매출을 *구글 시트로* 만들어 줘"],
  ["Google Sheets", "put it in google sheets, please"],
  ["営業フォルダに", "先月の売上を「営業」フォルダに入れて"],
  ["グーグルシート", "ｸﾞｰｸﾞﾙｼｰﾄで作って"],
  ["R&D 폴더에", "R&amp;D 폴더에 넣어 줘"],
  // A link by its address, its label or both, as either side writes it.
  ["https://drive.example.com/f/abc", "<https://drive.example.com/f/abc|매출>"],
  ["매출 폴더에", "<https://drive.example.com/f/abc|매출> 폴더에 만들어 줘"],
  ["[매출](https://drive.example.com/f/abc)", "매출 폴더에 만들어 줘"],
  [
    "여기 https://drive.example.com/f/abc",
    "여기 [폴더](https://drive.example.com/f/abc)",
  ],
  ["구글 시트로 만들어 줘", "<@U012ABC> 구글 시트로 만들어 줘"],
])("%p stands in %p", (words, written) => {
  expect(wordsStandIn(words, ["안녕하세요", written])).toBe(true);
});

test.each([
  ["", "아무 말"],
  [" \n*_*…", "아무 말"],
  ["말", "아무 말"],
  ["<@U012ABC>", "<@U012ABC> 표로 만들어 줘"],
  ["보관 폴더에", "지난달 매출을 표로 만들어 줘"],
])("%p does not stand in %p", (words, written) => {
  expect(wordsStandIn(words, [written])).toBe(false);
});

test("words of two messages are no one's words", () => {
  expect(wordsStandIn("보관 폴더에", ["보관", "폴더에"])).toBe(false);
  expect(wordsStandIn("보관 폴더에", [])).toBe(false);
});
