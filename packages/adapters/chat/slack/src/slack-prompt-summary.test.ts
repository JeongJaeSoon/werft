import { describe, expect, test } from "bun:test";
import {
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
import {
  SLACK_SUMMARY_MESSAGES,
  summarizeToolRequest,
  summaryRows,
} from "./slack-prompt-summary.ts";

const REPO = "JeongJaeSoon/werft-sandbox";
const BRANCH = "agent/8daa1a1e-0000-7000-8000-000000000000";

/** A GitHub tool's input as the engine would send it: parsed, not guessed. */
function githubInput(tool: GitHubMcpTool, raw: unknown): unknown {
  return GITHUB_MCP_TOOL_ARGUMENTS[tool].parse(raw);
}

/** The line alone; which verb and target a tool gets is contracts' to test. */
const ko = (tool: string, input: unknown, context = {}) => {
  const { verb, target } = summarizeToolRequest(tool, input, context, "ko");
  return { verb, target };
};

describe("summarizeToolRequest", () => {
  test("a tool's verb, target and excerpt arrive in the reader's language", () => {
    expect(
      summarizeToolRequest(
        "Bash",
        { command: "npm test", description: "Run the tests" },
        {},
        "ko",
      ),
    ).toEqual({
      verb: "명령 실행",
      target: "Run the tests",
      excerpt: null,
      details: [{ label: "까닭", value: "Run the tests" }],
    });
    expect(
      summarizeToolRequest(
        "Write",
        { file_path: "a.ts", content: "1\n2\n3\n4" },
        {},
        "en",
      ),
    ).toEqual({
      verb: "Write a file",
      target: "a.ts",
      excerpt: "1\n2\n3\n…",
      details: [{ label: "Change", value: "a.ts" }],
    });
  });

  test("GitHub tools read the repository's name through their context", () => {
    const context = { repository: REPO };
    const said = (tool: GitHubMcpTool, raw: unknown) =>
      ko(`mcp__github__${tool}`, githubInput(tool, raw), context);
    expect(
      said("open_pull_request", { title: "feat: e2e 추가", head: BRANCH }),
    ).toEqual({
      verb: "PR 열기",
      target: `feat: e2e 추가 (${REPO} ← ${BRANCH})`,
    });
    const number = 7;
    expect(said("update_pull_request", { number, body: "more" })).toEqual({
      verb: "PR 고치기",
      target: `${REPO} #7`,
    });
    expect(said("update_pull_request", { number, state: "closed" })).toEqual({
      verb: "PR 닫기",
      target: `${REPO} #7`,
    });
    expect(said("update_pull_request", { number, state: "open" })).toEqual({
      verb: "PR 다시 열기",
      target: `${REPO} #7`,
    });
    expect(said("comment_pull_request", { number, body: "hi" })).toEqual({
      verb: "PR에 댓글",
      target: `${REPO} #7`,
    });
    expect(
      ko(
        "mcp__github__attach_repository",
        githubInput("attach_repository", { repository_id: "repo-2" }),
        { repository: "JeongJaeSoon/other" },
      ),
    ).toEqual({ verb: "저장소 붙이기", target: "JeongJaeSoon/other" });
  });

  test.each([
    ["close_other_pull_request", {}, ["PR 닫기", "Close a PR", "PRをクローズ"]],
    [
      "merge_pull_request",
      { commit_sha: "a".repeat(40) },
      ["PR 병합", "Merge a PR", "PRをマージ"],
    ],
  ] as const)(
    "%s says which one: repository, number, title and who opened it",
    (tool, more, [ko, en, ja]) => {
      const said = (locale: "ko" | "en" | "ja") => {
        const summary = summarizeToolRequest(
          `mcp__github__${tool}`,
          githubInput(tool, {
            number: 7,
            title: "Try it",
            opened_by: "octocat",
            ...more,
          }),
          { repository: REPO },
          locale,
        );
        return summaryRows(
          summary,
          `${summary.verb}: ${summary.target}`,
          (value) => value,
        ).map((row) => (row as { text: string }).text);
      };
      expect(said("ko")).toEqual([
        `${ko}: ${REPO} #7`,
        "제목 · Try it\n연 사람 · octocat",
      ]);
      expect(said("en")).toEqual([
        `${en}: ${REPO} #7`,
        "Title · Try it\nOpened by · octocat",
      ]);
      expect(said("ja")).toEqual([
        `${ja}: ${REPO} #7`,
        "タイトル · Try it\n作成者 · octocat",
      ]);
    },
  );

  test("opening a PR with no title is still summarized, not a generic line", () => {
    const input = githubInput("open_pull_request", { head: BRANCH });
    expect(
      ko("mcp__github__open_pull_request", input, { repository: REPO }),
    ).toEqual({ verb: "PR 열기", target: `${REPO} ← ${BRANCH}` });
  });

  test("a repository whose name is not known is left out", () => {
    const input = githubInput("open_pull_request", {
      title: "feat: x",
      head: BRANCH,
    });
    expect(ko("mcp__github__open_pull_request", input)).toEqual({
      verb: "PR 열기",
      target: `feat: x (${BRANCH})`,
    });
    // Nothing to say: the generic remote MCP line.
    expect(ko("mcp__github__attach_repository", {})).toEqual({
      verb: "github의 attach_repository 도구 사용",
      target: null,
    });
    expect(
      ko(
        "mcp__github__update_pull_request",
        githubInput("update_pull_request", { title: "t", number: 7 }),
      ),
    ).toEqual({ verb: "PR 고치기", target: "#7" });
  });

  test("the tool and server names are filled into each language's wording", () => {
    expect(ko("mcp__linear__save_issue", { title: "x" })).toEqual({
      verb: "linear의 save_issue 도구 사용",
      target: null,
    });
    expect(
      summarizeToolRequest("mcp__linear__save_issue", {}, {}, "en"),
    ).toEqual({
      verb: "Use the save_issue tool of linear",
      target: null,
      excerpt: null,
    });
    expect(ko("Task", { prompt: "x" })).toEqual({
      verb: "Task 도구 사용",
      target: null,
    });
  });

  test("every language has every summary", () => {
    for (const locale of USER_LOCALE_VALUES) {
      for (const word of Object.values(SLACK_SUMMARY_MESSAGES[locale])) {
        expect(word).not.toBe("");
      }
      expect(SLACK_SUMMARY_MESSAGES[locale].useTool).toContain("{tool}");
      expect(SLACK_SUMMARY_MESSAGES[locale].useMcpTool).toContain("{server}");
    }
  });
});
