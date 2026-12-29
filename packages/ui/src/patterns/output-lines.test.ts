import { describe, expect, test } from "bun:test";

import { type OutputLine, readOutput } from "./output-lines.ts";

const ESC = String.fromCharCode(27);
const textOf = (line: OutputLine | undefined) =>
  line?.kind === "text" ? line.runs.map((run) => run.text).join("") : null;
const textsOf = (text: string) => readOutput(text).lines.map(textOf);
const inksOf = (text: string) =>
  readOutput(text).lines.flatMap((line) =>
    line.kind === "text"
      ? line.runs.flatMap((run) => (run.ink ? [[run.text, run.ink]] : []))
      : [],
  );

describe("what a command printed", () => {
  test("says its exit code apart from its text", () => {
    const { exitCode } = readOutput("Exit code 1\nno such file");
    expect(exitCode).toBe(1);
    expect(textsOf("Exit code 1\nno such file")).toEqual(["no such file"]);
    expect(readOutput("Exit code 137")).toMatchObject({
      exitCode: 137,
      lines: [],
    });
    expect(readOutput("ok\nExit code 1").exitCode).toBeNull();
  });

  test("is nothing when the tool says so", () => {
    expect(readOutput("").lines).toEqual([]);
    expect(readOutput("(Bash completed with no output)").lines).toEqual([]);
  });

  test("in JSON is set on lines, unless that would change a value", () => {
    expect(textsOf('{"n":1,"s":["가"]}')).toEqual([
      "{",
      '  "n": 1,',
      '  "s": [',
      '    "가"',
      "  ]",
      "}",
    ]);
    expect(inksOf('{"n":1}')).toEqual([
      ["{", "quiet"],
      ['"n"', "name"],
      [":", "quiet"],
      ["1", "option"],
      ["}", "quiet"],
    ]);
    for (const kept of ['{"id":12345678901234567890}', '{"a":1,"a":2}', "[1,"])
      expect(textsOf(kept)).toEqual([kept]);
  });

  test("in a diff has what was added and removed, and ends with the diff", () => {
    const lines = readOutput(
      "diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same\n\n- 끝",
    ).lines;
    expect(
      lines.map((line) => (line.kind === "text" ? line.diff : null)),
    ).toEqual([
      "file",
      "meta",
      "meta",
      "meta",
      "place",
      "removed",
      "added",
      undefined,
      undefined,
      "removed",
    ]);
    expect(
      readOutput("- 하나\n- 둘").lines.every(
        (line) => line.kind === "text" && line.diff === undefined,
      ),
    ).toBe(true);
  });

  test("keeps a terminal's colours and drops their codes", () => {
    expect(
      readOutput(`${ESC}[1;32mok${ESC}[0m plain ${ESC}[31mbad`).lines,
    ).toEqual([
      {
        kind: "text",
        runs: [
          { text: "ok", ink: "string", bold: true },
          { text: " plain ", ink: undefined, bold: undefined },
          { text: "bad", ink: "failure", bold: undefined },
        ],
      },
    ]);
  });

  test("in a log has its times and its levels", () => {
    expect(inksOf("2026-12-01T10:00:00Z ERROR 연결 실패\nWARN 느림")).toEqual([
      ["2026-12-01T10:00:00Z", "quiet"],
      ["ERROR", "failure"],
      ["WARN", "warning"],
    ]);
  });

  test("of a file has its line numbers apart", () => {
    expect(inksOf("     1→a\n     2→b\n     3→c")).toEqual([
      ["     1→", "number"],
      ["     2→", "number"],
      ["     3→", "number"],
    ]);
  });

  test("says how much the record left out", () => {
    expect(
      readOutput("a\n... [3000 characters truncated] ...\nb").lines[1],
    ).toEqual({ kind: "cut", characters: 3000, total: null });
    expect(
      readOutput("a\n... [3000 of 9000 characters truncated] ...\nb").lines[1],
    ).toEqual({ kind: "cut", characters: 3000, total: 9000 });
  });

  test("keeps columns in line, but not words with two spaces", () => {
    expect(
      readOutput("NAME   READY\napi    1/1\nweb    0/1\ndb     1/1").columns,
    ).toBe(true);
    expect(readOutput("그냥 글  입니다\n다음 줄입니다").columns).toBe(false);
  });
});
