import { describe, expect, test } from "bun:test";
import {
  type RoutineLocalTime,
  slackDateTime,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type HomeAccounts,
  type HomeRunning,
  type HomeViewer,
  type HomeWaiting,
  type HomeWork,
  SLACK_HOME_MESSAGES,
  slackAppHomeView,
  slackHomeAccountsView,
  slackHomeListView,
  slackHomeUnlinkView,
} from "./slack-home-view.ts";

const SETTINGS = "https://console.example.test/agents/a?tab=slack";
const CONNECT = "https://console.example.test/settings/linked-accounts";
const NOW = new Date("2026-12-26T00:00:00Z");
const ASKED = new Date("2026-12-25T23:12:00Z");
const S1 = "019a0000-0000-7000-8000-0000000000a1";
const T1 = "019a0000-0000-7000-8000-0000000000b1";
const T2 = "019a0000-0000-7000-8000-0000000000b2";
const L1 = "019a0000-0000-7000-8000-0000000000c1";
const LOCALES: UserLocale[] = ["ko", "ja", "en"];

const NO_WORK: HomeWork = {
  waiting: [],
  running: [],
  scheduled: [],
  unread: false,
};

const accountsOf = (
  slack: string | null,
  github?: string,
  githubLinkable = true,
): HomeAccounts => ({
  slack: { id: S1, name: slack, tenant: "한빛랩" },
  github: github === undefined ? null : { id: T1, name: github, tenant: null },
  githubLinkable,
});

const view = (
  viewer: HomeViewer,
  over: Partial<Parameters<typeof slackAppHomeView>[0]> = {},
) =>
  slackAppHomeView({
    locale: "ko",
    role: "배포를 돌보고, 배포 기록과 PR을 봐요.",
    botUserId: "U0BOT",
    channelIds: ["C0PAY", "C0DEPLOY"],
    settingsUrl: SETTINGS,
    connectUrl: CONNECT,
    emoji: false,
    viewer,
    now: NOW,
    ...over,
  });

type Block = {
  type: string;
  text?: { type: string; text: string };
  accessory?: { action_id: string; url?: string; value?: string };
  elements?: { text: string }[];
};
const blocksOf = (drawn: Record<string, unknown>) => drawn.blocks as Block[];
const words = (drawn: Record<string, unknown>) =>
  blocksOf(drawn).flatMap((block) =>
    block.type === "divider"
      ? []
      : [block.text?.text ?? block.elements?.[0]?.text ?? ""],
  );

const mrkdwn = (text: string, accessory?: Block["accessory"]) => ({
  type: "section",
  text: { type: "mrkdwn", text },
  ...(accessory === undefined ? {} : { accessory }),
});
const pressed = (text: string, actionId: string, value: string) => ({
  type: "button",
  action_id: actionId,
  text: { type: "plain_text", text, emoji: false },
  value,
});
const opens = (text: string, url: string) => ({
  type: "button",
  action_id: "home.link",
  text: { type: "plain_text", text, emoji: false },
  url,
});

const question: HomeWaiting = {
  sessionId: S1,
  requestId: "toolu_1",
  kind: "question",
  text: "세 번 모두 실패한 웹훅, 버릴까요 모아 둘까요?",
  place: { kind: "channel", channelId: "C0PAY" },
  askedAt: ASKED,
  onCard: true,
  webUrl: "https://console.example.test/sessions/1",
};
const running: HomeRunning = {
  sessionId: S1,
  title: "영수증 글꼴 바꾸기",
  place: { kind: "channel", channelId: "C0CS" },
  state: "running",
  since: new Date(NOW.getTime() - 12 * 60_000),
  permalink: "https://hanbit.slack.example/archives/C0CS/p1",
  webUrl: null,
  stopLinkId: L1,
};

describe("the Home tab of a confirmed person", () => {
  test("their work, then their accounts, then the channels, as designed", () => {
    expect(
      view({
        kind: "confirmed",
        work: {
          waiting: [question],
          running: [running],
          scheduled: [
            {
              kind: "routine",
              id: T1,
              name: "장애 요약",
              channelId: "C0PAY",
              schedule: {
                kind: "weekly",
                days: [5],
                time: "17:00" as RoutineLocalTime,
              },
              timeZone: "Asia/Seoul",
              paused: false,
              may: { pause: true, resume: true },
            },
            {
              kind: "routine",
              id: T2,
              name: "아침 배포 확인",
              channelId: "C0DEPLOY",
              schedule: {} as never,
              timeZone: "Asia/Seoul",
              paused: true,
              may: { pause: true, resume: true },
            },
            {
              kind: "follow_up",
              id: T1,
              note: "결제 PR 다시 보기",
              channelId: "C0PAY",
              dueAt: ASKED,
            },
          ],
          unread: false,
        },
        accounts: accountsOf("정서윤"),
      }),
    ).toEqual({
      type: "home",
      blocks: [
        mrkdwn("*나를 기다리는 것*"),
        mrkdwn(
          `세 번 모두 실패한 웹훅, 버릴까요 모아 둘까요?\n<#C0PAY> · ${slackDateTime(ASKED)}`,
          pressed(
            "답하기",
            "home.answer",
            JSON.stringify({ s: S1, r: "toolu_1" }),
          ),
        ),
        { type: "divider" },
        mrkdwn("*지금 하는 일*"),
        mrkdwn(
          "<https://hanbit.slack.example/archives/C0CS/p1|영수증 글꼴 바꾸기>\n<#C0CS> · 진행 중 · 12분째",
          pressed("멈추기", "home.stop_work", JSON.stringify({ s: S1, r: L1 })),
        ),
        { type: "divider" },
        mrkdwn("*채널 루틴*"),
        mrkdwn(
          "장애 요약\n매주 금 오후 5:00 · <#C0PAY>",
          pressed("멈추기", "home.routine_pause", JSON.stringify({ t: T1 })),
        ),
        mrkdwn(
          "아침 배포 확인\n멈춰 있음 · <#C0DEPLOY>",
          pressed(
            "다시 켜기",
            "home.routine_resume",
            JSON.stringify({ t: T2 }),
          ),
        ),
        mrkdwn(
          `결제 PR 다시 보기\n${slackDateTime(ASKED)}, 한 번 · <#C0PAY>`,
          pressed("끄기", "home.follow_up_stop", JSON.stringify({ t: T1 })),
        ),
        { type: "divider" },
        mrkdwn("*연동 계정*", pressed("관리", "home.accounts", "open")),
        mrkdwn("Slack · 연결됨 · 정서윤"),
        mrkdwn("GitHub · 연결 안 됨", opens("연결", CONNECT)),
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: `연결된 채널 <#C0PAY> <#C0DEPLOY> · <${SETTINGS}|채널에 추가>`,
            },
          ],
        },
      ],
    });
  });

  test.each([
    ["ko", "리마인드"],
    ["en", "Reminder"],
    ["ja", "リマインド"],
  ] as const)(
    "a reminder the agent named goes by that name in %s too; one with no name to tell is called %s",
    (locale, called) => {
      const named = "One-time check requested: the deploy";
      const reminder = (note: string | null) => ({
        kind: "follow_up" as const,
        id: T1,
        note,
        channelId: null,
        dueAt: ASKED,
      });
      const shown = words(
        view(
          {
            kind: "confirmed",
            work: {
              waiting: [],
              running: [],
              scheduled: [reminder(named), reminder(null)],
              unread: false,
            },
            accounts: accountsOf("정서윤"),
          },
          { locale },
        ),
      ).map((text) => text.split("\n")[0]);
      expect(shown.slice(1, 3)).toEqual([named, called]);
    },
  );

  // 09:00 of December 26 in Seoul.
  const at = "2026-12-27";
  test.each([
    [
      { kind: "daily", time: "18:00" },
      "매일 오후 6:00",
      "Every day at 6:00 PM",
      "毎日 午後6:00",
    ],
    [
      { kind: "weekdays", time: "00:30" },
      "평일 오전 12:30",
      "Weekdays at 12:30 AM",
      "平日 午前0:30",
    ],
    [
      { kind: "once", date: at, time: "09:00" },
      "12월 27일 오전 9:00, 한 번",
      "Dec 27 9:00 AM, once",
      "12月27日 午前9:00、一度だけ",
    ],
    [
      { kind: "every_hours", hours: 2, date: at, time: "09:00" },
      "12월 27일 오전 9:00부터 2시간마다",
      "Every 2 hours from Dec 27 at 9:00 AM",
      "12月27日 午前9:00から2時間ごと",
    ],
    // Started at this very minute there, and not yet in UTC.
    [
      { kind: "every_hours", hours: 2, date: "2026-12-26", time: "09:00" },
      "2시간마다",
      "Every 2 hours",
      "2時間ごと",
    ],
    [
      { kind: "every_hours", hours: 1, date: "2026-12-01", time: "09:00" },
      "1시간마다",
      "Every hour",
      "1時間ごと",
    ],
  ])(
    "a routine %j is written with one kind of time",
    (schedule, ko, en, ja) => {
      for (const [locale, said] of [
        ["ko", ko],
        ["en", en],
        ["ja", ja],
      ] as const) {
        const drawn = slackHomeListView({
          locale,
          list: "scheduled",
          work: {
            ...NO_WORK,
            scheduled: [
              {
                kind: "routine",
                id: T1,
                name: "a",
                channelId: "C0PAY",
                schedule: schedule as never,
                timeZone: "Asia/Seoul",
                paused: false,
                may: { pause: true, resume: true },
              },
            ],
          },
          webUrl: null,
          now: NOW,
        });
        expect(words(drawn)).toEqual([`a\n${said} · <#C0PAY>`]);
      }
    },
  );

  test("an agent's list is named by its channels, in the tab and in its window, and the assistant's is not", () => {
    const work = (ofAssistant: boolean): HomeWork => ({
      ...NO_WORK,
      ofAssistant,
      scheduled: [
        {
          kind: "routine",
          id: T1,
          name: "a",
          channelId: ofAssistant ? null : "C0PAY",
          schedule: { kind: "daily", time: "09:00" } as never,
          timeZone: "Asia/Seoul",
          paused: false,
          may: { pause: true, resume: true },
        },
      ],
    });
    const titles = (locale: UserLocale, ofAssistant: boolean) => {
      const accounts = accountsOf(null);
      const tab = view(
        { kind: "confirmed", work: work(ofAssistant), accounts },
        { locale },
      );
      const window = slackHomeListView({
        locale,
        list: "scheduled",
        work: work(ofAssistant),
        webUrl: null,
        now: NOW,
      });
      const { text } = window.title as { text: string };
      expect(JSON.stringify(tab)).toContain(`*${text}*`);
      return text;
    };
    const both = (ofAssistant: boolean) =>
      (["ko", "en", "ja"] as const).map((locale) =>
        titles(locale, ofAssistant),
      );
    expect(both(false)).toEqual([
      "채널 루틴",
      "Channel routines",
      "チャンネルルーティン",
    ]);
    expect(both(true)).toEqual([
      "정해진 시간에 하는 일",
      "Scheduled work",
      "予定されている作業",
    ]);
  });

  test("a line parts each group from the one above it, and none is over the first", () => {
    const dividers = (viewer: HomeViewer) =>
      blocksOf(view(viewer)).flatMap(({ type }, index, all) =>
        type === "divider" ? [all[index + 1]?.text?.text.split("\n")[0]] : [],
      );
    const accounts = accountsOf(null);
    const m = SLACK_HOME_MESSAGES.ko;
    expect(dividers({ kind: "confirmed", work: NO_WORK, accounts })).toEqual(
      [],
    );
    expect(
      dividers({
        kind: "confirmed",
        work: { ...NO_WORK, unread: true },
        accounts,
      }),
    ).toEqual([]);
    expect(
      dividers({
        kind: "confirmed",
        work: { ...NO_WORK, running: [running] },
        accounts,
      }),
    ).toEqual([`*${m.accounts}*`]);
    expect(dividers({ kind: "unlinked" })).toEqual([`*${m.call}*`]);
    expect(dividers({ kind: "unconfirmed" })).toEqual([]);
  });

  test("work that could not be read is said to be missing, on the tab and in a window, never that nothing is left", () => {
    for (const locale of LOCALES) {
      const { unread, empty } = SLACK_HOME_MESSAGES[locale];
      const work = { ...NO_WORK, unread: true };
      const accounts = accountsOf(null);
      const tab = (one: HomeWork) =>
        JSON.stringify(
          view({ kind: "confirmed", work: one, accounts }, { locale }),
        );
      expect(tab(work)).toContain(unread);
      expect(tab(NO_WORK)).not.toContain(unread);
      const window = (one: HomeWork) =>
        JSON.stringify(
          slackHomeListView({
            locale,
            list: "running",
            work: one,
            webUrl: null,
            now: NOW,
          }),
        );
      expect(window(work)).toContain(unread);
      expect(window(work)).not.toContain(empty);
      expect(window({ ...work, running: [running] })).toContain(unread);
      expect(window(NO_WORK)).toContain(empty);
    }
  });

  test("with nothing to show, no list is drawn", () => {
    expect(
      words(
        view({
          kind: "confirmed",
          work: NO_WORK,
          accounts: accountsOf(null, "seoyun"),
        }),
      ),
    ).toEqual([
      "*연동 계정*",
      "Slack · 연결됨",
      "GitHub · 연결됨 · seoyun",
      `연결된 채널 <#C0PAY> <#C0DEPLOY> · <${SETTINGS}|채널에 추가>`,
    ]);
  });

  test("a fourth row gives way to a window of them all", () => {
    const work = {
      ...NO_WORK,
      running: Array.from({ length: 4 }, (_, i) => ({
        ...running,
        title: `일 ${i + 1}`,
        permalink: null,
      })),
    };
    const drawn = view({
      kind: "confirmed",
      work,
      accounts: accountsOf(null),
    });
    expect(words(drawn).filter((text) => text.startsWith("일 "))).toHaveLength(
      3,
    );
    expect(blocksOf(drawn)[0]?.accessory).toMatchObject({
      action_id: "home.show_all",
      value: "running",
    });
    const all = slackHomeListView({
      locale: "ko",
      list: "running",
      work,
      webUrl: null,
      now: NOW,
    });
    expect(all).toMatchObject({
      type: "modal",
      callback_id: "home.list",
      private_metadata: "running",
      title: { text: "지금 하는 일" },
    });
    expect(blocksOf(all)).toHaveLength(4);
  });

  test("a window past what Slack takes says how many are left on the web", () => {
    const rows = Array.from({ length: 120 }, () => running);
    const all = slackHomeListView({
      locale: "en",
      list: "running",
      work: { ...NO_WORK, running: rows },
      webUrl: "https://console.example.test/sessions",
      now: NOW,
    });
    expect(blocksOf(all).length).toBeLessThanOrEqual(100);
    expect(words(all).at(-1)).toBe("25 more. See them all on the web.");
  });

  const account: Extract<HomeWaiting, { kind: "account" }> = {
    kind: "account",
    id: T2,
    need: "choose",
    answers: ["use", "decline"],
    serverName: "Linear <!here>",
    sessionId: S1 as never,
    askedAt: ASKED,
    place: { kind: "channel", channelId: "C0PAY" },
    connectUrl: "https://console.example.test/account",
  };
  type Buttons = { elements: { action_id: string; value?: string }[] };

  test.each(LOCALES)(
    "%s: an account the work stopped for is answered, or connected, or only read of by one who cannot",
    (locale) => {
      const drawnOf = (over: Partial<typeof account>) =>
        blocksOf(
          view(
            {
              kind: "confirmed",
              work: { ...NO_WORK, waiting: [{ ...account, ...over }] },
              accounts: accountsOf(null),
            },
            { locale },
          ),
        ).slice(1);
      const [asks, answers] = drawnOf({ connectUrl: null });
      expect(asks?.text?.text).toContain("Linear &lt;!here&gt;");
      expect(asks?.accessory).toBeUndefined();
      expect(
        (answers as unknown as Buttons).elements.map(({ action_id, value }) => [
          action_id,
          JSON.parse(value ?? ""),
        ]),
      ).toEqual([
        ["mcp_ask.review", { a: T2, c: "review" }],
        ["mcp_ask.decline", { a: T2, c: "decline" }],
      ]);
      // One of their own to connect may be declined too.
      const [, both] = drawnOf({ need: "connect", answers: ["decline"] });
      expect(
        (both as unknown as Buttons).elements.map((one) => one.action_id),
      ).toEqual(["home.link", "mcp_ask.decline"]);
      const [again] = drawnOf({ need: "reconnect", answers: [] });
      expect(again?.accessory).toMatchObject({
        action_id: "home.link",
        url: account.connectUrl as string,
      });
      const [others, next] = drawnOf({
        need: "reconnect",
        answers: [],
        connectUrl: null,
      });
      expect(others?.accessory).toBeUndefined();
      expect(next?.type).toBe("divider");
      expect(
        new Set([asks, again].map((block) => block?.text?.text)).size,
      ).toBe(2);
    },
  );

  test("rows with answers below them keep a window within what Slack takes, none cut in two", () => {
    const all = slackHomeListView({
      locale: "en",
      list: "waiting",
      work: { ...NO_WORK, waiting: Array.from({ length: 60 }, () => account) },
      webUrl: null,
      now: NOW,
    });
    expect(blocksOf(all).length).toBeLessThanOrEqual(100);
    expect(blocksOf(all).at(-2)?.type).toBe("actions");
    expect(words(all).at(-1)).toBe("13 more. See them all on the web.");
  });

  test("a request with no card in Slack is opened on the web, and what one may not stop has no button", () => {
    const drawn = view({
      kind: "confirmed",
      work: {
        waiting: [{ ...question, onCard: false, place: { kind: "web" } }],
        running: [{ ...running, stopLinkId: null, place: { kind: "dm" } }],
        scheduled: [
          {
            kind: "routine",
            id: T1,
            name: "a",
            channelId: "C0PAY",
            schedule: {} as never,
            timeZone: "Asia/Seoul",
            paused: true,
            may: { pause: false, resume: false },
          },
        ],
        unread: false,
      },
      accounts: accountsOf(null),
    });
    const rows = blocksOf(drawn).filter(({ type }) => type !== "divider");
    expect(rows[1]?.accessory).toMatchObject({
      action_id: "home.link",
      url: question.webUrl as string,
    });
    expect(rows[3]?.text?.text).toContain("\n1:1 대화 · 진행 중 · 12분째");
    expect(rows[3]?.accessory).toBeUndefined();
    expect(rows[5]?.accessory).toBeUndefined();
  });

  test("work waiting for its turn is not said to have started", () => {
    const drawn = view({
      kind: "confirmed",
      work: {
        waiting: [],
        running: [{ ...running, state: "queued", since: null }],
        scheduled: [],
        unread: false,
      },
      accounts: accountsOf(null),
    });
    expect(words(drawn)[1]).toEndWith("\n<#C0CS> · 대기 중");
  });

  test("nothing someone wrote mentions anyone, links anywhere or breaks a line", () => {
    const drawn = view({
      kind: "confirmed",
      work: {
        waiting: [{ ...question, text: "<!channel> a\nb & <@U0ELSE>" }],
        running: [{ ...running, title: "x|y>\n<!here>" }],
        scheduled: [],
        unread: false,
      },
      accounts: accountsOf("<!here>"),
    });
    const text = words(drawn);
    expect(text[1]).toStartWith("&lt;!channel&gt; a b &amp; &lt;@U0ELSE&gt;\n");
    expect(text[3]).toStartWith(`<${running.permalink}|x¦y&gt; &lt;!here&gt;>`);
    expect(text[5]).toBe("Slack · 연결됨 · &lt;!here&gt;");
  });
});

describe("the Home tab of anyone else", () => {
  const plainRole = {
    type: "section",
    text: {
      type: "plain_text",
      text: "배포를 돌보고, 배포 기록과 PR을 봐요.",
      emoji: false,
    },
  };
  const how = [
    mrkdwn("*부르는 법*"),
    mrkdwn(
      "채널 글에 <@U0BOT> 멘션을 넣으면 답해요. 위쪽 메시지 탭에서 바로 말을 걸어도 돼요.",
    ),
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `연결된 채널 <#C0PAY> <#C0DEPLOY> · <${SETTINGS}|채널에 추가>`,
        },
      ],
    },
  ];

  test("a member who has not linked reads of the agent and is asked to link", () => {
    expect(view({ kind: "unlinked" }).blocks).toEqual([
      plainRole,
      mrkdwn(
        "*Slack 계정*\n아직 Werft와 연결되지 않았어요. 연결하면 일을 맡기고, 맡긴 일을 여기서 볼 수 있어요.",
        opens("연결", CONNECT),
      ),
      { type: "divider" },
      ...how,
    ]);
    expect(words(view({ kind: "stale" }))[1]).toContain("다시 연결해 주세요");
  });

  test("one who was not confirmed reads of the agent alone", () => {
    expect(view({ kind: "unconfirmed" }).blocks).toEqual([plainRole, ...how]);
  });

  test.each(LOCALES)(
    "in %s, the emoji are listed where the app hears them",
    (locale) => {
      const listed = JSON.stringify(
        view({ kind: "unlinked" }, { locale, emoji: true }),
      );
      const without = JSON.stringify(view({ kind: "unlinked" }, { locale }));
      for (const sign of [
        ...["🤖", "🔍", "📝", "🛑", "🔔", "⋯"],
        ...["👀", "🙋", "✅", "⚠️"],
      ]) {
        expect(listed).toContain(sign);
        expect(without).not.toContain(sign);
      }
    },
  );

  test("no role leaves out what it does; no console, the links; no channel, the list", () => {
    expect(
      view(
        { kind: "unlinked" },
        { role: "  ", settingsUrl: null, connectUrl: "", channelIds: [] },
      ).blocks,
    ).toEqual([
      mrkdwn(expect.stringContaining("*Slack 계정*") as never),
      { type: "divider" },
      how[0],
      how[1],
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: "아직 연결된 공개 채널이 없어요." }],
      },
    ]);
  });

  test("past twenty channels the rest is counted, and an id that is no Slack id is not linked", () => {
    const ids = Array.from({ length: 25 }, (_, i) => `C0${i + 10}`);
    expect(
      words(
        view(
          { kind: "unconfirmed" },
          { channelIds: [...ids, "<!channel>"], settingsUrl: null },
        ),
      ).at(-1),
    ).toBe(
      `연결된 채널 ${ids
        .slice(0, 20)
        .map((id) => `<#${id}>`)
        .join(" ")} 외 5개`,
    );
  });

  test("the role goes as plain text, clipped to Slack's size", () => {
    const [role] = blocksOf(
      view({ kind: "unconfirmed" }, { role: `<!channel> ${"r".repeat(4000)}` }),
    );
    expect(role?.text?.type).toBe("plain_text");
    expect(role?.text?.text).toStartWith("<!channel> rrr");
    expect([...(role?.text?.text ?? "")].length).toBe(3000);
  });
});

describe("the accounts on the Home tab", () => {
  const window = (accounts: HomeAccounts, locale: UserLocale = "ko") =>
    slackHomeAccountsView({ locale, accounts, connectUrl: CONNECT });
  const unlinks = (provider: string, account: string) =>
    pressed(
      "연결 해제",
      "home.unlink",
      JSON.stringify({ p: provider, a: account }),
    );

  test("the window names each account, and links or unlinks it", () => {
    expect(window(accountsOf("정서윤"))).toEqual({
      type: "modal",
      title: { type: "plain_text", text: "연동 계정", emoji: false },
      close: { type: "plain_text", text: "닫기", emoji: false },
      blocks: [
        mrkdwn(
          "*Slack 계정*\n정서윤\nWerft와 연결됨 · 한빛랩",
          unlinks("slack", S1),
        ),
        mrkdwn(
          "*GitHub 계정*\n연결 안 됨. 연결하면 커밋에 내 이름도 함께 남아요.",
          opens("연결", CONNECT),
        ),
        mrkdwn(
          "MCP 서버 같은 다른 계정은 웹에서 연결하고 해제해요.",
          opens("웹에서 열기", CONNECT),
        ),
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: "모든 에이전트가 같은 연결을 써요. 여기서 해제하면 다른 에이전트에서도 해제돼요.",
            },
          ],
        },
      ],
    });
    expect(blocksOf(window(accountsOf(null, "seoyun")))[1]).toEqual(
      mrkdwn("*GitHub 계정*\nseoyun\nWerft와 연결됨", unlinks("github", T1)),
    );
  });

  test("GitHub nobody has turned on is said to be so, with nothing to press", () => {
    const accounts = accountsOf(null, undefined, false);
    const line = "연결 안 됨. 오너가 사용자 연결을 켜야 해요.";
    const tab = view({ kind: "confirmed", work: NO_WORK, accounts });
    expect(blocksOf(tab)[2]).toEqual(mrkdwn(`GitHub · ${line}`));
    expect(blocksOf(window(accounts))[1]).toEqual(
      mrkdwn(`*GitHub 계정*\n${line}`),
    );
  });

  test("the way to link is one page, the same for whoever reads it", () => {
    const urls = [accountsOf("a"), accountsOf("b", undefined, true)].flatMap(
      (accounts) =>
        [window(accounts), view({ kind: "unlinked" })].flatMap((drawn) =>
          blocksOf(drawn).flatMap(({ accessory }) => accessory?.url ?? []),
        ),
    );
    expect(new Set(urls)).toEqual(new Set([CONNECT]));
  });

  test("what stops with an account is read before it is unlinked", () => {
    const ask = (
      provider: "slack" | "github",
      looksBack: boolean,
      locale: UserLocale = "ko",
    ) => slackHomeUnlinkView({ locale, provider, metadata: "{}", looksBack });
    expect(ask("slack", false)).toMatchObject({
      type: "modal",
      callback_id: "home.unlink",
      private_metadata: "{}",
      title: { text: "연결 해제" },
      close: { text: "취소" },
      submit: { text: "연결 해제" },
    });
    const lines = [
      "*Slack 계정과 Werft의 연결을 해제할까요?*",
      "Slack에서 맡긴 일 가운데 지금 하는 일은 멈추고, 답을 기다리는 요청은 거절돼요.",
      "내가 만든 루틴은 멈추지 않고 계속돼요.",
      "모든 에이전트에서 해제돼요. 다시 연결하면 새로 맡길 수 있어요.",
    ];
    expect(words(ask("slack", false))).toEqual(lines);
    const looksBack =
      "비공개 채널의 리마인드는 그때까지 다시 연결하지 않으면 취소돼요.";
    expect(words(ask("slack", true))).toEqual([
      ...lines.slice(0, 3),
      looksBack,
      ...lines.slice(3),
    ]);
    for (const locale of LOCALES) {
      const [off, on] = [
        words(ask("slack", false, locale)),
        words(ask("slack", true, locale)),
      ];
      expect([off.length, on.length]).toEqual([4, 5]);
      const github = words(ask("github", true, locale));
      expect(github).toHaveLength(3);
      expect(github[0]).toContain("GitHub");
    }
  });
});
