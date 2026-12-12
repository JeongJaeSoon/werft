import { describe, expect, test } from "bun:test";
import { eventToolCall, sessionEventPayloadSchema } from "@werft-ai/contracts";

import { claudeEventCodec } from "./event-codec.ts";

// A tool_use event as the Claude adapter's mapper publishes it, read the way
// the control plane reads it: through the codec's neutral `tool_call`.
function described(name: string, input: unknown) {
  const event = claudeEventCodec.withNeutralFields(
    sessionEventPayloadSchema.parse({
      event: "tool_use",
      data: {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: "toolu_1", name, input }],
        },
        parent_tool_use_id: null,
      },
    }),
  );
  const call = eventToolCall(event.data);
  if (call === null) throw new Error("the codec read no tool call");
  return claudeEventCodec.describeToolCall(call);
}

describe("claudeEventCodec.describeToolCall", () => {
  test("each built-in tool gets its kind and the input field it works on", () => {
    expect({
      Read: described("Read", { file_path: "src/server.ts", limit: 20 }),
      Edit: described("Edit", {
        file_path: "src/a.ts",
        old_string: "x",
        new_string: "y",
      }),
      Write: described("Write", { file_path: "out/report.md", content: "…" }),
      NotebookEdit: described("NotebookEdit", {
        notebook_path: "nb/run.ipynb",
        new_source: "print(1)",
      }),
      Bash: described("Bash", {
        command: "bun test src/a.test.ts\necho done",
        description: "Run the tests",
      }),
      Grep: described("Grep", { pattern: "createSession", path: "src" }),
      Glob: described("Glob", { pattern: "**/*.test.ts" }),
      WebFetch: described("WebFetch", {
        url: "https://example.com/docs",
        prompt: "summarize",
      }),
      WebSearch: described("WebSearch", { query: "bun 1.4.5 release notes" }),
    }).toEqual({
      Read: { kind: "read", target: "src/server.ts" },
      Edit: { kind: "edit", target: "src/a.ts" },
      Write: { kind: "edit", target: "out/report.md" },
      NotebookEdit: { kind: "edit", target: "nb/run.ipynb" },
      // The command's first line: the control plane cuts it further.
      Bash: { kind: "run", target: "bun test src/a.test.ts" },
      Grep: { kind: "search", target: "createSession" },
      Glob: { kind: "search", target: "**/*.test.ts" },
      // Only a fetch's url is known to hold a URL; a search's query is words.
      WebFetch: {
        kind: "web",
        target: "https://example.com/docs",
        targetIsUrl: true,
      },
      WebSearch: { kind: "web", target: "bun 1.4.5 release notes" },
    });
  });

  test("a tool it does not know is other with no target, nothing guessed", () => {
    for (const name of [
      "mcp__github__create_issue",
      "TodoWrite",
      "Agent",
      "Skill",
      "AskUserQuestion",
      "toString",
      "",
    ]) {
      expect(described(name, { file_path: "a.ts", command: "ls" })).toEqual({
        kind: "other",
        target: null,
      });
    }
  });

  test("an input it cannot read is other with no target", () => {
    for (const input of [
      null,
      "ls",
      ["ls"],
      {},
      { command: 42 },
      { command: "   \n  " },
      { file_path: "a.ts" },
    ]) {
      expect(described("Bash", input)).toEqual({ kind: "other", target: null });
    }
    // A deleted turn's call keeps its name with an empty input.
    expect(described("Read", {})).toEqual({ kind: "other", target: null });
  });
});
