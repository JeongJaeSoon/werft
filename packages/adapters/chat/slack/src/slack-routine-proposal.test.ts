import { describe, expect, test } from "bun:test";
import {
  type RoutineLocalDate,
  type RoutineLocalTime,
  type RoutineSchedule,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  slackProposalValueSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  routineLocalTime,
  routineScheduleWords,
  type SlackRoutineDraft,
  slackExpiredRoutineProposalMessage,
  slackRoutineProposalMessage,
  slackRoutineProposalRowBlocks,
  slackStartedRoutineProposalMessage,
} from "./slack-routine-proposal.ts";

const time = (value: string) => value as RoutineLocalTime;
const date = (value: string) => value as RoutineLocalDate;

const draft = (over: Partial<SlackRoutineDraft> = {}): SlackRoutineDraft => ({
  name: "Weekly CI report",
  instructions: "Sum up last week's failed CI runs and who fixed them.",
  schedule: { kind: "weekly", days: [1], time: time("09:00") },
  timeZone: "Asia/Seoul",
  nextRunAt: Date.UTC(2026, 11, 21, 0, 0),
  threadTs: null,
  counts: { on: 2, runsWithinDay: 5 },
  runTokenMax: null,
  ...over,
});

type Block = {
  type: string;
  text?: { type: string; text: string };
  fields?: { type: string; text: string }[];
  elements?: {
    type: string;
    text?: string | { type: string; text: string; emoji?: boolean };
    emoji?: boolean;
    action_id?: string;
    value?: string;
    style?: string;
  }[];
};

const card = (
  over: Partial<SlackRoutineDraft> = {},
  locale: UserLocale = "ko",
) =>
  slackRoutineProposalMessage({
    locale,
    proposalId: crypto.randomUUID(),
    text: "I can post this every Monday.",
    draft: draft(over),
  });

const blocksOf = (message: { blocks: unknown[] }) => message.blocks as Block[];
const fieldsOf = (message: { blocks: unknown[] }) =>
  (blocksOf(message)[1]?.fields ?? []).map((field) => field.text);
const contextOf = (message: { blocks: unknown[] }) =>
  (
    blocksOf(message).find((block) => block.type === "context")?.elements ?? []
  ).map((element) => element.text);

describe("a routine's schedule in a person's words", () => {
  const cases: [RoutineSchedule, Record<UserLocale, string>][] = [
    [
      { kind: "once", date: date("2026-12-24"), time: time("18:30") },
      {
        ko: "2026-12-24 18:30 한 번",
        ja: "2026-12-24 18:30 に1回",
        en: "Once on 2026-12-24 at 18:30",
      },
    ],
    [
      { kind: "daily", time: time("09:00") },
      { ko: "매일 09:00", ja: "毎日 09:00", en: "Every day at 09:00" },
    ],
    [
      { kind: "weekdays", time: time("09:00") },
      { ko: "평일 09:00", ja: "平日 09:00", en: "Weekdays at 09:00" },
    ],
    [
      { kind: "weekly", days: [5, 1, 1], time: time("10:15") },
      {
        ko: "매주 월, 금 10:15",
        ja: "毎週 月・金 10:15",
        en: "Every Mon, Fri at 10:15",
      },
    ],
    [
      { kind: "monthly", day: 31, time: time("08:00") },
      {
        ko: "매월 31일 08:00",
        ja: "毎月 31日 08:00",
        en: "Day 31 of each month at 08:00",
      },
    ],
    [
      {
        kind: "every_hours",
        hours: 6,
        date: date("2026-12-18"),
        time: time("00:00"),
      },
      {
        ko: "2026-12-18 00:00부터 6시간마다",
        ja: "2026-12-18 00:00 から 6時間ごと",
        en: "Every 6 hours from 2026-12-18 00:00",
      },
    ],
  ];

  test.each(cases)(
    "%o reads as written in every language",
    (schedule, words) => {
      for (const locale of ["ko", "ja", "en"] as const) {
        expect(routineScheduleWords(schedule, locale)).toBe(words[locale]);
      }
    },
  );
});

describe("a routine's next run on its own clocks", () => {
  test("is read in the routine's zone, not the server's", () => {
    const at = Date.UTC(2026, 11, 21, 0, 0);
    expect(routineLocalTime(at, "Asia/Seoul")).toBe("2026-12-21 09:00");
    expect(routineLocalTime(at, "UTC")).toBe("2026-12-21 00:00");
  });

  test("keeps its wall-clock time across a daylight saving change", () => {
    // 09:00 in New York the day before and the day after clocks went forward.
    expect(routineLocalTime(Date.UTC(2026, 2, 7, 14), "America/New_York")).toBe(
      "2026-03-07 09:00",
    );
    expect(routineLocalTime(Date.UTC(2026, 2, 9, 13), "America/New_York")).toBe(
      "2026-03-09 09:00",
    );
  });
});

describe("a routine's draft card", () => {
  test("ends on one [Start] whose press names the draft", () => {
    const proposalId = crypto.randomUUID();
    const message = slackRoutineProposalMessage({
      locale: "en",
      proposalId,
      text: "I can post this every Monday.",
      draft: draft(),
    });
    const last = blocksOf(message).at(-1);
    expect(last?.type).toBe("actions");
    expect(last?.elements).toHaveLength(1);
    const start = last?.elements?.[0];
    expect(start?.action_id).toBe(
      SLACK_INTERACTION_ACTIONS.routineProposalStart,
    );
    expect(start?.action_id).not.toBe(SLACK_INTERACTION_ACTIONS.proposalStart);
    expect(start?.style).toBe("primary");
    expect(start?.text).toEqual({
      type: "plain_text",
      text: SLACK_NOTICE_MESSAGES.en.proposalStart,
      emoji: false,
    });
    expect(
      slackProposalValueSchema.parse(JSON.parse(start?.value ?? "")),
    ).toEqual({
      p: proposalId,
    });
  });

  test("names the draft, its schedule with its zone, its next run and where results go", () => {
    expect(fieldsOf(card())).toEqual([
      "이름\nWeekly CI report",
      "일정\n매주 월 09:00 (Asia/Seoul)",
      "다음 실행\n2026-12-21 09:00",
      "결과 자리\n이 채널에 회차마다 새 스레드",
    ]);
    expect(blocksOf(card())[2]?.text?.text).toBe(
      "작업 내용\nSum up last week's failed CI runs and who fixed them.",
    );
  });

  test("asked in a thread, it says its runs go on in that thread", () => {
    expect(fieldsOf(card({ threadTs: "1765000000.000100" }))[3]).toBe(
      "결과 자리\n이 스레드에 이어 씀",
    );
    expect(fieldsOf(card({ threadTs: "1765000000.000100" }, "en"))[3]).toBe(
      "Results go to\nThis thread, each run",
    );
  });

  test("says it asks no more once on, and the agent's count with it, however many", () => {
    expect(
      contextOf(card({ counts: { on: 1200, runsWithinDay: 30000 } })),
    ).toEqual([
      "켜면 멈출 때까지 회차마다 다시 묻지 않습니다.",
      "이 에이전트에 켜진 루틴 1,200개, 하루 예상 30,000번 (이것을 켜면)",
    ]);
    expect(
      blocksOf(card({ counts: { on: 1200, runsWithinDay: 30000 } })).at(-1)
        ?.type,
    ).toBe("actions");
  });

  test("a per-run token maximum gets its line only when the person gave one", () => {
    expect(contextOf(card())).toHaveLength(2);
    expect(contextOf(card({ runTokenMax: 2_000_000 }))[2]).toBe(
      "한 회차 최대 토큰 2,000,000. 넘기면 하던 턴을 마치고 멈춥니다.",
    );
    expect(contextOf(card({ runTokenMax: 2_000_000 }, "ja"))[2]).toBe(
      "1回あたりの最大トークン 2,000,000。超えると実行中のターンを終えて停止します。",
    );
  });

  test.each([
    [
      "ko",
      "이 채널에 새 스레드",
      "이 스레드",
      "켜면 정해진 시각에 다시 묻지 않고 한 번만 실행합니다.",
      "최대 토큰 5,000. 넘기면 하던 턴을 마치고 멈춥니다.",
      "이 스레드가 아니라 이 채널에 새 글로, 할 만한 일을 찾았을 때만",
    ],
    [
      "ja",
      "このチャンネルに新しいスレッド",
      "このスレッド",
      "開始すると、決めた時刻に確認せず1回だけ実行します。",
      "最大トークン 5,000。超えると実行中のターンを終えて停止します。",
      "このスレッドではなくこのチャンネルに新しい投稿で、やる価値のある作業を見つけたときだけ",
    ],
    [
      "en",
      "A new thread in this channel",
      "This thread",
      "Once started, it runs one time at the set time, without asking again.",
      "Up to 5,000 tokens. Past that, it finishes its turn and stops.",
      "A new post in this channel, not this thread, only when it finds work worth doing",
    ],
  ] as const)(
    "one that runs once speaks of one run, and says where that one answers (%s)",
    (locale, channel, thread, asksNoMore, tokens, lookAround) => {
      const once: Partial<SlackRoutineDraft> = {
        schedule: {
          kind: "once",
          date: date("2026-12-24"),
          time: time("10:00"),
        },
        runTokenMax: 5000,
      };
      const placeOf = (over: Partial<SlackRoutineDraft>) =>
        fieldsOf(card({ ...once, ...over }, locale))[3]?.split("\n")[1];
      expect(placeOf({})).toBe(channel);
      expect(placeOf({ threadTs: "1765000000.000100" })).toBe(thread);
      expect(placeOf({ sources: [{ kind: "ci", name: "acme/app" }] })).toBe(
        lookAround,
      );
      const lines = contextOf(card(once, locale));
      expect(lines[0]).toBe(asksNoMore);
      expect(lines[2]).toBe(tokens);
    },
  );

  test("a look-around's says which places it reads, that it only proposes in the channel, and never as a task", () => {
    const sources: SlackRoutineDraft["sources"] = [
      { kind: "code", name: "acme/app" },
      { kind: "issues", name: "acme/app" },
      { kind: "ci", name: "acme/app" },
      { kind: "connector", name: "tracker" },
      { kind: "past_tasks" },
    ];
    const message = card({ sources });
    expect(message.text).toBe("둘러보기 초안: Weekly CI report");
    expect(fieldsOf(message)[3]).toBe(
      "제안 자리\n이 채널에, 할 만한 일을 찾았을 때만",
    );
    expect(blocksOf(message)[2]?.text).toEqual({
      type: "plain_text",
      text: [
        "볼 곳",
        "acme/app의 코드",
        "acme/app의 이슈와 PR",
        "acme/app의 CI 결과",
        "워크스페이스 MCP 서버 tracker",
        "이 에이전트의 지난 작업",
      ].join("\n"),
      emoji: false,
    } as never);
    expect(contextOf(message)[0]).toBe(
      "읽기만 합니다. 찾은 일은 제안으로만 올리고, 사람이 [시작]을 눌러야 시작합니다.",
    );
    // Its row is drawn with the places it keeps.
    const { runTokenMax, nextRunAt, timeZone, ...shown } = draft({ sources });
    expect(
      slackRoutineProposalRowBlocks({
        kind: "routine_proposal",
        body: {
          text: "I can post this every Monday.",
          locale: "ko",
          routine_proposal: {
            ...shown,
            id: crypto.randomUUID(),
            time_zone: timeZone,
            next_run_at: new Date(nextRunAt).toISOString(),
            thread_ts: null,
            on_count: 2,
            runs_within_day: 5,
            run_token_max: runTokenMax,
          },
        },
      })?.slice(0, -1),
    ).toEqual(blocksOf(message).slice(0, -1));
  });

  test.each([
    ["ko", "검색으로 찾은 글에서 만듦: <#C0PRODUCT>, <#C0SALES> ("],
    ["en", "Made from posts found by search: <#C0PRODUCT>, <#C0SALES> ("],
    ["ja", "検索で見つけた投稿から作成: <#C0PRODUCT>、<#C0SALES>"],
  ] as const)(
    "one written from posts a search found says which channels, and when, under the task (%s)",
    (locale, words) => {
      const foundBySearch = {
        history: [],
        search: [
          { id: "C0PRODUCT", name: "product" },
          { id: "C0SALES", name: null },
        ],
        found_at: "2026-12-03T04:12:00.000Z",
      };
      const [line, ...more] = contextOf(card({ foundBySearch }, locale));
      expect(line).toStartWith(words);
      expect(line).toContain("<!date^1796271120^");
      expect(more).toEqual([]);
      expect(JSON.stringify(card({}, locale))).not.toContain(
        words.split(":")[0] as string,
      );
    },
  );

  test.each([
    [
      "ko",
      "  ↳ 지금은 볼 수 없습니다. GitHub App에 읽기 권한이 없습니다: Issues, Pull requests",
      "지금은 볼 수 있는 곳이 하나도 없습니다. 이대로 켜면 아무 일도 찾지 못합니다.",
      "지금은 볼 수 없는 곳이 있습니다. 어느 곳인지는 켠 뒤 콘솔의 회차 기록에서 확인할 수 있습니다.",
    ],
    [
      "en",
      "  ↳ It cannot be read now. The GitHub App lacks read permission: Issues, Pull requests",
      "None of these places can be read now. If you start it like this, it will find nothing.",
      "Some places cannot be read now. Once started, its runs in the console show which ones.",
    ],
    [
      "ja",
      "  ↳ いまは確認できません。GitHub App に読み取り権限がありません: Issues, Pull requests",
      "いま確認できる場所が一つもありません。このまま開始しても、何も見つかりません。",
      "いまは確認できない場所があります。どの場所かは、開始後にコンソールの実行記録で確認できます。",
    ],
  ] as const)(
    "a look-around's says to members under each place why it cannot be read now, and that none can, to others one line under the whole list, and keeps its [Start]: %s",
    (locale, why, none, someUnread) => {
      const issues = {
        kind: "issues" as const,
        name: "acme/app",
        unread: { lacks: ["Issues", "Pull requests"] },
      };
      const placesOf = (
        sources: SlackRoutineDraft["sources"],
        saysWhy = true,
      ) => {
        const message = card({ sources, saysWhy }, locale);
        expect(blocksOf(message).at(-1)?.type).toBe("actions");
        const { text } = blocksOf(message)[2]?.text as { text: string };
        return text.split("\n").slice(1);
      };
      const mixed = placesOf([issues, { kind: "code", name: "acme/app" }]);
      expect(mixed).toHaveLength(3);
      expect(mixed[1]).toBe(why);
      const alone = placesOf([
        issues,
        { kind: "ci", name: "acme/app", unread: "turned_off" },
      ]);
      expect(alone).toHaveLength(5);
      expect(alone[4]).toBe(none);
      // To anyone else the list is as if every place could be read, and one
      // line apart from it says the same of one place, some and all of them.
      const ci = { kind: "ci" as const, name: "acme/app" };
      const { unread: _, ...readable } = issues;
      const plain = blocksOf(
        card({ sources: [readable, ci], saysWhy: false }, locale),
      );
      for (const sources of [
        [issues, ci],
        [readable, { ...ci, unread: "turned_off" as const }],
        [issues, { ...ci, unread: "turned_off" as const }],
      ]) {
        const said = blocksOf(card({ sources, saysWhy: false }, locale));
        expect(said[3]).toEqual({
          type: "context",
          elements: [{ type: "plain_text", text: someUnread, emoji: false }],
        } as never);
        expect(said.filter((_, at) => at !== 3).slice(0, -1)).toEqual(
          plain.slice(0, -1),
        );
      }
    },
  );

  test("a card for members alone says the home channel is where a look-around proposes, and a task's as ever", () => {
    const placeOf = (over: object) => {
      const blocks = slackRoutineProposalRowBlocks({
        kind: "routine_proposal",
        body: {
          text: "I can look every morning.",
          locale: "en",
          routine_proposal: {
            id: crypto.randomUUID(),
            name: "Rounds",
            instructions: "Look around.",
            schedule: { kind: "daily", time: time("09:00") },
            time_zone: "Asia/Seoul",
            next_run_at: "2026-12-21T00:00:00.000Z",
            thread_ts: null,
            on_count: 1,
            runs_within_day: 1,
            run_token_max: null,
            says_why: true,
            ...over,
          },
        },
      });
      return fieldsOf({ blocks: blocks ?? [] }).at(-1);
    };
    const sources = [{ kind: "past_tasks" }];
    expect(placeOf({ sources, members_only: true })).toContain(
      "The agent's home channel",
    );
    expect(placeOf({ sources })).toContain("This channel");
    expect(placeOf({ members_only: true })).toContain(
      "A new thread in this channel",
    );
  });

  test.each([
    [
      "ko",
      "이 채널",
      "다른 채널",
      "  ↳ 아직 보지 않습니다. 켠 뒤에 에이전트 관리자가 콘솔의 이 루틴 화면에서 [볼 채널]로 골라야 봅니다.",
      "  ↳ 비공개 채널은 볼 곳으로 고를 수 없습니다.",
      "지금은 볼 수 있는 곳이 하나도 없습니다. 이대로 켜면 아무 일도 찾지 못합니다.",
    ],
    [
      "en",
      "This channel",
      "Another channel",
      "  ↳ Not watched yet. Once it is started, a manager of the agent has to pick it with [Channels to watch] on this routine's page in the console.",
      "  ↳ A private channel can't be picked as a place to look at.",
      "None of these places can be read now. If you start it like this, it will find nothing.",
    ],
    [
      "ja",
      "このチャンネル",
      "ほかのチャンネル",
      "  ↳ まだ見ません。開始後に、エージェントの管理者がコンソールのこのルーティンの画面の［見るチャンネル］で選ぶと見るようになります。",
      "  ↳ 非公開チャンネルは見る場所に選べません。",
      "いま確認できる場所が一つもありません。このまま開始しても、何も見つかりません。",
    ],
  ] as const)(
    "a look-around's says of each channel it was asked to watch that it does not yet, and who picks it where, before its [Start]: %s",
    (locale, here, other, notYet, isPrivate, none) => {
      const placesOf = (over: Partial<SlackRoutineDraft>) => {
        const message = card(over, locale);
        expect(blocksOf(message).at(-1)?.type).toBe("actions");
        const { text } = blocksOf(message)[2]?.text as { text: string };
        return text.split("\n").slice(1);
      };
      const code = { kind: "code" as const, name: "acme/app" };
      expect(
        placesOf({
          sources: [code],
          askedChannels: [{ here: "public" }, { name: "releases" }],
        }).slice(1),
      ).toEqual([here, notYet, "#releases", notYet]);
      // With no place at all, everyone is told it finds nothing as it is.
      expect(
        placesOf({
          sources: [],
          askedChannels: [{ here: "private" }, { name: "" }],
        }),
      ).toEqual([here, isPrivate, other, notYet, none]);
      expect(placesOf({ sources: [code] })).toHaveLength(1);
    },
  );

  test("everything the model wrote goes as plain text, and the notification text is escaped", () => {
    const loud = "<!channel> ping <@U0ALL>";
    const message = slackRoutineProposalMessage({
      locale: "en",
      proposalId: crypto.randomUUID(),
      text: loud,
      draft: draft({ name: loud, instructions: loud }),
    });
    const texts: { type: string; text: string }[] = [];
    for (const block of blocksOf(message)) {
      if (block.text !== undefined) texts.push(block.text);
      texts.push(...(block.fields ?? []));
      for (const element of block.elements ?? []) {
        if (typeof element.text === "object") texts.push(element.text);
        else if (element.text !== undefined) texts.push(element as never);
      }
    }
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text.type).toBe("plain_text");
    expect(message.text).toBe(
      "Routine draft: &lt;!channel&gt; ping &lt;@U0ALL&gt;",
    );
  });

  test.each([
    ["one word", "x".repeat(4000), ""],
    ["characters of two halves", "🗂".repeat(2000), ""],
    ["such characters after one letter", `a${"🗂".repeat(2000)}`, ""],
    ["sentences", `${"Look again. ".repeat(330)}The end.`, " "],
    ["lines", `${"Look at one more place\n".repeat(170)}The end.`, "\n"],
  ])(
    "a long task of %s is read to its end, over as many sections as it takes",
    (_, instructions, cut) => {
      const texts = blocksOf(card({ instructions }))
        .slice(2)
        .flatMap(({ type, text }) => (type === "section" && text ? text : []));
      expect(texts.length).toBeGreaterThan(1);
      for (const { type, text } of texts) {
        expect(type).toBe("plain_text");
        expect(text.length).toBeLessThanOrEqual(3000);
        // No half of a character on its own.
        expect(text).not.toMatch(/\p{Surrogate}/u);
      }
      expect(texts.map(({ text }) => text).join(cut)).toBe(
        `작업 내용\n${instructions}`,
      );
    },
  );
});

describe("the card once its time to start passed", () => {
  test("keeps the draft, says it closed, and leaves no [Start]", () => {
    const expired = slackExpiredRoutineProposalMessage({
      locale: "ja",
      text: "I can post this every Monday.",
      draft: draft(),
    });
    const blocks = blocksOf(expired);
    expect(blocks.some((block) => block.type === "actions")).toBe(false);
    expect(blocks.at(-1)).toEqual({
      type: "context",
      elements: [
        {
          type: "plain_text",
          text: SLACK_NOTICE_MESSAGES.ja.proposalExpired,
          emoji: false,
        },
      ],
    });
    expect(blocks.slice(0, -1)).toEqual(
      blocksOf(
        slackRoutineProposalMessage({
          locale: "ja",
          proposalId: crypto.randomUUID(),
          text: "I can post this every Monday.",
          draft: draft(),
        }),
      ).slice(0, -1),
    );
  });
});

describe("the card once someone turned it on", () => {
  const started = (starterSlackUserId: string | null) =>
    slackStartedRoutineProposalMessage({
      locale: "ko",
      text: "I can post this every Monday.",
      draft: draft(),
      starterSlackUserId,
    });

  test("names who started it by a checked mention, with no [Start] left", () => {
    const blocks = blocksOf(started("U0STARTER"));
    expect(blocks.some((block) => block.type === "actions")).toBe(false);
    expect(blocks.at(-1)?.elements).toEqual([
      { type: "mrkdwn", text: ":white_check_mark: *켜짐* · <@U0STARTER>" },
    ]);
  });

  test.each([
    ["no linked account", null],
    ["a channel-wide control", "<!channel>"],
    ["a closed mention and another control", "U0X> <!here"],
  ])("%s goes unnamed", (_, id) => {
    expect(blocksOf(started(id)).at(-1)?.elements).toEqual([
      { type: "mrkdwn", text: ":white_check_mark: *켜짐*" },
    ]);
  });
});
