// Checks whether a test file notices when a condition is wrong. A mutant is a
// copy of the source with one comparison or boolean operator flipped. When the
// test still passes against a mutant, the mutant "survived": nothing in that
// test guards the condition.
//
// Run from the repository root:
//   bun scripts/mutate-check.ts --test <test file> <source file>:<line>
//   bun scripts/mutate-check.ts --table
//
// With --test, the test file runs once on the unchanged source and then once for
// each mutant of the line. No other test file runs. Survivors are listed as
// `file:line  original → mutant`.
//
// The source file is restored when the run ends, also after Ctrl-C, SIGTERM or
// a closed terminal. It is not restored after SIGQUIT (Ctrl-\) or SIGKILL, so
// check `git diff` after either. Do not edit the source file while the check
// runs. A flipped loop condition can loop forever. Press Ctrl-C to stop it.
//
// --table prints a Markdown table to paste into a pull request body. It has one
// row for each line with an operator to flip that was added or changed in a
// commit since origin/main. Test files are left out. Fill in the second column
// with the test that fails when you flip the condition. A condition without such
// an operator, such as `if (ready)`, gets no row.
//
// Exit 0: every mutant made the test fail, or the table was printed.
// Exit 1: at least one mutant survived.
// Exit 2: nothing was checked.

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { testRun } from "./changed.ts";

const USAGE = `usage: bun scripts/mutate-check.ts --test <test file> <source file>:<line>
       bun scripts/mutate-check.ts --table`;

const SWAPS = new Map<ts.SyntaxKind, string>([
  [ts.SyntaxKind.EqualsEqualsEqualsToken, "!=="],
  [ts.SyntaxKind.ExclamationEqualsEqualsToken, "==="],
  [ts.SyntaxKind.EqualsEqualsToken, "!="],
  [ts.SyntaxKind.ExclamationEqualsToken, "=="],
  [ts.SyntaxKind.LessThanToken, ">="],
  [ts.SyntaxKind.GreaterThanEqualsToken, "<"],
  [ts.SyntaxKind.GreaterThanToken, "<="],
  [ts.SyntaxKind.LessThanEqualsToken, ">"],
  [ts.SyntaxKind.AmpersandAmpersandToken, "||"],
  [ts.SyntaxKind.BarBarToken, "&&"],
]);

export interface Mutant {
  /** Where the flipped operator starts in the source. */
  offset: number;
  /** 1-based line of the flipped operator. */
  line: number;
  /** The whole source with that one operator flipped. */
  text: string;
}

/**
 * Returns one mutant for each comparison or boolean operator in `source`, in
 * source order. A `!` is flipped by removing it. Only the operator's text
 * changes, as in a hand edit, so flipping `&&` or `||` can also change how the
 * surrounding expression groups.
 *
 * @param fileName - Its extension selects the TS or TSX parser.
 */
export function findMutants(fileName: string, source: string): Mutant[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest);
  const mutants: Mutant[] = [];
  const add = (start: number, end: number, replacement: string) =>
    mutants.push({
      offset: start,
      line: file.getLineAndCharacterOfPosition(start).line + 1,
      text: source.slice(0, start) + replacement + source.slice(end),
    });
  const visit = (node: ts.Node) => {
    if (ts.isBinaryExpression(node)) {
      const swap = SWAPS.get(node.operatorToken.kind);
      if (swap)
        add(node.operatorToken.getStart(file), node.operatorToken.end, swap);
    } else if (
      ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.ExclamationToken
    ) {
      const start = node.getStart(file);
      add(start, start + 1, "");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  // The tree is walked outside in, so `a < b && c` yields `&&` before `<`.
  return mutants.sort((a, b) => a.offset - b.offset);
}

/** A problem that stops the run before any condition is checked (exit 2). */
class CannotCheckError extends Error {}

// The latest test run, so that a signal can stop it.
let testProcess: ReturnType<typeof Bun.spawn> | undefined;

async function runTest(testPath: string, output: "inherit" | "ignore") {
  const { argv, env } = testRun([testPath], process.env);
  testProcess = Bun.spawn(argv, { env, stdout: output, stderr: output });
  return testProcess.exited;
}

/** Returns the mutants that the test still passes against. */
async function findSurvivors(
  sourcePath: string,
  mutants: Mutant[],
  testPath: string,
): Promise<Mutant[]> {
  const original = readFileSync(sourcePath);
  const restore = () => writeFileSync(sourcePath, original);
  const stop = (signal: "SIGINT" | "SIGTERM" | "SIGHUP") => {
    testProcess?.kill();
    restore();
    process.exit(128 + constants.signals[signal]);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, stop);
  try {
    const survivors: Mutant[] = [];
    for (const mutant of mutants) {
      writeFileSync(sourcePath, mutant.text);
      if ((await runTest(testPath, "ignore")) === 0) survivors.push(mutant);
    }
    return survivors;
  } finally {
    restore();
    for (const signal of signals) process.off(signal, stop);
  }
}

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args]);
  if (result.exitCode !== 0)
    throw new CannotCheckError(
      `git ${args[0]}: ${result.stderr.toString().trim()}`,
    );
  return result.stdout.toString();
}

/** Line numbers added or changed in each file, read from `git diff -U0`. */
function changedLines(diff: string): Map<string, Set<number>> {
  const files = new Map<string, Set<number>>();
  let lines = new Set<number>();
  for (const row of diff.split("\n")) {
    const path = row.match(/^\+\+\+ b\/([^\t]+)/)?.[1];
    const hunk = row.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
    if (path) {
      lines = new Set();
      files.set(path, lines);
    } else if (hunk) {
      const start = Number(hunk[1]);
      const count = Number(hunk[2] ?? 1);
      for (let line = start; line < start + count; line++) lines.add(line);
    }
  }
  return files;
}

/** The table that `--table` prints, or `undefined` when it would have no rows. */
function conditionTable(): string | undefined {
  const diff = git(
    "diff",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "origin/main...HEAD",
  );
  const rows: string[] = [];
  for (const [path, changed] of changedLines(diff)) {
    if (!/\.tsx?$/.test(path) || /\.test\.tsx?$/.test(path)) continue;
    const source = git("show", `HEAD:${path}`);
    const conditions = new Set(
      findMutants(path, source)
        .map(({ line }) => line)
        .filter((line) => changed.has(line)),
    );
    const text = source.split("\n");
    for (const line of conditions) {
      const code = text[line - 1]?.trim().replaceAll("|", "\\|");
      rows.push(`| \`${path}:${line}\` \`\` ${code} \`\` |  |`);
    }
  }
  if (rows.length === 0) return undefined;
  return [
    "| 조건 | 이 조건을 뒤집으면 빨개지는 시험(파일:줄) |",
    "| --- | --- |",
    ...rows,
  ].join("\n");
}

function parseCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    options: {
      test: { type: "string", multiple: true },
      table: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (values.table) {
    if (values.test || positionals.length) throw new CannotCheckError(USAGE);
    return "table";
  }
  const [testFile, ...otherTests] = values.test ?? [];
  const [target, ...otherTargets] = positionals;
  const match = target?.match(/^(.+):([1-9]\d*)$/);
  if (!testFile || !match || otherTests.length || otherTargets.length)
    throw new CannotCheckError(USAGE);
  return {
    testPath: resolve(testFile),
    sourcePath: resolve(match[1] as string),
    line: Number(match[2]),
  };
}

// A directory or a partial name would make `bun test` run more than one file.
function assertFile(path: string) {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile())
    throw new CannotCheckError(`not a file: ${path}`);
}

async function run(args: string[]): Promise<number> {
  const command = parseCommand(args);
  if (command === "table") {
    console.log(conditionTable() ?? "no changed condition lines");
    return 0;
  }
  const { testPath, sourcePath, line } = command;
  assertFile(testPath);
  assertFile(sourcePath);
  const source = readFileSync(sourcePath, "utf8");
  const mutants = findMutants(sourcePath, source).filter(
    (mutant) => mutant.line === line,
  );
  const name = relative(process.cwd(), sourcePath);
  if (mutants.length === 0)
    throw new CannotCheckError(
      `${name}:${line} has no comparison or boolean operator to flip`,
    );
  // A test that fails on its own would seem to catch every mutant.
  if ((await runTest(testPath, "inherit")) !== 0)
    throw new CannotCheckError(
      "the test fails before any change. Fix it first.",
    );

  const survivors = await findSurvivors(sourcePath, mutants, testPath);
  console.log(
    `${survivors.length} of ${mutants.length} mutants survived on ${name}:${line}`,
  );
  const lineOf = (text: string) => text.split("\n")[line - 1]?.trim();
  for (const { text } of survivors)
    console.log(`${name}:${line}  ${lineOf(source)} → ${lineOf(text)}`);
  return survivors.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exit(await run(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
}
