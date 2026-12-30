import { describe, expect, test } from "bun:test";
import {
  APPROVAL_FIELDS,
  SLACK_INTERACTION_ACTIONS,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import {
  type SlackPrompt,
  type SlackPromptMessageOptions,
  slackPromptMessage,
} from "./slack-prompts.ts";
import { SLACK_REQUEST_INPUT_MESSAGES } from "./slack-request-input.ts";

const SESSION = "019a0000-0000-7000-8000-0000000000a5";
const LINK = `https://console.example/sessions/${SESSION}`;
const { permissionAllow, permissionDeny, permissionSeeAll } =
  SLACK_INTERACTION_ACTIONS;

type Run = { text: string; style?: { bold?: true; code?: true } };
type Block = {
  type: string;
  text?: { text: string };
  title?: { text: string };
  accessory?: { action_id: string; value: string; style?: string };
  elements?: { type: string; action_id?: string; elements?: Run[] }[];
  child_blocks?: Block[];
};

const card = (
  tool: string,
  input: unknown,
  options: Partial<SlackPromptMessageOptions> = {},
  more: Partial<Extract<SlackPrompt, { kind: "permission" }>> = {},
) =>
  slackPromptMessage(
    {
      kind: "permission",
      sessionId: SESSION,
      requestId: "req_1",
      tool,
      input,
      context: {},
      expiresAt: "2026-12-28T00:00:00.000Z",
      ...more,
    },
    { locale: "en", requesterSlackUserId: null, linkUrl: LINK, ...options },
  ).blocks as Block[];

const runsOf = (block: Block | undefined) =>
  block?.elements?.flatMap(({ elements }) => elements ?? []) ?? [];
/** The fields a card lists open, as `name value` lines. */
const fieldsOf = (blocks: Block[]) =>
  blocks
    .filter(({ elements }) => elements?.[0]?.type === "rich_text_section")
    .flatMap(runsOf)
    .map(({ text }) => text)
    .join("");
const foldedOf = (blocks: Block[]) =>
  blocks.find(({ type }) => type === "container");
const seeAllOf = (blocks: Block[]) =>
  blocks.filter(({ accessory }) => accessory?.action_id === permissionSeeAll);
const answersOf = (blocks: Block[]) =>
  blocks
    .filter(({ type }) => type === "actions")
    .flatMap(({ elements }) => elements?.map(({ action_id }) => action_id));

const LONG = "a line of it\n".repeat(400);
const REVIEW = "mcp__github__submit_review";

describe("what decides a call comes first on its card", () => {
  test("a review: the verdict and the pull request, then the text folded", () => {
    const blocks = card(REVIEW, {
      body: LONG,
      event: "APPROVE",
      commit_id: "abc1234",
      number: 7,
    });
    expect(fieldsOf(blocks)).toBe("number 7\nevent APPROVE\ncommit_id abc1234");
    const [name, , value] = runsOf(
      blocks.find(({ type }) => type === "rich_text"),
    );
    expect(name?.style).toEqual({ bold: true });
    expect(value?.style).toEqual({ code: true });
    const folded = foldedOf(blocks);
    expect(folded?.title?.text).toBe("Rest of the input");
    expect(runsOf(folded?.child_blocks?.[0])[0]?.text).toStartWith(
      "body:\na line of it",
    );
    expect(blocks.findIndex(({ type }) => type === "rich_text")).toBeLessThan(
      blocks.findIndex(({ type }) => type === "container"),
    );
  });

  test.each([
    ["Write", { file_path: "src/a.ts", content: LONG }, "", "content:"],
    [
      "Edit",
      {
        file_path: "src/a.ts",
        old_string: LONG,
        new_string: "b",
        replace_all: true,
      },
      "replace_all true",
      "old_string:",
    ],
    [
      "MultiEdit",
      { file_path: "src/a.ts", edits: [{ old_string: LONG, new_string: "b" }] },
      "",
      "edits:",
    ],
    [
      "NotebookEdit",
      {
        notebook_path: "src/a.ts",
        cell_id: "c1",
        edit_mode: "replace",
        new_source: LONG,
      },
      "cell_id c1\nedit_mode replace",
      "new_source:",
    ],
  ])(
    "%s: the file on the first line, what is done next, the text folded",
    (tool, input, fields, folded) => {
      const blocks = card(tool, input);
      expect(blocks[1]?.text?.text).toEndWith(": src/a.ts");
      expect(fieldsOf(blocks)).toBe(fields);
      expect(foldedOf(blocks)?.title?.text).toBe("Rest of the input");
      expect(runsOf(foldedOf(blocks)?.child_blocks?.[0])[0]?.text).toStartWith(
        folded,
      );
    },
  );

  test("a path too long for the first line is listed whole", () => {
    const path = `src/${"deep/".repeat(80)}a.ts`;
    expect(fieldsOf(card("Write", { file_path: path, content: "x" }))).toBe(
      `file_path ${path}`,
    );
  });

  test.each(Object.entries(APPROVAL_FIELDS))(
    "%s is laid out as the table says",
    (tool, kinds) => {
      const names = Object.keys(kinds);
      const input = Object.fromEntries(
        [...names].reverse().map((name) => [name, `the ${name}`]),
      );
      const blocks = card(tool, input);
      const { text } = blocks[1] as { text: { text: string } };
      const listed = names.filter(
        (name) =>
          kinds[name as keyof typeof kinds] === "decides" &&
          !text.text.endsWith(`: the ${name}`),
      );
      expect(fieldsOf(blocks)).toBe(
        listed.map((name) => `${name} the ${name}`).join("\n"),
      );
      expect(
        foldedOf(blocks)
          ?.child_blocks?.flatMap(runsOf)
          .map((run) => run.text)
          .join("") ?? "",
      ).toBe(
        names
          .filter((name) => kinds[name as keyof typeof kinds] === "text")
          .map((name) => `${name}: the ${name}`)
          .join("\n"),
      );
    },
  );
});

describe("a card that cannot show all of a request", () => {
  const cut: [string, string, unknown][] = [
    ["a long text", "Write", { file_path: "a.ts", content: LONG }],
    ["a long command", "Bash", { command: `echo ${"x".repeat(3000)}` }],
    ["a long field that decides", REVIEW, { event: "x".repeat(3000) }],
    ["a tool it does not know", "mcp__docs__save", { text: LONG }],
  ];
  const whole: [string, string, unknown][] = [
    ["a short text", "Write", { file_path: "a.ts", content: "1\n2\n3\n4\n5" }],
    ["a short command", "Bash", { command: "rm -rf build" }],
    ["short fields", REVIEW, { event: "APPROVE", number: 7 }],
    ["a tool it does not know", "mcp__docs__save", { text: "short" }],
    ["nothing", "mcp__docs__list", {}],
  ];

  test.each(cut)("says so once and opens the rest: %s", (_, tool, input) => {
    for (const locale of USER_LOCALE_VALUES) {
      const copy = SLACK_REQUEST_INPUT_MESSAGES[locale];
      const blocks = card(tool, input, { locale });
      const [line, ...more] = seeAllOf(blocks);
      expect(more).toEqual([]);
      expect(line).toEqual({
        type: "section",
        text: { type: "plain_text", text: copy.cut, emoji: false },
        accessory: {
          type: "button",
          action_id: permissionSeeAll,
          text: { type: "plain_text", text: copy.seeAll, emoji: false },
          value: JSON.stringify({ s: SESSION, r: "req_1" }),
        },
      } as never);
      expect(blocks[blocks.indexOf(line as Block) + 1]?.type).toBe("actions");
    }
  });

  test.each(whole)(
    "has nothing to open when it shows all: %s",
    (_, tool, input) => {
      const blocks = card(tool, input);
      expect(seeAllOf(blocks)).toEqual([]);
      expect(JSON.stringify(blocks)).not.toContain(
        SLACK_REQUEST_INPUT_MESSAGES.en.cut,
      );
    },
  );

  test.each([...cut, ...whole])(
    "always takes both answers: %s",
    (_, tool, input) => {
      expect(answersOf(card(tool, input))).toEqual([
        permissionAllow,
        permissionDeny,
      ]);
    },
  );

  test("a hidden value alone opens nothing", () => {
    const guard = (text: string) => text.replaceAll("hunter", "…");
    const blocks = card("Bash", { command: "login hunter" }, { guard });
    expect(JSON.stringify(blocks)).not.toContain("hunter");
    expect(seeAllOf(blocks)).toEqual([]);
  });
});

test("every language has every word of a request's input", () => {
  for (const locale of USER_LOCALE_VALUES) {
    for (const word of Object.values(SLACK_REQUEST_INPUT_MESSAGES[locale])) {
      expect(word).not.toBe("");
    }
    // Slack's limit on a window's title.
    expect(
      [...SLACK_REQUEST_INPUT_MESSAGES[locale].windowTitle].length,
    ).toBeLessThanOrEqual(24);
  }
});
