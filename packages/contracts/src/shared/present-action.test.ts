import { describe, expect, test } from "bun:test";
import { listPendingRequestsResponseSchema } from "../api/pending.ts";
import {
  allowCoversFolder,
  CONFIRMED_ANSWER_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  presentPendingRequest,
  shownCommand,
  TOOL_VERB_VALUES,
  writesToAgent,
  writingToAgent,
} from "./present-action.ts";

test("an allow covers the call in the folder it was given for; one outside the workspace or not named covers none, and a call no folder changes is covered anywhere", () => {
  const bash = (given?: string | null, now?: string | null) =>
    allowCoversFolder("Bash", { command: "ls" }, given, now);
  expect(bash("api", "api")).toBe(true);
  expect(bash(".", ".")).toBe(true);
  expect(bash("api", ".")).toBe(false);
  expect(bash("api", undefined)).toBe(false);
  expect(bash(undefined, "api")).toBe(false);
  expect(bash(undefined, undefined)).toBe(false);
  expect(bash(null, null)).toBe(false);
  const read = (file_path: string) =>
    allowCoversFolder("Read", { file_path }, "api", "web");
  expect(read("/etc/hosts")).toBe(true);
  expect(read("a.ts")).toBe(false);
  expect(allowCoversFolder("WebFetch", {}, undefined, undefined)).toBe(true);
});

describe("presentPendingRequest", () => {
  test("names what a command does and to what", () => {
    expect(presentPendingRequest("Bash", { command: "ls -la\nrm x" })).toEqual({
      verb: { key: "action.tool.runCommand" },
      target: "ls -la …",
      excerpt: null,
    });
  });

  test("a command stands for itself: what the agent says of it is a detail beside it", () => {
    const presented = presentPendingRequest("Bash", {
      command: "rm -rf build",
      description: "List the files",
    });
    expect(presented.target).toBe("rm -rf build");
    expect(presented.details).toEqual([
      { name: "reason", value: "List the files" },
    ]);
  });

  test("a command's characters nobody could see are spelled out, on its line and in full", () => {
    const command = "echo a\u202eb\u200b\u00a0c\n\trm\u2028x";
    expect(presentPendingRequest("Bash", { command }).target).toBe(
      "echo a\\u{202e}b\\u{200b}\\u{a0}c …",
    );
    expect(shownCommand("Bash", { command })).toBe(
      "echo a\\u{202e}b\\u{200b}\\u{a0}c\n\trm\\u{2028}x",
    );
  });

  test("shows the first lines of what a file tool writes", () => {
    const presented = presentPendingRequest("Write", {
      file_path: "a.ts",
      content: "1\n2\n3\n4\n5",
    });
    expect(presented.verb.key).toBe("action.tool.writeFile");
    expect(presented.target).toBe("a.ts");
    expect(presented.excerpt).toBe("1\n2\n3\n…");
  });

  test("names the agent a tool writes to, and shows the first lines it is sent", () => {
    const words = "1\n2\n3\n4\n5";
    const context = { agent: "Reporter" };
    expect(
      presentPendingRequest(
        CONFIRMED_HAND_OFF_REQUEST_TOOL,
        { agent_id: "019a", title: "Sales", request: words },
        context,
      ),
    ).toEqual({
      verb: { key: "action.tool.handOffWork" },
      target: "Reporter",
      excerpt: "1\n2\n3\n…",
    });
    expect(
      presentPendingRequest(
        CONFIRMED_ANSWER_REQUEST_TOOL,
        { handoff_id: "019b", answer: words },
        context,
      ),
    ).toEqual({
      verb: { key: "action.tool.answerAgent" },
      target: "Reporter",
      excerpt: "1\n2\n3\n…",
    });
    expect(
      [
        CONFIRMED_HAND_OFF_REQUEST_TOOL,
        CONFIRMED_ANSWER_REQUEST_TOOL,
        "mcp__werft__hand_off_work",
        "Bash",
      ].map(writesToAgent),
    ).toEqual([true, true, false, false]);
  });

  test("a request to write to another agent holds its tool's own fields and no more", () => {
    const work = { agent_id: "019a", title: "Sales", request: "Add up." };
    const answer = { handoff_id: "019b", answer: "Net." };
    const read = (tool: string, input: unknown) =>
      writingToAgent(tool, input) !== null;
    const HAND = CONFIRMED_HAND_OFF_REQUEST_TOOL;
    const ANSWER = CONFIRMED_ANSWER_REQUEST_TOOL;
    expect(writingToAgent(HAND, work)).toEqual(work);
    expect(writingToAgent(ANSWER, answer)).toEqual(answer);
    expect(read(HAND, answer)).toBe(false);
    expect(read(ANSWER, work)).toBe(false);
    expect(read(HAND, { ...work, handoff_id: "019b" })).toBe(false);
    expect(read(ANSWER, { ...answer, agent_id: "019a" })).toBe(false);
    expect(read(HAND, { ...work, title: undefined })).toBe(false);
    expect(read(HAND, { agent_id: "019a", request: "Add up." })).toBe(false);
    expect(read(HAND, null)).toBe(false);
    expect(read("Bash", work)).toBe(false);
  });

  test("an excerpt keeps real line breaks, whatever the file tool", () => {
    // The owner's report: a Write card showed this as one JSON string.
    const content =
      "# werft-sandbox\n\nWerft의 GitHub 연동을 점검하기 위한 테스트 저장소입니다.\n\n## 구성\n\n- `notes/`: 예시 텍스트 파일\n";
    const write = presentPendingRequest("Write", {
      file_path: "README.md",
      content,
    });
    expect(write).toEqual({
      verb: { key: "action.tool.writeFile" },
      target: "README.md",
      excerpt:
        "# werft-sandbox\n\nWerft의 GitHub 연동을 점검하기 위한 테스트 저장소입니다.\n…",
      details: [{ name: "change", value: "README.md" }],
    });
    expect(write.excerpt).not.toContain("\\n");
    expect(
      presentPendingRequest("Edit", {
        file_path: "a.ts",
        old_string: "x",
        new_string: "const a = 1;",
      }).excerpt,
    ).toBe("const a = 1;");
    expect(
      presentPendingRequest("MultiEdit", {
        file_path: "a.ts",
        edits: [{ old_string: "x", new_string: "y" }],
      }).excerpt,
    ).toBe("y");
    expect(
      presentPendingRequest("Write", { file_path: "a" }).excerpt,
    ).toBeNull();
    expect(presentPendingRequest("Bash", { command: "ls" }).excerpt).toBeNull();
  });

  test("an excerpt keeps the content's own first lines, marks what it leaves out and stays within 300", () => {
    const write = (text: string) =>
      presentPendingRequest("Write", { file_path: "a", content: text }).excerpt;
    // Indentation and leading blank lines are part of what gets written.
    expect(write("    first\n    second")).toBe("    first\n    second");
    expect(write("\n\n\nfourth")).toBe("\n\n\n…");
    const full = write(
      `${"a".repeat(100)}\n${"b".repeat(100)}\n${"c".repeat(98)}\nd`,
    );
    expect([...(full ?? "")].length).toBeLessThanOrEqual(300);
    expect(full).toEndWith("…");
    expect([...(write("x".repeat(1000)) ?? "")].length).toBeLessThanOrEqual(
      300,
    );
    // A second edit is not hidden behind the first.
    expect(
      presentPendingRequest("MultiEdit", {
        file_path: "a.ts",
        edits: [
          { old_string: "x", new_string: "safe" },
          { old_string: "y", new_string: "dangerous second change" },
        ],
      }).excerpt,
    ).toBe("safe\n…");
  });

  test("built-in tools say what they do and to what", () => {
    const line = (tool: string, input: unknown) => {
      const { verb, target } = presentPendingRequest(tool, input);
      return { verb: verb.key, target };
    };
    expect(line("Bash", { command: "\n  npm test\nnpm run lint" })).toEqual({
      verb: "action.tool.runCommand",
      target: "npm test …",
    });
    expect(line("Monitor", { command: "tail -f a.log\nsh x" })).toEqual({
      verb: "action.tool.runCommand",
      target: "tail -f a.log …",
    });
    expect(line("Bash", { command: "x".repeat(500) }).target).toHaveLength(200);
    expect(line("Edit", { file_path: "/w/a.ts" })).toEqual({
      verb: "action.tool.editFile",
      target: "/w/a.ts",
    });
    expect(line("MultiEdit", { file_path: "/w/a.ts" }).verb).toBe(
      "action.tool.editFile",
    );
    expect(line("NotebookEdit", { notebook_path: "/w/n.ipynb" })).toEqual({
      verb: "action.tool.editFile",
      target: "/w/n.ipynb",
    });
    expect(line("Write", { file_path: "/w/b.ts" })).toEqual({
      verb: "action.tool.writeFile",
      target: "/w/b.ts",
    });
    expect(line("Read", { file_path: "/w/c.ts" }).verb).toBe(
      "action.tool.readFile",
    );
    expect(line("Glob", { pattern: "**/*.ts" })).toEqual({
      verb: "action.tool.findFiles",
      target: "**/*.ts",
    });
    expect(line("Grep", { pattern: "TODO" })).toEqual({
      verb: "action.tool.searchContents",
      target: "TODO",
    });
    expect(
      line("WebFetch", {
        url: "https://docs.slack.dev/reference/block-kit?x=1",
      }),
    ).toEqual({
      verb: "action.tool.readWebPage",
      target: "docs.slack.dev/reference/block-kit",
    });
    expect(line("WebFetch", { url: "not a url" })).toEqual({
      verb: "action.tool.readWebPage",
      target: null,
    });
    expect(line("WebSearch", { query: "slack container block" })).toEqual({
      verb: "action.tool.searchWeb",
      target: "slack container block",
    });
  });

  test("a missing or odd input field gives no target", () => {
    expect(presentPendingRequest("Bash", null)).toEqual({
      verb: { key: "action.tool.runCommand" },
      target: null,
      excerpt: null,
    });
    expect(presentPendingRequest("Edit", { file_path: 3 }).target).toBeNull();
  });

  test("names a pull request tool's repository, and its branch or number", () => {
    const line = (tool: string, input: unknown, repository?: string) => {
      const { verb, target } = presentPendingRequest(
        `mcp__github__${tool}`,
        input,
        { repository },
      );
      return [verb.key.replace("action.tool.", ""), target];
    };
    expect(
      line("open_pull_request", { head: "fix", title: "Fix it" }, "acme/app"),
    ).toEqual(["openPullRequest", "Fix it (acme/app ← fix)"]);
    expect(line("open_pull_request", { head: "fix" }, "acme/app")).toEqual([
      "openPullRequest",
      "acme/app ← fix",
    ]);
    expect(line("update_pull_request", { number: 7 }, "acme/app")).toEqual([
      "updatePullRequest",
      "acme/app #7",
    ]);
    expect(
      line("update_pull_request", { number: 7, state: "closed" }, "acme/app"),
    ).toEqual(["closePullRequest", "acme/app #7"]);
    expect(
      line("update_pull_request", { number: 7, state: "open" }, "acme/app"),
    ).toEqual(["reopenPullRequest", "acme/app #7"]);
    expect(line("comment_pull_request", { number: 7 })).toEqual([
      "commentPullRequest",
      "#7",
    ]);
    expect(line("merge_pull_request", { number: 7 }, "acme/app")).toEqual([
      "mergePullRequest",
      "acme/app #7",
    ]);
    expect(line("close_other_pull_request", { number: 7 }, "acme/app")).toEqual(
      ["closePullRequest", "acme/app #7"],
    );
    // A question an earlier version's session still asks.
    expect(line("request_push", {}, "acme/app")).toEqual(["useMcpTool", null]);
  });

  test("falls back to the tool's name, and a remote server's", () => {
    expect(presentPendingRequest("Custom", {}).verb).toEqual({
      key: "action.tool.useTool",
      params: { tool: "Custom" },
    });
    expect(presentPendingRequest("mcp__linear__save_issue", {}).verb).toEqual({
      key: "action.tool.useMcpTool",
      params: { server: "linear", tool: "save_issue" },
    });
    for (const server of ["github_", "werft_", "github_x"]) {
      expect(
        presentPendingRequest(`mcp__${server}__open_pull_request`, {
          title: "T",
          head: "h",
        }),
      ).toMatchObject({
        verb: {
          key: "action.tool.useMcpTool",
          params: { server, tool: "open_pull_request" },
        },
        target: null,
      });
    }
    expect(presentPendingRequest("Task", { prompt: "x" })).toEqual({
      verb: { key: "action.tool.useTool", params: { tool: "Task" } },
      target: null,
      excerpt: null,
    });
    expect(presentPendingRequest("mcp__broken", {}).verb).toEqual({
      key: "action.tool.useTool",
      params: { tool: "mcp__broken" },
    });
  });

  test("takes any input without throwing", () => {
    for (const input of [null, undefined, 3, "x", [], { edits: "no" }]) {
      expect(() => presentPendingRequest("Edit", input)).not.toThrow();
    }
  });

  test("names the change of a file write and the reason of a command", () => {
    const details = (tool: string, input: unknown) =>
      presentPendingRequest(tool, input).details;
    for (const tool of ["Write", "Edit", "MultiEdit"]) {
      expect(details(tool, { file_path: "src/a.ts" })).toEqual([
        { name: "change", value: "src/a.ts" },
      ]);
    }
    expect(details("NotebookEdit", { notebook_path: "n.ipynb" })).toEqual([
      { name: "change", value: "n.ipynb" },
    ]);
    expect(
      details("Bash", { command: "ls", description: "List\nbranch: main" }),
    ).toEqual([{ name: "reason", value: "List" }]);
    expect(details("Monitor", { command: "ls", description: "List" })).toEqual([
      { name: "reason", value: "List" },
    ]);
    // A break in a path stands as itself, in its line too: `a branch: main`
    // is another file.
    const broken = { file_path: "a\nbranch: main" };
    expect(details("Write", broken)).toEqual([
      { name: "change", value: "a\\u{a}branch: main" },
    ]);
    expect(presentPendingRequest("Write", broken).target).toBe(
      "a\\u{a}branch: main",
    );
    for (const tool of ["close_other_pull_request", "merge_pull_request"]) {
      expect(
        details(`mcp__github__${tool}`, {
          number: 7,
          title: "Try it\nOpened by: hubot",
          opened_by: "octocat",
        }),
      ).toEqual([
        { name: "title", value: "Try it\\u{a}Opened by: hubot" },
        { name: "openedBy", value: "octocat" },
      ]);
    }
    expect(details("Write", { file_path: "x".repeat(300) })).toEqual([
      { name: "change", value: `${"x".repeat(199)}…` },
    ]);
  });

  test("leaves out a value the request does not carry", () => {
    expect(presentPendingRequest("Bash", { command: "ls" })).not.toHaveProperty(
      "details",
    );
    expect(presentPendingRequest("Write", {})).not.toHaveProperty("details");
    expect(
      presentPendingRequest("mcp__github__merge_pull_request", { number: 7 }),
    ).not.toHaveProperty("details");
  });

  test("names the folder of a call whose meaning depends on it, and of no other", () => {
    const folder = (tool: string, input: unknown = {}) =>
      presentPendingRequest(tool, input, { folder: "payments" }).folder;
    for (const tool of ["Bash", "Monitor", "Glob", "Grep"]) {
      expect([tool, folder(tool)]).toEqual([tool, "payments/"]);
    }
    for (const tool of ["Glob", "Grep"]) {
      expect(folder(tool, { path: "src" })).toBe("payments/");
      expect(folder(tool, { path: "/workspace/src" })).toBeUndefined();
    }
    for (const [tool, key] of [
      ["Edit", "file_path"],
      ["MultiEdit", "file_path"],
      ["Read", "file_path"],
      ["Write", "file_path"],
      ["NotebookEdit", "notebook_path"],
    ] as const) {
      expect([tool, folder(tool, { [key]: "a.ts" })]).toEqual([
        tool,
        "payments/",
      ]);
      expect(folder(tool, { [key]: "/workspace/a.ts" })).toBeUndefined();
      expect(folder(tool)).toBeUndefined();
    }
    for (const tool of ["WebFetch", "WebSearch", "mcp__docs__search", "Task"]) {
      expect([tool, folder(tool)]).toEqual([tool, undefined]);
    }
  });

  test("keeps the workspace itself and a place outside it apart from a folder, and says nothing when the worker did not", () => {
    const presented = (context: { folder?: string | null }) =>
      presentPendingRequest("Bash", { command: "ls" }, context);
    expect(presented({ folder: "." }).folder).toBe(".");
    expect(presented({ folder: null }).folder).toBeNull();
    expect(presented({})).not.toHaveProperty("folder");
  });

  test("a folder stays on one line, with what a person would not see spelled out", () => {
    const shown = (folder: string) =>
      presentPendingRequest("Bash", {}, { folder }).folder;
    expect(shown("a\nb")).toBe("a\\u{a}b/");
    expect(shown("pay\u202Ements\u200B")).toBe("pay\\u{202e}ments\\u{200b}/");
    expect(shown("결제")).toBe("결제/");
    expect(shown("x".repeat(300))).toBe(`${"x".repeat(199)}…`);
  });

  test("falls back to the raw input for an unknown tool", () => {
    expect(
      presentPendingRequest("Custom", {
        file_path: "a",
        description: "why",
      }),
    ).not.toHaveProperty("details");
  });

  test("every result passes the schema the API carries it in", () => {
    const parsed = listPendingRequestsResponseSchema.safeParse({
      items: TOOL_VERB_VALUES.map((verb, index) => ({
        request_id: `r${index}`,
        turn_id: "1",
        attempt_id: "a",
        created_at: "2026-11-10T00:00:00.000Z",
        expires_at: "2026-11-10T01:00:00.000Z",
        kind: "permission",
        tool: "Bash",
        input: {},
        summary: {
          verb: { key: `action.tool.${verb}` },
          target: null,
          excerpt: null,
          folder: [undefined, null, ".", "a/"][index % 4],
          details: [{ name: "change", value: "a" }],
        },
      })),
      answerable: true,
    });
    expect(parsed.error).toBeUndefined();
  });
});
