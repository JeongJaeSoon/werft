import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SLACK_FEATURES, type UserLocale } from "@werft-ai/contracts";
import type {
  SurfaceBindingRecord,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import { askForHeldSlackFeatures } from "@werft-ai/testkit/slack-features";
import {
  createSlackAppHomeHandler,
  slackAppHomeView,
} from "./slack-app-home.ts";

askForHeldSlackFeatures("quick_asks");

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const INSTALLATION = randomUUID();
const OTHER_INSTALLATION = randomUUID();
const SETTINGS = "https://console.example.test/agents/a?tab=slack";

describe("the Home tab view", () => {
  test("the whole view: name, what it does, how to call it, the channels and the console link", () => {
    expect(
      slackAppHomeView({
        locale: "ko",
        agentName: "릴리스 노트",
        role: "릴리스 노트를 씁니다",
        botUserId: "U0BOT",
        channelIds: ["C0ONE", "C0TWO"],
        settingsUrl: SETTINGS,
        emoji: false,
      }),
    ).toEqual({
      type: "home",
      blocks: [
        {
          type: "header",
          text: { type: "plain_text", text: "릴리스 노트", emoji: false },
        },
        { type: "section", text: { type: "mrkdwn", text: "*하는 일*" } },
        {
          type: "section",
          text: {
            type: "plain_text",
            text: "릴리스 노트를 씁니다",
            emoji: false,
          },
        },
        { type: "section", text: { type: "mrkdwn", text: "*부르는 법*" } },
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "채널 글에 <@U0BOT> 멘션을 넣으면 답해요. 위쪽 메시지 탭에서 바로 말을 걸어도 돼요.",
          },
        },
        { type: "section", text: { type: "mrkdwn", text: "*연결된 채널*" } },
        {
          type: "section",
          text: { type: "mrkdwn", text: "<#C0ONE>  ·  <#C0TWO>" },
        },
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: `<${SETTINGS}|채널에 추가> · 웹 콘솔에서 이 에이전트에 채널을 연결해요.`,
            },
          ],
        },
      ],
    });
  });

  const texts: [UserLocale, string[]][] = [
    [
      "en",
      [
        "*What it does*",
        "*How to call it*",
        "Mention <@U0BOT> in a channel post and it answers. You can also write to it in the Messages tab above.",
        "*Connected channels*",
        "No public channels connected yet.",
        `<${SETTINGS}|Add to a channel> · Connect channels to this agent in the web console.`,
      ],
    ],
    [
      "ja",
      [
        "*できること*",
        "*呼び方*",
        "チャンネルの投稿で<@U0BOT>をメンションすると答えます。上のメッセージタブから直接話しかけることもできます。",
        "*接続済みのチャンネル*",
        "接続済みの公開チャンネルはまだありません。",
        `<${SETTINGS}|チャンネルに追加> · Webコンソールでこのエージェントにチャンネルを接続します。`,
      ],
    ],
  ];
  test.each(texts)("in %s, with no channel", (locale, expected) => {
    const view = slackAppHomeView({
      locale,
      agentName: "a",
      role: "r",
      botUserId: "U0BOT",
      channelIds: [],
      settingsUrl: SETTINGS,
      emoji: false,
    });
    const lines = (view.blocks as { text?: { text: string } }[])
      .slice(1)
      .flatMap((block) =>
        block.text === undefined
          ? (block as unknown as { elements: { text: string }[] }).elements.map(
              (e) => e.text,
            )
          : [block.text.text],
      )
      .filter((line) => line !== "r");
    expect(lines).toEqual(expected);
  });

  test("no role leaves out what it does; no console leaves out the link", () => {
    const view = slackAppHomeView({
      locale: "ko",
      agentName: "a",
      role: "  ",
      botUserId: "U0BOT",
      channelIds: ["C0ONE"],
      settingsUrl: null,
      emoji: false,
    });
    expect(view.blocks).toEqual([
      { type: "header", text: { type: "plain_text", text: "a", emoji: false } },
      { type: "section", text: { type: "mrkdwn", text: "*부르는 법*" } },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "채널 글에 <@U0BOT> 멘션을 넣으면 답해요. 위쪽 메시지 탭에서 바로 말을 걸어도 돼요.",
        },
      },
      { type: "section", text: { type: "mrkdwn", text: "*연결된 채널*" } },
      { type: "section", text: { type: "mrkdwn", text: "<#C0ONE>" } },
    ]);
  });

  test("past twenty channels the rest is counted, and an id that is no Slack id is not linked", () => {
    const ids = Array.from({ length: 25 }, (_, i) => `C0${i + 10}`);
    const view = slackAppHomeView({
      locale: "ko",
      agentName: "a",
      role: "",
      botUserId: "U0BOT",
      channelIds: [...ids, "<!channel>"],
      settingsUrl: null,
      emoji: false,
    });
    const last = (view.blocks as { text: { text: string } }[]).at(-1);
    expect(last?.text.text).toBe(
      `${ids
        .slice(0, 20)
        .map((id) => `<#${id}>`)
        .join("  ·  ")}  ·  외 5개`,
    );
  });

  test("the name and role go as plain text, clipped to Slack's sizes", () => {
    const view = slackAppHomeView({
      locale: "ko",
      agentName: "가".repeat(200),
      role: `<!channel> ${"r".repeat(4000)}`,
      botUserId: "U0BOT",
      channelIds: [],
      settingsUrl: null,
      emoji: false,
    });
    const [header, , role] = view.blocks as {
      text: { type: string; text: string };
    }[];
    expect(header?.text.type).toBe("plain_text");
    expect([...(header?.text.text ?? "")].length).toBe(150);
    expect(role?.text.type).toBe("plain_text");
    expect(role?.text.text.startsWith("<!channel> rrr")).toBe(true);
    expect(role?.text.text.length).toBe(3000);
  });
});

function binding(over: Partial<SurfaceBindingRecord>): SurfaceBindingRecord {
  return {
    id: randomUUID(),
    workspaceId: WORKSPACE,
    agentId: AGENT,
    installationId: INSTALLATION,
    channelId: "C0HOME",
    channelKind: "public_channel",
    mode: "on",
    status: "ready",
    home: false,
    ...over,
  } as SurfaceBindingRecord;
}

function claimOf(event: Record<string, unknown>): SurfaceInboundClaim {
  return {
    id: randomUUID(),
    claimToken: randomUUID(),
    attempts: 1,
    workspaceId: WORKSPACE,
    agentId: AGENT,
    slackAppId: randomUUID(),
    teamId: "T0TEAM",
    appId: "A0APP",
    eventId: "Ev0HOME",
    eventType: String(event.type),
    eventSubtype: null,
    eventTime: null,
    conversationKey: null,
    payload: { event },
    installationStatus: "verified",
    traceContext: null,
  };
}

function harness(
  options: {
    locale?: UserLocale | null;
    dropped?: boolean;
    token?: string | null;
    botScopes?: string[];
  } = {},
) {
  const published: { userId: string; view: Record<string, unknown> }[] = [];
  const passed: string[] = [];
  const asked: unknown[] = [];
  const handle = createSlackAppHomeHandler({
    agents: {
      resolveSlackEvent: async () =>
        options.dropped
          ? { status: "dropped", reason: "not_installed" }
          : ({
              status: "resolved",
              workspaceId: WORKSPACE,
              agentId: AGENT,
              installationId: INSTALLATION,
              botUserId: "U0BOT",
            } as never),
    },
    apps: {
      manifestAgent: async () => ({
        id: AGENT,
        name: "Release notes",
        slug: "release-notes",
        role: "Writes the release notes",
      }),
      findForAgent: async () =>
        ({ botScopes: options.botScopes ?? [] }) as never,
    },
    bindings: {
      list: async () => [
        binding({ channelId: "C0HOME", home: true }),
        binding({ channelId: "C0OFF", mode: "off" }),
        binding({ channelId: "C0WAIT", status: "pending_approval" }),
        binding({ channelId: "G0PRIV", channelKind: "private_channel" }),
        binding({ channelId: null, channelKind: "dm" }),
        binding({ channelId: "C0ELSE", installationId: OTHER_INSTALLATION }),
        binding({ channelId: "C0OPEN" }),
      ],
    },
    readers: {
      readerLocale: async (reader) => {
        asked.push(reader);
        return options.locale === undefined ? "ja" : options.locale;
      },
    },
    slack: {
      publishView: async (_token, input) => {
        published.push(input);
      },
    },
    botToken: async () =>
      options.token === undefined ? "bot-credential" : options.token,
    settingsUrl: () => SETTINGS,
    next: async (claim) => {
      passed.push(claim.eventType);
    },
  });
  return { handle, published, passed, asked };
}

describe("the emoji an agent is called by", () => {
  const LOCALES: UserLocale[] = ["ko", "ja", "en"];
  const words = (locale: UserLocale, emoji: boolean) =>
    JSON.stringify(
      slackAppHomeView({
        locale,
        agentName: "a",
        role: "r",
        botUserId: "U0BOT",
        channelIds: [],
        settingsUrl: null,
        emoji,
      }),
    );
  test.each(LOCALES)(
    "are all listed in %s where its app hears them",
    (locale) => {
      const listed = words(locale, true);
      for (const sign of [
        ...["🤖", "🔍", "📝", "🛑", "🔔", "⋯"],
        ...["👀", "🙋", "✅", "⚠️"],
      ]) {
        expect(listed).toContain(sign);
        expect(words(locale, false)).not.toContain(sign);
      }
    },
  );
});

describe("opening the Home tab", () => {
  test("tells of emoji once the app may read them", async () => {
    for (const [botScopes, told] of [
      [["chat:write"], false],
      [["chat:write", ...SLACK_FEATURES.quick_asks.scopes], true],
    ] as const) {
      const h = harness({ botScopes: [...botScopes] });
      await h.handle(
        claimOf({ type: "app_home_opened", user: "U0OPENER", tab: "home" }),
      );
      expect(JSON.stringify(h.published).includes("🔍")).toBe(told);
    }
  });

  test("draws the tab for the opener in their language, naming only the ready public channels of this install", async () => {
    const h = harness();
    await h.handle(
      claimOf({ type: "app_home_opened", user: "U0OPENER", tab: "home" }),
    );
    expect(h.asked).toEqual([
      {
        workspaceId: WORKSPACE,
        teamId: "T0TEAM",
        surfaceUserId: "U0OPENER",
        agentId: AGENT,
      },
    ]);
    expect(h.published).toEqual([
      {
        userId: "U0OPENER",
        view: slackAppHomeView({
          locale: "ja",
          agentName: "Release notes",
          role: "Writes the release notes",
          botUserId: "U0BOT",
          channelIds: ["C0HOME", "C0OPEN"],
          settingsUrl: SETTINGS,
          emoji: false,
        }),
      },
    ]);
    const channels = (
      h.published[0]?.view.blocks as { text?: { text: string } }[]
    ).at(-2);
    expect(channels?.text?.text).toBe("<#C0HOME>  ·  <#C0OPEN>");
    expect(h.passed).toEqual([]);
  });

  test("an opener with no Werft language reads the deployment's", async () => {
    const h = harness({ locale: null });
    await h.handle(
      claimOf({ type: "app_home_opened", user: "U0OPENER", tab: "home" }),
    );
    const does = (
      h.published[0]?.view.blocks as { text?: { text: string } }[]
    )[1];
    expect(does?.text?.text).toBe("*What it does*");
  });

  test("the Messages tab, an unknown agent, no bot token or no opener draw nothing and pass nothing on", async () => {
    for (const [options, event] of [
      [{}, { type: "app_home_opened", user: "U0OPENER", tab: "messages" }],
      [
        { dropped: true },
        { type: "app_home_opened", user: "U0OPENER", tab: "home" },
      ],
      [
        { token: null },
        { type: "app_home_opened", user: "U0OPENER", tab: "home" },
      ],
      [{}, { type: "app_home_opened", tab: "home" }],
    ] as const) {
      const h = harness(options);
      await h.handle(claimOf(event));
      expect(h.published).toEqual([]);
      expect(h.passed).toEqual([]);
    }
  });

  test("any other event goes on to the next handler", async () => {
    const h = harness();
    await h.handle(claimOf({ type: "message", user: "U0OPENER", text: "hi" }));
    expect(h.passed).toEqual(["message"]);
    expect(h.published).toEqual([]);
  });

  test("a refused publish is thrown, so the event is tried again", async () => {
    const handle = createSlackAppHomeHandler({
      agents: {
        resolveSlackEvent: async () =>
          ({
            status: "resolved",
            workspaceId: WORKSPACE,
            agentId: AGENT,
            installationId: INSTALLATION,
            botUserId: "U0BOT",
          }) as never,
      },
      apps: {
        manifestAgent: async () => ({
          id: AGENT,
          name: "a",
          slug: "a",
          role: "",
        }),
        findForAgent: async () => null,
      },
      bindings: { list: async () => [] },
      readers: { readerLocale: async () => null },
      slack: {
        publishView: async () => {
          throw new Error("ratelimited");
        },
      },
      botToken: async () => "bot-credential",
      settingsUrl: () => null,
      next: async () => {},
    });
    await expect(
      handle(
        claimOf({ type: "app_home_opened", user: "U0OPENER", tab: "home" }),
      ),
    ).rejects.toThrow("ratelimited");
  });
});
