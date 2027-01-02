import { expect, test } from "bun:test";
import { textWithFileNames } from "@werft-ai/contracts";
import { typedWords, wordsStandIn } from "./person-words.ts";

test.each([
  ["the name of a file", textWithFileNames("표로 줘", ["보관 폴더에.xlsx"])],
  ["a message of files alone", textWithFileNames("", ["보관 폴더에.xlsx"])],
  [
    "a file of a message before another",
    `${textWithFileNames("하나", ["보관 폴더에.xlsx"])}\n\n둘`,
  ],
  ["a quote", "> 보관 폴더에 넣어 줘\n\n표로 줘"],
  ["a quote as Slack keeps it", "&gt; 보관 폴더에 넣어 줘\n표로 줘"],
  ["a quote in a list", "- > 보관 폴더에\n표로 줘"],
  ["a quote of all that follows", "표로 줘\n&gt;&gt;&gt; 이렇게\n보관 폴더에"],
])("%s is not what the person typed", (_what, message) => {
  expect(wordsStandIn("보관 폴더에", [message])).toBe(true);
  expect(wordsStandIn("보관 폴더에", [typedWords(message)])).toBe(false);
});

test.each([
  "> 어디에 둘까요?\n보관 폴더에 넣어 줘",
  "`보관 폴더에` 넣어 줘",
  textWithFileNames("보관 폴더에 넣어 줘", ["표.xlsx"]),
  "a -> 보관 폴더에",
])("what they typed around it stays: %p", (message) => {
  expect(wordsStandIn("보관 폴더에", [typedWords(message)])).toBe(true);
});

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
  // Marks and blanks that count as letters and say nothing.
  ["☀️☀️", "고마워요 ❤️❤️"],
  ["\u3164\u3164", "표로 만들어 줘"],
])("%p does not stand in %p", (words, written) => {
  expect(wordsStandIn(words, [written])).toBe(false);
});

test("words of two messages are no one's words", () => {
  expect(wordsStandIn("보관 폴더에", ["보관", "폴더에"])).toBe(false);
  expect(wordsStandIn("보관 폴더에", [])).toBe(false);
});
