import { describe, expect, test } from "bun:test";
import { presentPendingRequest } from "@werft-ai/contracts";
import { SLACK_SUMMARY_MESSAGES } from "./slack-prompt-summary.ts";
import { type SlackPrompt, slackPromptMessage } from "./slack-prompts.ts";

// The web side of this check is `packages/react/src/components/session/
// tool-summary.view-model.test.tsx`: the same requests, the same view model
// (`presentPendingRequest`), drawn there as React and here as Slack blocks.
// Keep the two REQUESTS lists equal.
const REQUESTS = [
  {
    tool: "Bash",
    input: { command: "git status", description: "Check the tree" },
  },
  {
    tool: "Write",
    input: {
      file_path: "src/a.ts",
      content: "first\nsecond\nthird\nfourth\nfifth\n",
    },
  },
  {
    tool: "Edit",
    input: {
      file_path: "src/b.ts",
      old_string: "one",
      new_string: "two\nthree",
    },
  },
  { tool: "Read", input: { file_path: "README.md" } },
  { tool: "WebFetch", input: { url: "https://example.com/docs" } },
  { tool: "mcp__docs__search", input: { query: "retention" } },
  { tool: "mcp__werft___post_to_thread", input: { text: "hi" } },
  { tool: "mcp__github___merge_pull_request", input: { number: 7 } },
  { tool: "Frobnicate", input: {} },
] as const;

const SESSION = "019a0000-0000-7000-8000-0000000000a5";

const prompt = (request: (typeof REQUESTS)[number]): SlackPrompt => ({
  kind: "permission",
  sessionId: SESSION,
  requestId: "toolu_1",
  tool: request.tool,
  input: request.input,
  context: {},
  expiresAt: "2026-11-03T00:00:00Z",
});

/** Every string a card holds, the folded raw input included. */
function textsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textsOf);
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(textsOf);
  }
  return [];
}

describe("the Slack permission card and its view model", () => {
  test.each([...REQUESTS])(
    "the $tool card shows the view model's verb, target and excerpt",
    (request) => {
      const presented = presentPendingRequest(request.tool, request.input);
      const { blocks } = slackPromptMessage(prompt(request), {
        locale: "en",
        requesterSlackUserId: null,
      });
      // The request in plain words sits above the folded raw input.
      const lines = textsOf(blocks.slice(0, 4));
      const name = presented.verb.key.slice(
        "action.tool.".length,
      ) as keyof (typeof SLACK_SUMMARY_MESSAGES)["en"];
      let verb = SLACK_SUMMARY_MESSAGES.en[name];
      for (const [key, value] of Object.entries(presented.verb.params ?? {})) {
        verb = verb.replace(`{${key}}`, () => value);
      }
      expect(lines.some((line) => line.includes(verb))).toBe(true);
      if (presented.target !== null) {
        expect(
          lines.some((line) => line.includes(presented.target ?? "")),
        ).toBe(true);
      }
      if (presented.excerpt !== null) {
        expect(
          lines.some((line) => line.includes(presented.excerpt ?? "")),
        ).toBe(true);
      }
    },
  );

  test.each([
    {
      tool: "Bash",
      input: { command: "git status", description: "Check the tree" },
      context: {},
      lines: ["Run a command", "Why · Check the tree"],
    },
    {
      tool: "Write",
      input: { file_path: "src/a.ts" },
      context: {},
      lines: ["Write a file", "Change · src/a.ts"],
    },
    {
      tool: "Bash",
      input: { command: "git status", description: "Check the tree" },
      context: { folder: "payments" },
      lines: ["Run a command", "Folder · payments/\nWhy · Check the tree"],
    },
    {
      tool: "Bash",
      input: { command: "ls" },
      context: { folder: "." },
      lines: ["Run a command", "Folder · Top folder of the workspace"],
    },
    {
      tool: "Bash",
      input: { command: "ls" },
      context: { folder: null },
      lines: ["Run a command", "Folder · Outside the workspace"],
    },
  ])(
    "the $tool card lists the named values under its line, each value once",
    ({ lines, ...request }) => {
      const { blocks } = slackPromptMessage(
        { ...prompt(REQUESTS[0]), ...request },
        { locale: "en", requesterSlackUserId: null },
      );
      const shown = blocks.slice(1, 3).map((block) => textsOf(block).at(-1));
      expect(shown).toEqual([...lines]);
    },
  );

  test.each([
    ["ko", "werft_의 post_to_thread 도구 사용"],
    ["en", "Use the post_to_thread tool of werft_"],
    ["ja", "werft_のpost_to_threadツールの使用"],
  ] as const)("the server is named whole in %s", (locale, line) => {
    const { blocks } = slackPromptMessage(
      prompt({ tool: "mcp__werft___post_to_thread", input: { text: "hi" } }),
      { locale, requesterSlackUserId: null },
    );
    expect(textsOf(blocks.slice(0, 4)).join("\n")).toContain(line);
  });

  test("the fixtures exercise a target and an excerpt, or the check above proves nothing", () => {
    const presented = REQUESTS.map((request) =>
      presentPendingRequest(request.tool, request.input),
    );
    expect(presented.some((entry) => entry.target !== null)).toBe(true);
    expect(presented.some((entry) => entry.excerpt !== null)).toBe(true);
  });
});
