import { describe, expect, test } from "bun:test";
import { ownWorkAnswer } from "./own-work-how-to.ts";
import type { NewScheduledWork } from "./scheduled-work-definition.ts";

const WORDS = {
  ko: "어제 배포랑 실패한 CI를 정리해 줘",
  en: "Sum up the deploys of yesterday and the CI runs that failed",
  ja: "昨日のデプロイと失敗したCIをまとめて",
};
const NOW = new Date("2026-12-26T00:00:00.000Z");

const answerOf = (
  schedule: NewScheduledWork["schedule"],
  {
    words = WORDS.ko,
    zone,
    assistant = true,
  }: { words?: string; zone?: string; assistant?: boolean } = {},
) => {
  const told = ownWorkAnswer(
    { name: "Deploys", instructions: words, schedule, time_zone: zone },
    { timeZone: "Asia/Seoul", assistant },
    NOW,
  );
  if (told === null) throw new Error("no answer");
  return told.answer;
};

describe("how a person makes a task of their own in Slack", () => {
  test("a daily one, whole: where, what to paste, when it starts, and what to do with no such tab", () => {
    expect(answerOf({ kind: "daily", time: "09:00" })).toBe(
      [
        "나만 받으려면 Slack에서 저와의 DM 위쪽 ‘작업’ 탭에서 새 작업을 만드세요. 아래 글을 프롬프트에 붙여 넣고, 일정에서 [대신 특정 시간 설정]을 눌러 오전 9시로, 빈도는 매일로 바꾸면 돼요. 9시에서 9시 15분 사이에 시작돼요.",
        `\`\`\`\n${WORDS.ko}\n\`\`\``,
        "‘작업’ 탭이 보이지 않으면 Werft 비서에게 부탁하세요. 팀과 함께 보려면 어느 채널에 올릴지 말해 주세요. 제가 루틴으로 만들게요.",
      ].join("\n\n"),
    );
  });

  test.each([
    [{ kind: "daily", time: "09:30" }, "오전 9시 30분으로, 빈도는 매일로"],
    [{ kind: "weekdays", time: "18:00" }, "오후 6시로, 빈도는 매주 평일로"],
    [
      { kind: "weekly", days: [1], time: "09:00" },
      "오전 9시로, 빈도는 매주 월요일로",
    ],
    [
      { kind: "weekly", days: [4, 1], time: "09:00" },
      "빈도는 매주 월요일, 목요일로",
    ],
    [
      { kind: "weekly", days: [1, 2, 3, 4, 5], time: "09:00" },
      "빈도는 매주 평일로",
    ],
    [
      { kind: "weekly", days: [0, 1, 2, 3, 4, 5, 6], time: "09:00" },
      "빈도는 매일로",
    ],
    [
      { kind: "monthly", day: 5, time: "00:00" },
      "오전 12시로, 빈도는 매월 5일로",
    ],
    [
      { kind: "once", date: "2027-01-05", time: "15:00" },
      "1월 5일 오후 3시로, 빈도는 한 번으로",
    ],
    [
      { kind: "every_hours", hours: 48, date: "2027-01-05", time: "09:00" },
      "1월 5일 오전 9시로, 빈도는 2일마다로",
    ],
  ] as [NewScheduledWork["schedule"], string][])(
    "the time and how often are as the person said: %p",
    (schedule, words) => {
      expect(answerOf(schedule)).toContain(`${words} 바꾸면 돼요.`);
    },
  );

  test("every few hours is no choice Slack has, and is not said to be one", () => {
    const answer = answerOf({
      kind: "every_hours",
      hours: 3,
      date: "2027-01-05",
      time: "09:00",
    });
    expect(answer).toContain("몇 시간마다 되풀이하는 빈도는 없으니");
    expect(answer).not.toContain("바꾸면 돼요");
    expect(answer).toContain(WORDS.ko);
  });

  test("the start is told with the half of the day where it crosses noon or midnight", () => {
    expect(answerOf({ kind: "daily", time: "11:50" })).toContain(
      "오전 11시 50분에서 오후 12시 5분 사이",
    );
    expect(answerOf({ kind: "daily", time: "23:50" })).toContain(
      "오후 11시 50분에서 오전 12시 5분 사이",
    );
  });

  test("words to paste that say how often are headed as work to do now, or they would be read as asking to set it up again", () => {
    const at = { kind: "daily", time: "09:00" } as const;
    for (const [words, head] of [
      ["매일 아침 실패한 CI를 정리해 줘", "이미 예약된 일이니,"],
      ["Every morning, sum up the CI runs that failed", "This is already"],
      ["毎朝、失敗したCIをまとめて", "すでに予約済み"],
    ] as const) {
      expect(answerOf(at, { words })).toMatch(
        new RegExp(`\`\`\`\\n${head}[^\\n]+\\n${words}\\n\`\`\``),
      );
    }
    for (const words of [
      ...Object.values(WORDS),
      "PR마다 작성자를 적어 줘",
      "List every CI run that failed",
    ]) {
      expect(answerOf(at, { words })).toContain(`\`\`\`\n${words}\n\`\`\``);
    }
  });

  test("a time zone is told only when it is not the person's own", () => {
    const at = { kind: "daily", time: "09:00" } as const;
    for (const asked of [{}, { zone: "Asia/Seoul" }]) {
      expect(answerOf(at, asked)).not.toContain("시간대");
    }
    expect(answerOf(at, { zone: "America/New_York" })).toContain(
      "시간대는 America/New_York 기준으로 고르세요.",
    );
  });

  test("in the language of the words to paste; a button is quoted only where its name is known", () => {
    const at = { kind: "weekdays", time: "09:00" } as const;
    const en = answerOf(at, { words: WORDS.en });
    expect(en).toContain("make a new task in the Tasks tab");
    expect(en).toContain(
      "set it to 9:00 AM, and have it repeat every weekday (Monday to Friday). It starts between 9:00 and 9:15.",
    );
    expect(en).toEndWith("I will make it a routine.");
    const ja = answerOf(at, { words: WORDS.ja });
    expect(ja).toContain(
      "午前9時に、頻度を毎週平日（月曜日から金曜日）にします。9時から9時15分の間に始まります。",
    );
    for (const told of [en, ja]) expect(told).not.toContain("[");
  });

  test("words that hold a code block are still pasted whole", () => {
    const words = `이걸 돌려 줘\n\`\`\`\nbun test\n\`\`\``;
    expect(answerOf({ kind: "daily", time: "09:00" }, { words })).toContain(
      `\n\n\`\`\`\`\n${words}\n\`\`\`\`\n\n`,
    );
  });

  test("a person with no assistant is not sent to one", () => {
    for (const words of Object.values(WORDS)) {
      expect(
        answerOf({ kind: "daily", time: "09:00" }, { words, assistant: false }),
      ).not.toMatch(/비서|Assistant|アシスタント/);
    }
  });
});
