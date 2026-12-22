import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findMutants } from "../scripts/mutate-check.ts";

const SCRIPT = join(import.meta.dir, "../scripts/mutate-check.ts");
const SOURCE = "export const isAdult = (age: number) => age >= 18;\n";
const TARGET = "sample.ts:1";
// Built from scratch so that no variable of the caller, such as GIT_DIR, can
// point git at a repository outside the temporary directory.
const ENV = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  // The tool has to blank this before it runs a test.
  QUEUE_DATABASE_URL: "set-by-the-caller",
};

const flipped = (source: string) =>
  findMutants("sample.ts", source).map(({ text }) => text);

describe("scripts/mutate-check.ts findMutants", () => {
  test("flips each comparison and boolean operator", () => {
    const pairs = [
      ["a === b;", "a !== b;"],
      ["a !== b;", "a === b;"],
      ["a == b;", "a != b;"],
      ["a != b;", "a == b;"],
      ["a < b;", "a >= b;"],
      ["a >= b;", "a < b;"],
      ["a > b;", "a <= b;"],
      ["a <= b;", "a > b;"],
      ["a && b;", "a || b;"],
      ["a || b;", "a && b;"],
      ["!a;", "a;"],
    ];
    for (const [source, mutant] of pairs) {
      expect(flipped(source as string)).toEqual([mutant as string]);
    }
  });

  test("lists several operators in source order", () => {
    expect(flipped("a < b && c;")).toEqual(["a >= b && c;", "a < b || c;"]);
  });

  test("leaves strings, comments, types and other operators alone", () => {
    const source = `const a: Array<string> = ["x === y"]; // a && b
const c = d! ?? e + f - -g;`;
    expect(flipped(source)).toEqual([]);
  });
});

describe("scripts/mutate-check.ts command", () => {
  let dir: string;
  const path = (name: string) => join(dir, name);
  const source = () => readFileSync(path("sample.ts"), "utf8");

  // Each load of the test file adds one line to `runs`.
  const writeTest = (name: string, body: string) =>
    writeFileSync(
      path(name),
      `import { expect, test } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { isAdult } from "./sample.ts";
appendFileSync("runs", "${name}\\n");
test("sample", async () => {
  ${body}
});
`,
    );
  const spawn = (...args: string[]) =>
    Bun.spawn([process.execPath, SCRIPT, ...args], {
      cwd: dir,
      env: ENV,
      stdout: "pipe",
      stderr: "pipe",
    });
  const run = async (...args: string[]) => {
    const child = spawn(...args);
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, code };
  };
  const runs = () =>
    existsSync(path("runs")) ? readFileSync(path("runs"), "utf8") : "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mutate-check-"));
    writeFileSync(path("sample.ts"), SOURCE);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("exits 0 when the test fails for every mutant", async () => {
    writeTest(
      "sample.test.ts",
      `expect(process.env.QUEUE_DATABASE_URL).toBe("");
  expect(isAdult(18)).toBe(true);`,
    );
    const result = await run("--test", "sample.test.ts", TARGET);
    expect(result.stdout).toContain("0 of 1 mutants survived");
    expect(result.code).toBe(0);
    expect(source()).toBe(SOURCE);
  });

  test("lists survivors and exits 1", async () => {
    writeFileSync(
      path("sample.ts"),
      "export const isAdult = (age: number) => age >= 18 && age < 200;\n",
    );
    const before = source();
    writeTest("sample.test.ts", "expect(isAdult(30)).toBe(true);");
    const result = await run("--test", "sample.test.ts", TARGET);
    expect(result.stdout).toContain("1 of 3 mutants survived on sample.ts:1");
    expect(result.stdout).toContain(
      "age >= 18 && age < 200; → export const isAdult = (age: number) => age >= 18 || age < 200;",
    );
    // Only the run on the unchanged source prints its output.
    expect(result.stderr.match(/Ran 1 test/g)).toHaveLength(1);
    expect(result.code).toBe(1);
    expect(source()).toBe(before);
  });

  test("runs only the given test file, once per mutant", async () => {
    writeTest("sample.test.ts", "expect(isAdult(18)).toBe(true);");
    writeTest("sample.test.tsx", "expect(isAdult(18)).toBe(true);");
    await run("--test", "sample.test.ts", TARGET);
    // The unchanged source, then the one mutant.
    expect(runs()).toBe("sample.test.ts\nsample.test.ts\n");
  });

  const ONE_TEST = ["--test", "sample.test.ts"];
  // git prints a "usage:" text of its own, so match the script's name too.
  const USAGE = "usage: bun scripts/mutate-check.ts";

  test.each([
    [[], USAGE],
    [[TARGET], USAGE],
    [ONE_TEST, USAGE],
    [[...ONE_TEST, ...ONE_TEST, TARGET], USAGE],
    [[...ONE_TEST, TARGET, TARGET], USAGE],
    [[...ONE_TEST, "sample.ts"], USAGE],
    [["--table", ...ONE_TEST], USAGE],
    [["--table", TARGET], USAGE],
    [["--test", ".", TARGET], "not a file"],
    [["--test", "missing.test.ts", TARGET], "not a file"],
    [[...ONE_TEST, "missing.ts:1"], "not a file"],
    [["--unknown", TARGET], "Unknown option"],
  ])("runs nothing and exits 2 for %j", async (args, message) => {
    writeTest("sample.test.ts", "");
    const result = await run(...args);
    expect(result.stderr).toContain(message);
    expect(result.code).toBe(2);
    expect(runs()).toBe("");
  });

  test("exits 2 when the line has nothing to flip", async () => {
    writeTest("sample.test.ts", "");
    const result = await run("--test", "sample.test.ts", "sample.ts:2");
    expect(result.stderr).toContain("no comparison or boolean operator");
    expect(result.code).toBe(2);
    expect(runs()).toBe("");
  });

  test("exits 2 when the test already fails", async () => {
    writeTest("sample.test.ts", "expect(isAdult(1)).toBe(true);");
    const result = await run("--test", "sample.test.ts", TARGET);
    expect(result.stderr).toContain("fails before any change");
    expect(result.code).toBe(2);
    expect(source()).toBe(SOURCE);
  });

  const isRunning = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };

  test.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)(
    "puts the source back and stops the test on %s",
    async (signal, code) => {
      // Waits only against the mutant, so the signal arrives while it is on disk.
      writeTest(
        "sample.test.ts",
        `if (!isAdult(18)) {
    writeFileSync("mutated", String(process.pid));
    await Bun.sleep(4000);
  }`,
      );
      const child = spawn("--test", "sample.test.ts", TARGET);
      const pid = () =>
        existsSync(path("mutated"))
          ? Number(readFileSync(path("mutated"), "utf8"))
          : 0;
      while (!pid() && child.exitCode === null) await Bun.sleep(10);
      expect(source()).not.toBe(SOURCE);
      child.kill(signal);
      expect(await child.exited).toBe(code);
      expect(source()).toBe(SOURCE);
      // Well before the 4 seconds that the test would sleep if left alone.
      for (let tries = 0; isRunning(pid()) && tries < 100; tries++)
        await Bun.sleep(10);
      expect(isRunning(pid())).toBe(false);
    },
  );

  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: dir, env: ENV });
    expect(result.exitCode).toBe(0);
  };
  const commit = (files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files))
      writeFileSync(path(name), body);
    git("add", "--all");
    git("commit", "--quiet", "--message", "change");
  };

  test("--table prints one row for each changed condition line", async () => {
    git("init", "--quiet");
    commit({ "a.ts": "if (x > 0) f();\nif (ready) f();\n" });
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    commit({
      "a.ts": "if (x > 0) f();\nif (ready) g();\nif (y === 1 || z) f();\n",
      "b c.tsx": "const c = !d;\n",
      "ü.ts": "const u = !v;\n",
      "a.test.ts": "if (x > 0) f();\n",
      "a.test.tsx": "if (x > 0) f();\n",
      "notes.md": "a && b\n",
    });
    // None of this is committed, so it must not reach the table.
    writeFileSync(
      path("a.ts"),
      "// draft\nif (x > 1) f();\nif (ready) g();\nif (y === 2) f();\n",
    );
    // Settings of a user that change what `git diff` prints.
    git("config", "diff.noprefix", "true");
    git("config", "color.diff", "always");
    git("config", "diff.external", "true");
    const result = await run("--table");
    expect(result.stdout.trimEnd().split("\n").slice(2)).toEqual([
      "| `a.ts:3` `` if (y === 1 \\|\\| z) f(); `` |  |",
      "| `b c.tsx:1` `` const c = !d; `` |  |",
      "| `ü.ts:1` `` const u = !v; `` |  |",
    ]);
    expect(result.code).toBe(0);
  });

  test("--table says when no condition line changed", async () => {
    git("init", "--quiet");
    commit({ "a.ts": "if (x > 0) f();\n" });
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const result = await run("--table");
    expect(result.stdout).toBe("no changed condition lines\n");
    expect(result.code).toBe(0);
  });

  test("--table exits 2 without origin/main", async () => {
    git("init", "--quiet");
    const result = await run("--table");
    expect(result.code).toBe(2);
  });
});
