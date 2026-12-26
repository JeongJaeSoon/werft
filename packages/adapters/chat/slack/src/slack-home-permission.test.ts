import { describe, expect, test } from "bun:test";
import {
  CONFIRMED_ANSWER_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  HANDOFF_WRITING_MAX,
  SLACK_INTERACTION_ACTIONS,
  THREAD_POST_REQUEST_TOOL,
  type UserLocale,
} from "@werft-ai/contracts";
import { slackHomePermissionView } from "./slack-home-view.ts";
import { slackOutboxGuard } from "./slack-outbox-render.ts";
import {
  SLACK_PROMPT_MESSAGES,
  type SlackPrompt,
  type SlackPromptMessageOptions,
  slackPromptMessage,
} from "./slack-prompts.ts";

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
const windowOf = (prompt: Permission, over = {}) =>
  slackHomePermissionView(
    prompt,
    { s: SESSION, r: "req_1", c: "D0ME", m: "1.2", t: "1.1", h: true },
    { ...options, ...over },
  ).blocks as Block[];

/** The preformatted texts of the blocks, one after another. */
const written = (blocks: Block[]) =>
  blocks
    .filter(({ type }) => type === "rich_text")
    .map(({ elements }) => elements?.[0]?.elements?.[0]?.text)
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
});
