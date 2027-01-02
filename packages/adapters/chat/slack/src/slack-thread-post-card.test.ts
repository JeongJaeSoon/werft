import { describe, expect, test } from "bun:test";
import { SLACK_CHANNEL_THREAD_TS } from "@werft-ai/contracts";
import { THREAD_POST_REQUEST_TOOL } from "@werft-ai/platform";
import { redactValue } from "@werft-ai/system";
import { slackAnswerBlocks, slackOutboxGuard } from "./slack-outbox-render.ts";
import type { SlackPrompt } from "./slack-prompts.ts";
import {
  slackThreadPostCard,
  THREAD_POST_CARD_TEXT_MAX,
} from "./slack-thread-post-card.ts";

// An allow of the post tool posts that very input. So the card that carries
// [Post to thread] shows the whole post, as the thread would; a post it
// cannot show whole gets no such button and is answered on the web.

const SESSION = crypto.randomUUID();
const VALUE = JSON.stringify({ s: SESSION, r: "toolu_1" });
const WEB = `https://console.example/sessions/${SESSION}`;
const REASON = "Names a person's salary";
const MASKED = "Wi-Fi password: ask the desk\nTwo people join in April";
/** A post as the card is given it, with these characters in its middle. */
const withUnseen = (...points: number[]) =>
  redactValue({ text: `Two people${String.fromCodePoint(...points)} join` });
const { guard } = slackOutboxGuard({
  kind: "notice",
  channelId: "C0ROOM",
  conversationScope: null,
});

const asked = (
  input: unknown,
  over: Partial<Extract<SlackPrompt, { kind: "permission" }>> = {},
): SlackPrompt => ({
  kind: "permission",
  sessionId: SESSION,
  requestId: "toolu_1",
  tool: THREAD_POST_REQUEST_TOOL,
  input,
  context: {},
  classifier: { verdict: "blocked", reason: REASON },
  expiresAt: "2026-11-03T00:00:00Z",
  ...over,
});

type Element = { action_id?: string; url?: string; value?: string };
type Block = { type: string; elements?: Element[] };

const cardOf = (
  prompt: SlackPrompt,
  over: Partial<Parameters<typeof slackThreadPostCard>[1]> = {},
) => {
  const card = slackThreadPostCard(prompt, {
    locale: "ko",
    threadTs: "1700000000.000100",
    used: { slackUserId: "U0ASKED", servers: [] },
    linkUrl: WEB,
    guard,
    ...over,
  });
  if (card === null) throw new Error("no card");
  const blocks = card.blocks as Block[];
  const dividers = blocks.flatMap(({ type }, at) =>
    type === "divider" ? [at] : [],
  );
  const elements = blocks
    .filter((block) => block.type === "actions")
    .flatMap((block) => block.elements ?? []);
  return {
    ...card,
    /** The post, between the card's two lines. */
    shown: blocks.slice((dividers[0] ?? 0) + 1, dividers[1] ?? 0),
    elements,
    actions: elements.map((element) => element.action_id),
  };
};

const ANSWERED_HERE = [
  "thread_post.allow",
  "thread_post.deny",
  "thread_post.open",
];
const ON_THE_WEB = ["thread_post.open"];
const TOO_LONG = "답이 길어 여기에 다 보이지 않으니, 웹에서 읽고 정해 주세요.";

describe("the card of a call of the post tool", () => {
  test("names the tool as a request names it", () => {
    expect(THREAD_POST_REQUEST_TOOL).toBe("mcp__werft__post_to_thread");
  });

  test("shows the post as the thread would, over the buttons that answer it", () => {
    const text = "*Dana's offer*\n- base 180k\n- start in March";
    const { shown, elements, actions } = cardOf(asked({ text }));
    expect(shown).toEqual(slackAnswerBlocks({ text }, guard) as Block[]);
    expect(actions).toEqual(ANSWERED_HERE);
    expect(elements.map(({ value }) => value)).toEqual([
      VALUE,
      VALUE,
      undefined,
    ]);
    expect(elements[2]?.url).toBe(WEB);
  });

  test("holds nothing of a classifier's words", () => {
    const card = cardOf(asked({ text: "The summary." }));
    expect(card.text).toBe("이 답을 스레드에 올릴까요?");
    expect(JSON.stringify(card)).not.toContain(REASON);
  });

  test("shows the line the post will carry, of whose account it was made with", () => {
    const { shown } = cardOf(asked({ text: "The summary." }), {
      used: { slackUserId: "U0ASKED", servers: ["linear", "<!here>"] },
    });
    expect(shown.at(-1) as unknown).toEqual({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "<@U0ASKED> 님의 linear, &lt;!here&gt; 계정을 썼습니다.",
        },
      ],
    });
  });

  test.each([
    ["ko", "이 답을 채널에 올릴까요?", "채널에 올리기"],
    ["en", "Post this answer to the channel?", "Post to channel"],
    ["ja", "この回答をチャンネルに投稿しますか？", "チャンネルに投稿"],
  ] as const)(
    "asks to post to the channel in a code channel (%s)",
    (locale, question, post) => {
      const { text, elements } = cardOf(asked({ text: "x" }), {
        locale,
        threadTs: SLACK_CHANNEL_THREAD_TS,
      });
      expect(text).toBe(question);
      expect(elements[0]).toMatchObject({ text: { text: post } });
    },
  );

  test("says who reads it once it is posted", () => {
    expect(JSON.stringify(cardOf(asked({ text: "x" })).blocks)).toContain(
      "올리면 채널 사람과, 웹에서 이 에이전트를 쓸 수 있는 사람이 모두 봅니다.",
    );
  });

  test("carries a long post whole up to its limit, and past it sends its person to the web", () => {
    const text = "글".repeat(THREAD_POST_CARD_TEXT_MAX);
    const whole = cardOf(asked({ text }));
    expect(JSON.stringify(whole.shown).match(/글/g)).toHaveLength(text.length);
    expect(whole.actions).toEqual(ANSWERED_HERE);
    const long = cardOf(asked({ text: `${text}글` }));
    expect(long.actions).toEqual(ON_THE_WEB);
    expect(JSON.stringify(long.blocks)).not.toContain("글글");
  });

  test.each([
    ["ko", TOO_LONG],
    [
      "en",
      "This answer is too long to show here, so read it on the web, then decide.",
    ],
    [
      "ja",
      "回答が長く、ここにはすべて表示できないため、Webで読んでから決めてください。",
    ],
  ] as const)(
    "says where a post too long for the card would stand that it is, and where to read it (%s)",
    (locale, line) => {
      const text = "y".repeat(THREAD_POST_CARD_TEXT_MAX + 1);
      const { blocks } = cardOf(asked({ text }), { locale });
      expect((blocks as Block[]).map(({ type }) => type)).toEqual([
        "section",
        "section",
        "context",
        "actions",
      ]);
      expect(blocks[1]).toEqual({
        type: "section",
        text: { type: "mrkdwn", text: line },
      });
      const short = cardOf(asked({ text: "x" }), { locale });
      expect(JSON.stringify(short.blocks)).not.toContain(line);
    },
  );

  test("says so too of a post under the limit with a link no block can hold", () => {
    const text = `See https://example.com/${"a".repeat(3_100)}`;
    expect(slackAnswerBlocks({ text }, guard)).toBeNull();
    const { blocks, actions } = cardOf(asked({ text }));
    expect(JSON.stringify(blocks)).toContain(TOO_LONG);
    expect(actions).toEqual(ON_THE_WEB);
  });

  test("with no safe link to the web, a post it cannot show has no button at all", () => {
    const text = "y".repeat(THREAD_POST_CARD_TEXT_MAX + 1);
    expect(
      cardOf(asked({ text }), { linkUrl: "javascript:alert(1)" }).actions,
    ).toEqual([]);
  });

  test("a mention the post would lose is not in the card either", () => {
    const text = "Heads up <!channel>: the numbers are in";
    const { shown } = cardOf(asked({ text }));
    expect(shown).toEqual(slackAnswerBlocks({ text: guard(text) }) as Block[]);
    expect(JSON.stringify(shown)).not.toContain("<!channel>");
  });

  test.each([
    ["with a part hidden from people", redactValue({ text: MASKED })],
    ["Slack would show nothing of", { text: "**@channel**" }],
    ["with tag characters", withUnseen(0xe0067, 0xe006f)],
    ["with a direction override", withUnseen(0x202e)],
    ["with a zero-width space", withUnseen(0x200b)],
  ])("a post %s gets no button to post it", (_name, input) => {
    const { blocks, actions } = cardOf(asked(input));
    expect(actions).toEqual(ON_THE_WEB);
    expect(JSON.stringify(blocks)).not.toContain(TOO_LONG);
  });

  test("a post with an emoji made of joined ones is answered here", () => {
    const text = `Done ${String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb)}`;
    expect(cardOf(asked({ text })).actions).toEqual(ANSWERED_HERE);
  });

  test("an input that is not one text gets no button to post it, and is not called long", () => {
    for (const input of [
      {},
      { text: 7 },
      { text: "hello", thread_ts: "1.0" },
      "hello",
      null,
      { text: "  \n " },
    ]) {
      const { blocks, actions } = cardOf(asked(input));
      expect(actions).toEqual(ON_THE_WEB);
      expect(JSON.stringify(blocks)).not.toContain(TOO_LONG);
    }
  });

  test("is never allowed for the session, whatever the run offers to keep", () => {
    const { actions } = cardOf(
      asked(
        { text: "The summary." },
        { rememberOffer: [{ toolName: THREAD_POST_REQUEST_TOOL }] },
      ),
    );
    expect(actions).toEqual(ANSWERED_HERE);
  });

  test("is the post tool's alone: any other request keeps its own card", () => {
    const options = {
      locale: "ko",
      threadTs: "1700000000.000100",
      used: { slackUserId: "U0ASKED", servers: [] },
      linkUrl: WEB,
      guard,
    } as const;
    for (const tool of ["Bash", "mcp__docs__post_to_thread"]) {
      expect(
        slackThreadPostCard(asked({ text: "x" }, { tool }), options),
      ).toBeNull();
    }
    expect(
      slackThreadPostCard(
        {
          kind: "question",
          sessionId: SESSION,
          requestId: "q_1",
          questions: [],
          expiresAt: "2026-11-03T00:00:00Z",
        },
        options,
      ),
    ).toBeNull();
  });
});
