import { expect, test } from "bun:test";
import { chatTextWithoutNames } from "./nameless-text.ts";
import { deriveSessionTitle } from "./session-title.ts";

const A = "<@U0MINA>";
const B = "<@U0JUN|jun>";
const C = "<#C0OPS|ops>";
const D = "<#C0PRIVATE|secret>";

test.each([
  // Korean: a space may stand between a name and its particle.
  [
    `${A} 이 물어본 건데, ${C} 이랑 ${D} 에 올라온 장애 알림 정리해줘`,
    "물어본 건데, 올라온 장애 알림 정리해줘",
  ],
  [`${A}님이 말한 배포 오류 원인 찾아줘`, "말한 배포 오류 원인 찾아줘"],
  [`${A} 이번 주 배포 일정 알려줘`, "이번 주 배포 일정 알려줘"],
  [
    `${C}에서 나온 문의를 ${A}에게 정리해서 보내줘`,
    "나온 문의를 정리해서 보내줘",
  ],
  [
    `결제 오류를 ${A}, ${B}님과 같이 보고 있어요`,
    "결제 오류를 같이 보고 있어요",
  ],
  [`${A} 하고 싶은 말을 정리해줘`, "하고 싶은 말을 정리해줘"],
  [`담당은 ${A}입니다. 로그인 오류를 고쳐 주세요`, "로그인 오류를 고쳐 주세요"],
  [`${C} 채널에 올라온 글을 요약해줘`, "채널에 올라온 글을 요약해줘"],
  [`주간 보고 써줘 (참고: ${C})`, "주간 보고 써줘"],
  // English
  [
    `${A} asked in ${C} and ${D} whether the deploy is done`,
    "asked whether the deploy is done",
  ],
  [`Move the alerts from ${C} to ${D} by Friday`, "Move the alerts by Friday"],
  [
    `Does ${A} know why the build fails?`,
    "Does someone know why the build fails?",
  ],
  [`Is ${C} still getting alerts?`, "Is the channel still getting alerts?"],
  [
    `Let ${A} and ${B} know the release is out`,
    "Let someone know the release is out",
  ],
  [`${A}, ${B} and ${B} need access to billing`, "need access to billing"],
  [`Fix ${A}'s flaky checkout test`, "Fix flaky checkout test"],
  [`The owner is ${A}. Fix the login page`, "Fix the login page"],
  // Japanese: no spaces, or the one Slack leaves after a name.
  [
    `${A} さんが聞いていた件ですが、${C} と ${D} に出ているアラートをまとめて`,
    "聞いていた件ですが、出ているアラートをまとめて",
  ],
  [`${C}にあるログを確認して`, "ログを確認して"],
  [
    `${A} はじめまして、請求書の作り方を教えて`,
    "はじめまして、請求書の作り方を教えて",
  ],
  [`昨日${A}さんから届いた請求書を整理して`, "昨日届いた請求書を整理して"],
  [`${C} について週次レポートを書いて`, "週次レポートを書いて"],
  [`担当は${A}さんです。ログイン画面を直して`, "ログイン画面を直して"],
  // Groups, everyone, links and dates
  [
    "<!here> <!subteam^S0TEAM|@design> review <https://example.com/x|the page> by <!date^1700000000^{date}|Nov 14>",
    "review the page (https://example.com/x) by Nov 14",
  ],
])("%s", (text, title) => {
  expect(deriveSessionTitle(text)).toBe(title);
});

test.each([
  `${A} ${C}`,
  `${A} 이 물어본 건데, ${C} 이랑 ${D}`,
  `${A} 안녕하세요, 확인 부탁드려요`,
  `hey ${A}, can you look at this please?`,
  `ask ${A} in ${C}`,
  `${A} さん、お疲れ様です。確認お願いします`,
])("a message that says nothing without its names has no title: %s", (text) => {
  expect(deriveSessionTitle(text)).toBeNull();
});

test("a text that names no one is as it is", () => {
  for (const text of [
    "안녕하세요",
    "hi",
    "이 물어본 건데",
    "Map<string, U> a < b",
  ])
    expect(chatTextWithoutNames(text)).toBe(text);
});

test.each([
  [`로그인 오류 담당은 ${A}인데 결제도 고쳐줘`, "로그인 오류, 결제도 고쳐줘"],
  [
    `ログイン画面の担当は${A}さんですが、請求書も直して`,
    "ログイン画面, 請求書も直して",
  ],
  [`The checkout page fails when the owner is ${A}`, "The checkout page fails"],
])(
  "a clause that says more than a name keeps what it says: %s",
  (text, said) => {
    expect(chatTextWithoutNames(text)).toBe(said);
  },
);

test.each([
  "the quick brown fox jumps over it ",
  " in the",
  " to",
  " is",
  " ",
  "a",
  "결제 오류를 고쳐 ",
  "の件について",
  "-",
  ",",
  ";:",
  "( ",
  "\n ",
  "<!date^",
  "<@U0A|",
  "<https://a",
  `${A} 님이 `,
  `${A}, and `,
])(
  "a title's text is read in time that grows with its length: %j",
  (unit) => {
    // Linear takes tens of milliseconds here; reading each clause again from
    // every place in it took over 300 for a quarter of this length.
    const text = `${A} x${unit.repeat(Math.ceil(32_000 / unit.length))}x`;
    const took = [1, 2, 3].map(() => {
      const from = performance.now();
      deriveSessionTitle(text);
      return performance.now() - from;
    });
    expect(Math.min(...took)).toBeLessThan(500);
  },
  60_000,
);
