// The daily seed job of the property tests (property-daily.yml).
//
//   property-daily.ts files                              the property test files, one per line
//   property-daily.ts summary <seed> <bun-test-log> <outcome>   the job summary, in markdown
//
// A property test is a file that imports @werft-ai/testkit/property, the helper
// that reads PROPERTY_SEED, PROPERTY_PATH, PROPERTY_RUNS_MULTIPLIER and
// PROPERTY_TIME_LIMIT_MS. The summary is read from bun's own output: a failed
// property prints its seed, path and shrunk counterexample there, and the
// junit report keeps none of them.

import { readFileSync } from "node:fs";
import { suiteFiles } from "./test-files.ts";

const HELPER_IMPORT = 'from "@werft-ai/testkit/property"';
const COUNTEREXAMPLE_CHARS = 1500;
const ERROR_CHARS = 400;

// The characters the runner (C# char.IsWhiteSpace) skips before it reads a line
// as a command. JS trimStart differs: it skips U+FEFF and not U+0085.
const RUNNER_WHITESPACE = new Set([
  0x09,
  0x0a,
  0x0b,
  0x0c,
  0x0d,
  0x20,
  0x85,
  0xa0,
  0x1680,
  ...Array.from({ length: 11 }, (_, index) => 0x2000 + index),
  0x2028,
  0x2029,
  0x202f,
  0x205f,
  0x3000,
]);

// The summary is echoed to stdout, where a line starting with "::", after any
// whitespace or none, may be read as a workflow command. The workflow wraps
// that output in stop-commands too; this is the second layer.
export function isWorkflowCommand(line: string): boolean {
  let start = 0;
  while (start < line.length && RUNNER_WHITESPACE.has(line.charCodeAt(start))) {
    start++;
  }
  return line.startsWith("::", start);
}

export function propertyFiles(cwd: string): string[] {
  return suiteFiles(cwd).filter((path) =>
    readFileSync(`${cwd}/${path}`, "utf8").includes(HELPER_IMPORT),
  );
}

export type Failure = {
  file: string;
  /** The describe names and the test name, as bun prints them. */
  label: string;
  /** Set when fast-check printed them. */
  seed?: string;
  path?: string;
  counterexample?: string;
  /** What bun said when the failure is no property failure. */
  error?: string;
};

export type Result = {
  failures: Failure[];
  /** From bun's closing lines; undefined when bun printed none. */
  tests?: number;
  files?: number;
  seconds?: number;
};

// On GitHub Actions bun wraps each file in a log group and repeats an error as
// an annotation, and ends with the failed tests once more.
const FILE_HEADER = /^(?:::group::)?(\S+\.test\.[cm]?[jt]sx?):$/;
const RECAP = /^\d+ tests? failed:$/;
const FAILED = /^\(fail\) (.*) \[[\d.]+ms\]$/;

/** Reads the failed tests out of the output of one `bun test` run. */
export function readBunLog(log: string): Result {
  const lines = log.split("\n");
  const failures: Failure[] = [];
  let file = "";
  let block: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (RECAP.test(line)) break;
    const header = FILE_HEADER.exec(line);
    if (header) {
      file = header[1]!;
      block = [];
      continue;
    }
    if (isWorkflowCommand(line)) continue;
    const failed = FAILED.exec(line);
    if (!failed) {
      block.push(line);
      continue;
    }
    // A timeout is reported on the line after the failure; an assertion
    // before it.
    const next = lines[index + 1] ?? "";
    const text = /this test timed out/.test(next) ? next : block.join("\n");
    failures.push({ file, label: failed[1]!, ...readFailure(text) });
    block = [];
  }
  const closing =
    /Ran (\d+) tests? across (\d+) files?\. \[([\d.]+)(m?s)\]/.exec(log);
  return {
    failures,
    ...(closing
      ? {
          tests: Number(closing[1]),
          files: Number(closing[2]),
          seconds: Number(closing[3]) / (closing[4] === "ms" ? 1000 : 1),
        }
      : {}),
  };
}

function readFailure(text: string): Partial<Failure> {
  const property = /\{ seed: (-?\d+), path: "([^"]*)"/.exec(text);
  if (property) {
    const example = /Counterexample: ([\s\S]*?)\nShrunk \d+ time/.exec(text);
    return {
      seed: property[1]!,
      path: property[2]!,
      ...(example ? { counterexample: example[1]! } : {}),
    };
  }
  const error =
    /this test timed out[^\n]*/.exec(text)?.[0] ??
    /^error: .*$/m.exec(text)?.[0] ??
    "";
  return error ? { error } : {};
}

function cut(text: string, limit: number): string {
  return text.length <= limit
    ? text
    : `${text.slice(0, limit)}… (${text.length} characters)`;
}

/** A fence longer than any run of backticks inside, so the text cannot close it. */
function fenced(text: string): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((m) => m.length),
  );
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

/**
 * bun's -t takes a regular expression over the describe names and the test
 * name joined by spaces, and the shell a double-quoted string. A path replays
 * its failure at any run count; a failure with none (a timeout, say) needs the
 * run's own settings.
 */
export function replayCommand(failure: Failure, seed: string): string {
  const name = failure.label
    .replaceAll(" > ", " ")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/[\\"$`]/g, "\\$&");
  const variables =
    failure.seed === undefined
      ? [
          `PROPERTY_SEED=${seed}`,
          ...["PROPERTY_RUNS_MULTIPLIER", "PROPERTY_TIME_LIMIT_MS"].flatMap(
            (name) =>
              process.env[name] ? [`${name}=${process.env[name]}`] : [],
          ),
        ].join(" ")
      : `PROPERTY_SEED=${failure.seed} PROPERTY_PATH=${failure.path}`;
  return `${variables} bun test ${failure.file} -t "${name}"`;
}

export function summarize(
  seed: string,
  result: Result,
  outcome: string,
  expectedFiles: number,
): string {
  const out: string[] = [];
  const settings = [
    process.env.PROPERTY_RUNS_MULTIPLIER &&
      `runs x${process.env.PROPERTY_RUNS_MULTIPLIER}`,
    process.env.PROPERTY_TIME_LIMIT_MS &&
      `at most ${Number(process.env.PROPERTY_TIME_LIMIT_MS) / 1000} s per property`,
  ].filter(Boolean);
  out.push(
    `## Property tests, seed ${seed}${settings.length > 0 ? ` (${settings.join(", ")})` : ""}`,
    "",
  );
  const ran =
    result.tests === undefined
      ? "bun test printed no closing line"
      : `${result.tests} tests in ${result.files} files, ${result.seconds} s`;
  out.push(`Ran: ${ran}. Files looked for: ${expectedFiles}.`, "");
  if (result.failures.length === 0) {
    out.push(
      outcome === "success"
        ? "No failure."
        : `**The run ended \`${outcome}\` with no failed test in its output**: see the log of the step.`,
    );
  }
  for (const failure of result.failures) {
    out.push(`### ${failure.file}`, "", `**${failure.label}**`, "");
    if (failure.seed !== undefined) {
      out.push(`- seed: \`${failure.seed}\``, `- path: \`${failure.path}\``);
    } else {
      out.push(
        "- not a property failure (no seed and path printed)",
        ...(failure.error ? [`- ${cut(failure.error, ERROR_CHARS)}`] : []),
      );
    }
    if (failure.counterexample !== undefined) {
      out.push(
        "- shrunk counterexample:",
        "",
        fenced(cut(failure.counterexample, COUNTEREXAMPLE_CHARS)),
      );
    }
    out.push("", "Replay:", "", fenced(replayCommand(failure, seed)), "");
  }
  if (result.failures.length > 0) {
    out.push(
      "The fix puts each counterexample into that property's `examples`.",
    );
  }
  // The last line of defence: whatever the log held, no line of the summary
  // starts a command. Lines end at \r as well as \n, as the runner reads them.
  // The line is left out, as in the log: the replay line has what is needed.
  return out
    .join("\n")
    .split(/\r\n|\r|\n/)
    .filter((line) => !isWorkflowCommand(line))
    .join("\n");
}

function main(argv: string[]) {
  const [command, seed, logPath, outcome] = argv;
  if (command === "files") {
    const files = propertyFiles(process.cwd());
    if (files.length === 0) throw new Error("no property test file found");
    console.log(files.join("\n"));
    return;
  }
  if (command === "summary" && seed && logPath && outcome) {
    console.log(
      summarize(
        seed,
        readBunLog(readFileSync(logPath, "utf8")),
        outcome,
        propertyFiles(process.cwd()).length,
      ),
    );
    return;
  }
  console.error(
    "usage: property-daily.ts files | summary <seed> <bun-test-log> <outcome>",
  );
  process.exit(2);
}

if (import.meta.main) main(process.argv.slice(2));
