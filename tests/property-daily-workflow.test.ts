import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWorkflowCommand } from "../.github/scripts/property-daily.ts";

const root = join(import.meta.dir, "..");
const NEXT_LINE = String.fromCharCode(0x85);
const NBSP = String.fromCharCode(0xa0);
const BOM = String.fromCharCode(0xfeff);

describe("isWorkflowCommand reads whitespace as the runner does", () => {
  test("a line after U+0085, a no-break space, a space or a tab is a command", () => {
    expect(isWorkflowCommand(`${NEXT_LINE}::add-mask::x`)).toBe(true);
    expect(isWorkflowCommand(`${NBSP}::warning::x`)).toBe(true);
    expect(isWorkflowCommand(` \t ::error::x`)).toBe(true);
    expect(isWorkflowCommand("::stop-commands::x")).toBe(true);
  });

  test("text before the colons, or a byte order mark, is not", () => {
    expect(isWorkflowCommand("a ::warning::x")).toBe(false);
    expect(isWorkflowCommand(`${BOM}::warning::x`)).toBe(false);
    expect(isWorkflowCommand("##[warning]x")).toBe(false);
  });
});

// What the two steps print is the point, so the steps run as GitHub runs them:
// bash -e -o pipefail, with a fake bun that prints the lines under test.
const HOSTILE = [
  `${NEXT_LINE}::add-mask::before`,
  `${NBSP}::warning::nbsp`,
  "text ##[warning]in the middle",
  "error: boom",
  "::error::diff line at the start",
  "  ::warning::context line",
  "::stop-commands::guessed",
  "::add-mask::last",
];

function stepRun(name: string): string {
  const workflow = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows/property-daily.yml"), "utf8"),
  ) as { jobs: { property: { steps: { name?: string; run?: string }[] } } };
  const step = workflow.jobs.property.steps.find((s) => s.name === name);
  if (!step?.run) throw new Error(`no step named ${name}`);
  return step.run;
}

function runStep(name: string, bunExit: number) {
  const dir = mkdtempSync(join(tmpdir(), "property-daily-"));
  writeFileSync(join(dir, "hostile.txt"), HOSTILE.join("\n") + "\n");
  writeFileSync(
    join(dir, "bun"),
    [
      "#!/bin/bash",
      'if [ "$2" = files ]; then echo a.test.ts; exit 0; fi',
      `cat "${dir}/hostile.txt"`,
      `exit ${bunExit}`,
    ].join("\n"),
  );
  chmodSync(join(dir, "bun"), 0o755);
  // macOS ships bash 3.2, which has no mapfile; the runner's bash has.
  const prelude =
    'type mapfile >/dev/null 2>&1 || mapfile() { files=(); while IFS= read -r l; do files+=("$l"); done; }\n';
  const result = Bun.spawnSync(
    ["bash", "-e", "-o", "pipefail", "-c", prelude + stepRun(name)],
    {
      cwd: root,
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: join(dir, "output"),
        GITHUB_STEP_SUMMARY: join(dir, "summary"),
        SEED_INPUT: "7",
        SEED: "7",
        OUTCOME: "failure",
      },
    },
  );
  return {
    exitCode: result.exitCode,
    lines: result.stdout.toString().split("\n"),
    summary: existsSync(join(dir, "summary"))
      ? readFileSync(join(dir, "summary"), "utf8").split("\n")
      : [],
  };
}

function expectWrapped(lines: string[]) {
  const stops = lines.flatMap((line, index) =>
    /^::stop-commands::[0-9a-f]{32}$/.test(line) ? [index] : [],
  );
  expect(stops).toHaveLength(1);
  const token = lines[stops[0]!]!.slice("::stop-commands::".length);
  const resumes = lines.flatMap((line, index) =>
    line === `::${token}::` ? [index] : [],
  );
  expect(resumes).toHaveLength(1);
  const [stop, resume] = [stops[0]!, resumes[0]!];
  expect(stop).toBeLessThan(resume);
  for (const hostile of HOSTILE.filter((line) => line !== HOSTILE[6])) {
    const at = lines.indexOf(hostile);
    expect(at).toBeGreaterThan(stop);
    expect(at).toBeLessThan(resume);
  }
  // Nothing after the closing line, and no command line before the opening.
  expect(lines.slice(resume + 1).filter((line) => line !== "")).toEqual([]);
  expect(lines.slice(0, stop).filter(isWorkflowCommand)).toEqual([]);
  return token;
}

describe("the property-daily steps wrap bun's output in stop-commands", () => {
  test("Run every property test: hostile bun output sits between the opening and closing line", () => {
    const run = runStep("Run every property test", 0);
    expect(run.exitCode).toBe(0);
    expectWrapped(run.lines);
  });

  test("Run every property test: a red bun test still prints the closing line and fails the step", () => {
    const run = runStep("Run every property test", 3);
    expect(run.exitCode).not.toBe(0);
    expectWrapped(run.lines);
  });

  test("Job summary: hostile summary lines sit between the opening and closing line, and not in the summary file", () => {
    const run = runStep("Job summary", 0);
    expect(run.exitCode).toBe(0);
    expectWrapped(run.lines);
    expect(
      run.summary.some((line) => /^::stop-commands::[0-9a-f]{32}$/.test(line)),
    ).toBe(false);
    expect(run.summary).toContain("error: boom");
  });

  test("the token is new every run", () => {
    const first = expectWrapped(runStep("Run every property test", 0).lines);
    const second = expectWrapped(runStep("Run every property test", 0).lines);
    expect(first).not.toBe(second);
  });
});
