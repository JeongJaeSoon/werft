import { expect, test } from "bun:test";
import { askedFields } from "./approval-fields.ts";

const MERGE = "mcp__github__merge_pull_request";
const REVIEW = "mcp__github__submit_review";

test.each([
  [
    "Write",
    { content: "a\nb", file_path: "src/a.ts" },
    [["file_path", "src/a.ts"]],
    { content: "a\nb" },
  ],
  [
    "Edit",
    { new_string: "b", old_string: "a", replace_all: true, file_path: "a.ts" },
    [
      ["file_path", "a.ts"],
      ["replace_all", "true"],
    ],
    { old_string: "a", new_string: "b" },
  ],
  [
    "MultiEdit",
    { edits: [{ old_string: "a", new_string: "b" }], file_path: "a.ts" },
    [["file_path", "a.ts"]],
    { edits: [{ old_string: "a", new_string: "b" }] },
  ],
  [
    "NotebookEdit",
    {
      new_source: "x = 1",
      edit_mode: "delete",
      cell_type: "code",
      cell_id: "c1",
      notebook_path: "n.ipynb",
    },
    [
      ["notebook_path", "n.ipynb"],
      ["cell_id", "c1"],
      ["cell_type", "code"],
      ["edit_mode", "delete"],
    ],
    { new_source: "x = 1" },
  ],
  [
    REVIEW,
    { body: "Good.", event: "APPROVE", number: 7 },
    [
      ["number", "7"],
      ["event", "APPROVE"],
    ],
    { body: "Good." },
  ],
])(
  "%s: what decides comes first, the text after it",
  (tool, input, decides, rest) => {
    expect(askedFields(tool, input, null)).toEqual({ decides, rest } as never);
  },
);

test("a call with no text in it has no rest", () => {
  const input = { workflow: "ci.yml", ref: "main", inputs: { dry: "1" } };
  expect(askedFields("mcp__github__dispatch_workflow", input, null)).toEqual({
    decides: [
      ["workflow", "ci.yml"],
      ["ref", "main"],
      ["inputs", '{"dry":"1"}'],
    ],
  });
});

test("a value holds one line, whole, whatever is in it", () => {
  const long = "x".repeat(10_000);
  expect(
    askedFields(
      REVIEW,
      { number: 7, event: "a\nb\tc\u202ed", commit_id: "" },
      null,
    )?.decides,
  ).toEqual([
    ["number", "7"],
    ["event", "a\\nb\\tc\\u{202e}d"],
    ["commit_id", '""'],
  ]);
  expect(askedFields("Write", { file_path: long }, null)?.decides).toEqual([
    ["file_path", long],
  ]);
});

test("an argument the table does not name decides, one named as an object's own method too", () => {
  const input = { file_path: "a.ts", toString: "x", mode: "0777" };
  expect(askedFields("Write", input, "a.ts")).toEqual({
    decides: [
      ["toString", "x"],
      ["mode", "0777"],
    ],
  });
});

test("what the line above says whole is not said again, and what it cut is", () => {
  const path = "x".repeat(300);
  const of = (tool: string, input: object, target: string) =>
    askedFields(tool, input, target)?.decides;
  expect(of("Write", { file_path: "a.ts" }, "a.ts")).toEqual([]);
  expect(of("Write", { file_path: path }, `${path.slice(0, 199)}…`)).toEqual([
    ["file_path", path],
  ]);
  expect(of(MERGE, { number: 12 }, "acme/app #12")).toEqual([]);
  expect(of(MERGE, { number: 2 }, "acme/app #12")).toEqual([["number", "2"]]);
  // A title that reads as the number is not the number.
  expect(of(MERGE, { title: "12" }, "acme/app #12")).toEqual([["title", "12"]]);
});

test("a tool that is not in the table, and an input that is no object, are not laid out", () => {
  expect(askedFields("Bash", { command: "ls" }, null)).toBeNull();
  expect(askedFields("toString", { command: "ls" }, null)).toBeNull();
  expect(askedFields("Write", "a.ts", null)).toBeNull();
});
