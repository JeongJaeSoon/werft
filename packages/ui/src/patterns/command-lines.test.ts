import { describe, expect, test } from "bun:test";

import { commandLines } from "./command-lines.ts";

const textOf = (source: string) =>
  commandLines(source)
    .flatMap((line) => line.runs.map((run) => run.text))
    .join("");
/** Each line as its depth and its text. */
const shape = (source: string) =>
  commandLines(source).map(({ depth, runs }) => [
    depth,
    runs.map((run) => run.text).join(""),
  ]);
const inks = (source: string) =>
  commandLines(source).flatMap((line) =>
    line.runs.flatMap((run) => (run.ink ? [[run.text.trim(), run.ink]] : [])),
  );

describe("a command's lines", () => {
  test("start at each command, a pipe one step in, a loop's body one step in", () => {
    expect(
      shape("cd /srv && git -C app log --oneline | head -n 3; make build"),
    ).toEqual([
      [0, "cd /srv && "],
      [0, "git -C app log --oneline "],
      [1, "| head -n 3; "],
      [0, "make build"],
    ]);
    expect(shape("for f in a b; do cat $f; done")).toEqual([
      [0, "for f in a b; do "],
      [1, "cat $f; "],
      [0, "done"],
    ]);
    expect(shape("if test -f a; then cat a; else touch a; fi")).toEqual([
      [0, "if test -f a; then "],
      [1, "cat a; "],
      [0, "else "],
      [1, "touch a; "],
      [0, "fi"],
    ]);
  });

  test("tell the program, its options and its quoted words apart", () => {
    expect(inks(`gh pr merge 41 --squash --subject "fix: 결제"`)).toEqual([
      ["gh", "name"],
      ["pr", "name"],
      ["merge", "name"],
      ["--squash", "option"],
      ["--subject", "option"],
      [`"fix: 결제"`, "string"],
    ]);
    // Inside a quoted word, a command keeps to the quote; on its own it has colours.
    expect(inks("echo $(date -u) > out.txt")).toEqual([
      ["echo", "name"],
      ["$(", "quiet"],
      ["date", "name"],
      ["-u", "option"],
      [") >", "quiet"],
    ]);
  });

  const TEXTS: Readonly<Record<string, string>> = {
    "an open quote": `echo "안녕`,
    "an open loop": "for f in *; do echo $f",
    "what is no command": ")) && ((",
    "HTML in it": `curl -d '<img src=x onerror="alert(1)">&amp;' https://example.com`,
    "a here-document":
      "cat <<'EOF' > a.md\n# 제목\n\n  <b>글</b>\nEOF\ngit add a.md",
    "an escaped backtick": "echo `echo \\`date -u\\`` && ls",
    "blank lines and trailing space": "\n\nls -la  \n\n  pwd \n",
    "a word like a built-in name": "constructor && toString --valueOf",
    empty: "",
    "very long": Array.from(
      { length: 3_000 },
      (_, index) => `echo ${index} | tee -a "log ${index}"`,
    ).join(" && "),
  };
  for (const [name, source] of Object.entries(TEXTS))
    test(`put together are the command to the letter: ${name}`, () => {
      expect(textOf(source)).toBe(source);
    });

  test("of a broken command are its own, with no colours", () => {
    expect(commandLines(`echo "안녕\nls`)).toEqual([
      { runs: [{ text: `echo "안녕\n` }], depth: 0, next: false },
      { runs: [{ text: "ls" }], depth: 0, next: false },
    ]);
  });
});
