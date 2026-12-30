import { describe, expect, test } from "bun:test";
import {
  CONFIRMED_ANSWER_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  HANDOFF_WRITING_MAX,
  SLACK_INTERACTION_ACTIONS,
  THREAD_POST_REQUEST_TOOL,
  type UserLocale,
} from "@werft-ai/contracts";
import type { AskedRequest } from "@werft-ai/platform";
import { fakeSecret, unsaid } from "@werft-ai/testkit/secret-shapes";
import { SLACK_HOME_ANSWER_CALLBACK } from "./slack-home-view.ts";
import { slackOutboxGuard } from "./slack-outbox-render.ts";
import type { Allowed } from "./slack-owner-card.ts";
import {
  SLACK_PROMPT_MESSAGES,
  type SlackPrompt,
  type SlackPromptMessageOptions,
  slackPromptMessage,
} from "./slack-prompts.ts";
import { SLACK_REQUEST_INPUT_MESSAGES } from "./slack-request-input.ts";
import {
  requestWindowView,
  SLACK_REQUEST_CALLBACK,
  slackRequestView,
} from "./slack-request-window.ts";

const SESSION = "019a0000-0000-7000-8000-0000000000a5";
const LINK = `https://console.example/sessions/${SESSION}`;
const { permissionAllow, permissionDeny } = SLACK_INTERACTION_ACTIONS;

type Block = {
  type: string;
  text?: { text: string };
  elements?: { action_id?: string; elements?: { text: string }[] }[];
  child_blocks?: Block[];
};
type Permission = Extract<SlackPrompt, { kind: "permission" }>;

const asked = (tool: string, input: unknown): Permission => ({
  kind: "permission",
  sessionId: SESSION,
  requestId: "req_1",
  tool,
  input,
  context: {},
  expiresAt: "2026-12-28T00:00:00.000Z",
});

const options: SlackPromptMessageOptions = {
  locale: "en",
  requesterSlackUserId: null,
  linkUrl: LINK,
  guard: slackOutboxGuard({
    kind: "input_notice",
    channelId: "D0ME",
    conversationScope: null,
  }).guard,
};
const viewOf = (prompt: Permission, over = {}) =>
  slackRequestView(
    prompt,
    { s: SESSION, r: "req_1", c: "D0ME", m: "1.2", t: "1.1", h: true },
    { ...options, ...over },
  );
const windowOf = (prompt: Permission, over = {}) =>
  viewOf(prompt, over).blocks as Block[];

/** What is written in the blocks, one after another. */
const written = (blocks: Block[]) =>
  blocks
    .filter(({ type }) => type === "rich_text")
    .flatMap(({ elements }) => elements?.[0]?.elements ?? [])
    .map(({ text }) => text)
    .join("");
const answersOf = (blocks: Block[]) =>
  blocks
    .filter(({ type }) => type === "actions")
    .flatMap(({ elements }) => elements?.map(({ action_id }) => action_id));

describe("the window a permission request is answered in", () => {
  const line = "각 지점의 매출을 더한다 🙂\n";
  const longest = line
    .repeat(Math.ceil(HANDOFF_WRITING_MAX / line.length))
    .slice(0, HANDOFF_WRITING_MAX - 4)
    .concat("END.");

  test.each([
    [
      CONFIRMED_HAND_OFF_REQUEST_TOOL,
      { agent_id: "019a", title: "Sales", request: longest },
      `agent_id: 019a\ntitle: Sales\nrequest:\n${longest}`,
    ],
    [
      CONFIRMED_ANSWER_REQUEST_TOOL,
      { handoff_id: "019b", answer: longest },
      `handoff_id: 019b\nanswer:\n${longest}`,
    ],
  ])(
    "holds all of the longest text another agent is sent, and takes an allow: %s",
    (tool, input, whole) => {
      const blocks = windowOf(asked(tool, input));
      expect(written(blocks)).toBe(whole);
      expect(answersOf(blocks)).toEqual([permissionAllow, permissionDeny]);
      // The text and what an allow does are read before the buttons.
      const at = (find: string) =>
        blocks.findIndex((block) => JSON.stringify(block).includes(find));
      expect(at("END.")).toBeLessThan(at(permissionAllow));
      expect(at(SLACK_PROMPT_MESSAGES.en.toAgent)).toBeLessThan(
        at(permissionAllow),
      );
    },
  );

  test.each([
    ["hold", "x".repeat(26_000), options.guard],
    [
      "say",
      "Add up ACME's sales.",
      (text: string) => text.replaceAll("ACME", "[…]"),
    ],
  ])(
    "takes no allow of a text it cannot %s whole, and opens the web",
    (_, request, guard) => {
      for (const locale of ["ko", "en", "ja"] satisfies UserLocale[]) {
        const blocks = windowOf(
          asked(CONFIRMED_HAND_OFF_REQUEST_TOOL, {
            agent_id: "019a",
            title: "Sales",
            request,
          }),
          { locale, guard },
        );
        const copy = SLACK_PROMPT_MESSAGES[locale];
        expect(answersOf(blocks)).toEqual([permissionDeny]);
        expect(JSON.stringify(blocks)).toContain(copy.answerOnWeb);
        expect(JSON.stringify(blocks)).toContain(`<${LINK}|${copy.link}>`);
      }
    },
  );

  test.each([
    ["short", "The sales are up."],
    ["cut short here", "x".repeat(26_000)],
  ])(
    "takes no allow of a post to a thread, and opens the web: %s",
    (_, text) => {
      const post: Permission = {
        ...asked(THREAD_POST_REQUEST_TOOL, { text }),
        rememberOffer: [{ toolName: THREAD_POST_REQUEST_TOOL }],
      };
      for (const locale of ["ko", "en", "ja"] satisfies UserLocale[]) {
        const blocks = windowOf(post, { locale });
        const copy = SLACK_PROMPT_MESSAGES[locale];
        expect(answersOf(blocks)).toEqual([permissionDeny]);
        expect(JSON.stringify(blocks)).toContain(copy.answerOnWeb);
        expect(JSON.stringify(blocks)).toContain(`<${LINK}|${copy.link}>`);
      }
    },
  );

  test.each([
    [
      "Bash",
      { description: "List the files", command: "ls\nrm -r out\ncurl a.test" },
    ],
    ["WebFetch", { url: "https://a.test/x?q=1", prompt: "Read it" }],
    ["Write", { file_path: "a.md", content: "1\n2\n3\n4\n5" }],
    ["mcp__tracker__create_issue", { title: "A bug", body: "1\n2\n3\n4" }],
    ["mcp__tracker__list", {}],
  ])("shows what the card in the thread folds: %s", (tool, input) => {
    const prompt = asked(tool, input);
    const card = slackPromptMessage(prompt, options).blocks as Block[];
    const folded = card.find(({ type }) => type === "container");
    const blocks = windowOf(prompt);
    expect(written(folded?.child_blocks ?? [])).not.toBe("");
    expect(written(blocks)).toBe(written(folded?.child_blocks ?? []));
    // Slack takes no container in a window.
    expect(blocks.map(({ type }) => type)).not.toContain("container");
    expect(answersOf(blocks)).toEqual(answersOf(card));
  });

  test("lists what decides whole, then the text whole, over the card's own buttons", () => {
    const body = `${"a line of it\n".repeat(2000)}END.`;
    const event = "x".repeat(6000);
    const prompt: Permission = {
      ...asked("mcp__github__submit_review", { body, event, number: 7 }),
      rememberOffer: [{ toolName: "mcp__github__submit_review" }],
    };
    for (const locale of ["ko", "en", "ja"] satisfies UserLocale[]) {
      const copy = SLACK_REQUEST_INPUT_MESSAGES[locale];
      const blocks = windowOf(prompt, { locale });
      expect(written(blocks)).toBe(`number 7\nevent ${event}body:\n${body}`);
      const label = blocks.findIndex(
        ({ type, elements }) =>
          type === "context" && JSON.stringify(elements).includes(copy.rest),
      );
      expect(blocks[label - 1]?.type).toBe("rich_text");
      expect(blocks[label + 1]?.type).toBe("rich_text");
      expect(answersOf(blocks)).toEqual([
        permissionAllow,
        SLACK_INTERACTION_ACTIONS.permissionAllowSession,
        permissionDeny,
      ]);
      const said = JSON.stringify(blocks);
      expect(said).not.toContain(copy.tooLong);
      expect(said).not.toContain(copy.cut);
      expect(said).toContain(`<${LINK}|${SLACK_PROMPT_MESSAGES[locale].link}>`);
    }
  });

  test.each([
    ["the text", "Write", { file_path: "a.md", content: "가".repeat(100_000) }],
    ["a command", "Bash", { command: "가".repeat(100_000) }],
    ["a field", "Write", { file_path: "가".repeat(100_000), content: "x" }],
    [
      "many fields",
      "mcp__github__submit_review",
      Object.fromEntries(
        Array.from({ length: 3000 }, (_, index) => [`field_${index}`, "x"]),
      ),
    ],
  ])(
    "one that cannot hold %s whole says so, with one way to the web",
    (_, tool, input) => {
      for (const locale of ["ko", "en", "ja"] satisfies UserLocale[]) {
        const copy = SLACK_REQUEST_INPUT_MESSAGES[locale];
        const blocks = windowOf(asked(tool, input), { locale });
        const said = JSON.stringify(blocks);
        expect(said.split(LINK)).toHaveLength(2);
        expect(blocks.at(-3)?.text?.text).toBe(
          `${copy.tooLong} <${LINK}|${copy.seeOnWeb}>`,
        );
        expect(answersOf(blocks)).toEqual([permissionAllow, permissionDeny]);

        const nowhere = windowOf(asked(tool, input), {
          locale,
          linkUrl: undefined,
        });
        expect(nowhere.at(-3)?.text?.text).toBe(copy.tooLong);
      }
    },
  );

  // As JSON, one of these takes three bytes or more, or is written as two or
  // six. Each is more than the window holds; a control character is shown as
  // the five of `\u{1}`.
  test.each([
    ["Hangul", "가", 210_000],
    ["line ends", "\n", 210_000],
    ["quotes", '"', 210_000],
    ["control characters", "\u0001", 42_000],
    ["emoji", "🙂", 210_000],
    ["plain letters", "x", 210_000],
  ])(
    "is within what Slack takes in one view, however long the input: %s",
    (_, one, times) => {
      const long = `a${one.repeat(times)}b`;
      const inputs = [
        asked("Write", { file_path: "a.md", content: long }),
        asked("Bash", { command: long }),
        asked("Write", { file_path: long, content: long }),
        asked(
          "mcp__github__submit_review",
          Object.fromEntries(
            Array.from({ length: 3000 }, (_, i) => [`${i}${one}`, one]),
          ),
        ),
      ];
      for (const locale of ["ko", "en", "ja"] satisfies UserLocale[]) {
        for (const prompt of inputs) {
          const view = viewOf(prompt, { locale });
          expect((view.blocks as Block[]).length).toBeLessThanOrEqual(100);
          const sent = JSON.stringify({ trigger_id: "1.2.a", view });
          expect(Buffer.byteLength(sent)).toBeLessThan(250_000);
        }
      }
    },
  );

  test("is named and closed in the reader's language, over a card and over the Home tab", () => {
    const at = { s: SESSION, r: "req_1", c: "D0ME", m: "1.2", t: "1.1" };
    for (const [locale, title, close] of [
      ["ko", "요청 전체 보기", "닫기"],
      ["en", "Full request", "Close"],
      ["ja", "リクエストの全文", "閉じる"],
    ] as const) {
      for (const [metadata, callback] of [
        [at, SLACK_REQUEST_CALLBACK],
        [{ ...at, h: true as const }, SLACK_HOME_ANSWER_CALLBACK],
      ] as const) {
        const view = slackRequestView(
          asked("Bash", { command: "ls" }),
          metadata,
          {
            ...options,
            locale,
          },
        );
        expect(view).toMatchObject({
          callback_id: callback,
          title: { text: title },
          close: { text: close },
        });
        expect(view).not.toHaveProperty("submit");
      }
    }
  });

  test("hides a key as the card does", async () => {
    const key = fakeSecret("github-pat");
    const at = { s: SESSION, r: "req_1", c: "C0OPS", m: "1.2", t: "1.1" };
    const { view } = await requestWindowView(
      { caller: {}, pressed: { locale: "en", channelId: "C0OPS" } } as Allowed,
      at,
      {
        standing: async () => "open",
        asked: async () =>
          asked("Bash", {
            command: `${"x".repeat(2490)} ${key}`,
          }) as unknown as AskedRequest,
        scope: async () => null,
        consoleOrigin: null,
      },
    );
    const said = written(view.blocks as Block[]);
    expect(said.includes(key.slice(0, 9))).toBe(false);
    expect(unsaid(said, key)).toContain("[Hidden key: GitHub]");
  });
});
