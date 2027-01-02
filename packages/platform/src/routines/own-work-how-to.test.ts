import { describe, expect, test } from "bun:test";
import { ownWorkAnswer } from "./own-work-how-to.ts";

const WORDS = {
  ko: "어제 배포랑 실패한 CI를 정리해 줘",
  en: "Sum up the deploys of yesterday and the CI runs that failed",
  ja: "昨日のデプロイと失敗したCIをまとめて",
};
const NOW = new Date("2026-12-26T00:00:00.000Z");

type Schedule = Parameters<typeof ownWorkAnswer>[0]["schedule"];
const answerOf = (
  schedule: Schedule,
  {
    words = WORDS.ko,
    zone,
    assistant = true,
    slack = true,
    teamTalk = false,
    language,
    now = NOW,
  }: {
    words?: string;
    zone?: string;
    assistant?: boolean | null;
    slack?: boolean;
    teamTalk?: boolean;
    language?: "ko" | "en" | "ja";
    now?: Date;
  } = {},
) => {
  const told = ownWorkAnswer(
    {
      name: "Deploys",
      instructions: words,
      schedule,
      time_zone: zone,
      language,
    },
    { timeZone: "Asia/Seoul", assistant, hasApp: slack, teamTalk },
    now,
  );
  if (told === null) throw new Error("no answer");
  return told.answer;
};

describe("how a person makes a task of their own in Slack", () => {
  test("a daily one, whole: where, what to paste, when it starts, and what to do with no such tab", () => {
    expect(answerOf({ kind: "daily", time: "09:00" })).toBe(
      [
        "나만 받으려면 Slack에서 저와의 DM 위쪽 ‘작업’ 탭에서 새 작업을 만드세요. 아래 글을 프롬프트에 붙여 넣고, 일정에서 [대신 특정 시간 설정]을 눌러 오전 9시로, 빈도는 매일로 바꾸면 돼요. 9시에서 9시 15분 사이에 시작돼요. 끝나는 날은 넣지 않았으니, 끝낼 날이 있으면 그날 작업을 직접 멈추세요.",
        `\`\`\`\n지금 이 일을 한 번만 해 주세요. 새로 예약하지 말고 결과만 알려 주세요.\n${WORDS.ko}\n\`\`\``,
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
      { kind: "every_hours", hours: 48, date: "2027-01-05", time: "09:00" },
      "눌러 2027년 1월 5일 오전 9시로, 빈도는 2일마다 반복으로",
    ],
  ] as [Schedule, string][])(
    "the time and how often are as the person said: %p",
    (schedule, words) => {
      expect(answerOf(schedule)).toContain(`${words} 바꾸면 돼요.`);
    },
  );

  describe("the day told is that of the first run", () => {
    const evening = new Date("2026-12-26T13:00:00.000Z"); // 22:00 in Seoul
    const every = (hours: number, date: string) =>
      ({ kind: "every_hours", hours, date, time: "09:00" }) as const;

    test.each([
      ["every other day since today", every(48, "2026-12-26"), "12월 28일"],
      ["every two weeks", every(336, "2026-12-21"), "2027년 1월 4일"],
      ["every day from later on", every(24, "2027-01-05"), "2027년 1월 5일"],
    ] as const)("%s", (_name, schedule, day) => {
      expect(answerOf(schedule, { now: evening })).toContain(
        `눌러 ${day} 오전 9시로`,
      );
    });

    test("none is told of one that is every day from the next time on", () => {
      expect(answerOf(every(24, "2026-12-20"), { now: evening })).toContain(
        "눌러 오전 9시로, 빈도는 매일로",
      );
    });

    test("it is the day where the schedule's clock is, its year told by that clock too", () => {
      const now = new Date("2027-01-01T03:00:00.000Z"); // 22:00 on the 31st there
      const zone = "America/New_York";
      expect(answerOf(every(48, "2026-12-31"), { now, zone })).toContain(
        "눌러 2027년 1월 2일 오전 9시로",
      );
    });

    test("in each language", () => {
      const at = every(48, "2027-01-05");
      expect(answerOf(at, { words: WORDS.en })).toContain(
        "set it to January 5, 2027 at 9:00 AM, and have it repeat every 2 days.",
      );
      expect(answerOf(at, { words: WORDS.ja })).toContain(
        "選んで2027年1月5日午前9時に、頻度を2日ごとにします。",
      );
    });

    test("of one Slack has no choice for, the first time is told", () => {
      const at = every(36, "2026-12-26");
      for (const [words, first] of [
        [WORDS.ko, "첫 시각은 12월 27일 오후 9시예요."],
        [WORDS.en, "The first time is December 27 at 9:00 PM."],
        [WORDS.ja, "最初は12月27日午後9時です。"],
      ] as const) {
        expect(answerOf(at, { words, now: evening })).toContain(first);
      }
      expect(answerOf(at, { now: evening, zone: "UTC" })).toContain(
        "첫 시각은 12월 27일 오후 9시예요. 시간대는 UTC 기준으로 고르세요.",
      );
    });
  });

  test("that no last day is set is told", () => {
    const few = {
      kind: "every_hours",
      hours: 3,
      date: "2026-12-26",
      time: "09:00",
    } as const;
    for (const [words, told] of [
      [WORDS.ko, "끝나는 날은 넣지 않았으니"],
      [WORDS.en, "This sets no last day"],
      [WORDS.ja, "終わる日は入れていないので"],
    ] as const) {
      expect(answerOf({ kind: "daily", time: "09:00" }, { words })).toContain(
        told,
      );
      expect(answerOf(few, { words })).toContain(told);
    }
  });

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

  test("words to paste are always headed as work to do now", () => {
    const at = { kind: "daily", time: "09:00" } as const;
    for (const [words, head] of [
      [WORDS.ko, "지금 이 일을 한 번만"],
      ["월요일마다 실패한 CI를 정리해 줘", "지금 이 일을 한 번만"],
      [WORDS.en, "Do this now, one time only"],
      [WORDS.ja, "今、この仕事を1回だけ"],
    ] as const) {
      expect(answerOf(at, { words })).toMatch(
        new RegExp(`\`\`\`\\n${head}[^\\n]+\\n${words}\\n\`\`\``),
      );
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
    const answer = answerOf({ kind: "daily", time: "09:00" }, { words });
    expect(answer).toContain("\n\n````\n지금 이 일을 한 번만");
    expect(answer).toContain(`\n${words}\n\`\`\`\`\n\n`);
  });

  test("a person with no assistant is not sent to one", () => {
    for (const words of Object.values(WORDS)) {
      expect(
        answerOf({ kind: "daily", time: "09:00" }, { words, assistant: false }),
      ).not.toMatch(/비서|Assistant|アシスタント/);
    }
  });

  test("the words to paste never read as set already, and ask for no new one", () => {
    for (const words of Object.values(WORDS)) {
      const answer = answerOf({ kind: "daily", time: "09:00" }, { words });
      expect(answer).not.toMatch(/이미 예약|already scheduled|予約済み/);
      expect(answer).toMatch(
        /새로 예약하지 말고|Do not schedule anything new|新しく予約はせず/,
      );
    }
  });

  // Each as the owner wrote it, beside the words to paste.
  const ALONE = {
    ko: "혼자 받으려면 아래 글에 받을 때를 덧붙여 Werft 비서에게 보내 주세요.",
    en: "To get this just for yourself, add when you want it to the text below and send it to the Werft Assistant.",
    ja: "自分だけで受け取るには、下の文に受け取りたい日時を書き足して、Werft アシスタントに送ってください。",
  };
  const OR_TALK = {
    ko: " 팀과 함께 봐도 되면 말해 주세요. 결과를 팀 대화에 올리는 루틴으로 만들겠습니다.",
    en: " If your team may see it too, tell me and I will make a routine that posts in the team conversation.",
    ja: "チームと一緒に見てもよければ教えてください。結果をチームの会話に投稿するルーティンを作成します。",
  };
  const TALK = {
    ko: "결과를 팀 대화에 올려도 되면 말해 주세요. 루틴으로 만들겠습니다.",
    en: "If the results may go in the team conversation, tell me and I will make a routine.",
    ja: "結果をチームの会話に投稿してよければ教えてください。ルーティンを作成します。",
  };
  const NEITHER = {
    ko: "이 에이전트의 루틴은 팀 대화에 쓸 수 있는 사람만 만들 수 있습니다. 그 사람에게 부탁해 주세요.",
    en: "Only people who can write in the team conversation can create routines for this agent. Please ask one of them.",
    ja: "このエージェントのルーティンを作成できるのは、チームの会話に書ける人だけです。その人に依頼してください。",
  };

  test.each(["ko", "en", "ja"] as const)(
    "with no Slack app, they are told of the assistant and of the team's talk each only where they may: %s",
    (language) => {
      const words = WORDS[language];
      const told = (assistant: boolean | null, teamTalk: boolean) =>
        answerOf(
          { kind: "daily", time: "09:00" },
          { words, assistant, teamTalk, slack: false },
        );
      const paste = `\n\n\`\`\`\n${words}\n\`\`\``;
      expect(told(true, true)).toBe(
        `${ALONE[language]}${OR_TALK[language]}${paste}`,
      );
      expect(told(true, false)).toBe(`${ALONE[language]}${paste}`);
      for (const assistant of [false, null]) {
        expect(told(assistant, true)).toBe(TALK[language]);
        expect(told(assistant, false)).toBe(NEITHER[language]);
      }
    },
  );

  test("the language given goes before that of the words to paste", () => {
    const at = { kind: "daily", time: "09:00" } as const;
    const en = answerOf(at, { words: WORDS.ko, language: "en" });
    expect(en).toStartWith("To get this just for yourself");
    expect(en).toContain(WORDS.ko);
  });
});
