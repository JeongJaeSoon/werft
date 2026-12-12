import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  countFailures,
  failedFiles,
  newList,
  type Observation,
  summarize,
  summaryLine,
} from "../.github/scripts/select-observe.ts";

const repo = join(import.meta.dir, "..");
const script = join(repo, ".github/scripts/select-observe.ts");
const declaration = await Bun.file(
  join(repo, ".github/integration-domains.yml"),
).text();

describe("newList", () => {
  const domains = new Map([
    ["db", ["packages/db/a.test.ts", "packages/db/b.test.ts"]],
    ["surface", ["apps/web/c.test.ts"]],
    ["worker", ["tests/w.test.ts"]],
    ["policy", ["tests/policy.test.ts"]],
  ]);
  const reaches: Record<string, string[]> = {
    "packages/db/a.test.ts": ["packages/db/a.test.ts", "packages/db/x.ts"],
    "packages/db/b.test.ts": ["packages/db/b.test.ts", "infra/stack/"],
    "apps/web/c.test.ts": ["apps/web/c.test.ts", "apps/web/y.ts"],
    "tests/w.test.ts": ["tests/w.test.ts"],
    "tests/policy.test.ts": ["tests/policy.test.ts"],
  };
  const list = (
    changed: string[],
    options: { missing?: string[]; preload?: string[] } = {},
  ) =>
    newList({
      domains,
      changed,
      exists: (path) => !(options.missing ?? []).includes(path),
      reachOf: (file) => reaches[file] ?? [],
      preload: options.preload ?? ["packages/ui/preload.ts"],
      declaration,
    });

  test("runs the files that reach a changed path, and the policy files", () => {
    expect(list(["packages/db/x.ts"])).toEqual({
      files: ["packages/db/a.test.ts", "tests/policy.test.ts"],
      reason: "what the changed paths reach",
      deleted: [],
    });
  });

  test("a directory a file reads counts for every path under it", () => {
    expect(list(["infra/stack/compose.yml"]).files).toEqual([
      "packages/db/b.test.ts",
      "tests/policy.test.ts",
    ]);
  });

  test("a changed test file runs itself", () => {
    expect(list(["tests/w.test.ts"]).files).toEqual([
      "tests/policy.test.ts",
      "tests/w.test.ts",
    ]);
  });

  test("a path no file reaches runs only the policy files", () => {
    expect(list(["packages/db/unused.ts"]).files).toEqual([
      "tests/policy.test.ts",
    ]);
  });

  test("a path that runs every domain runs every file", () => {
    const everything = [...domains.values()].flat().sort();
    for (const path of [".github/workflows/ci.yml", "bun.lock", "README.txt"]) {
      expect(list([path, "packages/db/x.ts"]).files).toEqual(everything);
    }
    expect(list(["bunfig.toml"]).reason).toBe("bunfig.toml: a root file");
  });

  test("a path the preload reaches runs every file", () => {
    const result = list(["packages/ui/preload.ts"]);
    expect(result.files).toHaveLength(5);
    expect(result.reason).toBe("a path the preload reaches");
  });

  test("a path the tree no longer has runs the domains the declared rules give it", () => {
    const result = list(["apps/web/src/gone.ts"], {
      missing: ["apps/web/src/gone.ts"],
    });
    expect(result.deleted).toEqual(["apps/web/src/gone.ts"]);
    expect(result.files).toEqual([
      "apps/web/c.test.ts",
      "tests/policy.test.ts",
      "tests/w.test.ts",
    ]);
  });

  test("a contracts path is followed by reach, not run everywhere", () => {
    expect(list(["packages/contracts/src/x.ts"]).files).toEqual([
      "tests/policy.test.ts",
    ]);
  });
});

const junit = (cases: string) =>
  `<?xml version="1.0"?><testsuites><testsuite name="bun test">${cases}</testsuite></testsuites>`;

describe("failedFiles", () => {
  test("names each file once that has a failed or errored case", () => {
    expect(
      failedFiles(
        junit(
          [
            '<testcase name="ok" classname="a" file="a.test.ts" time="0.1" />',
            '<testcase name="bad" file="b.test.ts"><failure type="AssertionError" /></testcase>',
            '<testcase name="bad too" file="b.test.ts"><failure>boom</failure></testcase>',
            '<testcase name="crash" file="c &amp; d.test.ts"><error type="Error">x</error></testcase>',
            '<testcase name="skip" file="e.test.ts"><skipped /></testcase>',
            '<testcase name="fine" file="f.test.ts"></testcase>',
          ].join(""),
        ),
      ).sort(),
    ).toEqual(["b.test.ts", "c & d.test.ts"]);
  });

  test("a report without a failure names none", () => {
    expect(
      failedFiles(junit('<testcase name="t" file="a.test.ts" />')),
    ).toEqual([]);
  });
});

describe("countFailures", () => {
  const list = new Set(["in.test.ts"]);

  test("counts a failed file the list does not hold, not one it holds", () => {
    const result = countFailures(list, [
      {
        job: "db-1",
        attempt: 1,
        failed: ["in.test.ts", "out.test.ts"],
      },
    ]);
    expect(result.failed).toEqual(["in.test.ts", "out.test.ts"]);
    expect(result.outside).toEqual(["out.test.ts"]);
    expect(result.flakyOutside).toEqual([]);
  });

  test("a file that failed and passed in a later attempt of its job is a flake, counted apart", () => {
    const result = countFailures(list, [
      { job: "db-1", attempt: 1, failed: ["flaky.test.ts", "in.test.ts"] },
      { job: "db-1", attempt: 2, failed: [] },
    ]);
    expect(result.failed).toEqual([]);
    expect(result.outside).toEqual([]);
    expect(result.flakyOutside).toEqual(["flaky.test.ts"]);
  });

  test("a file that fails again in the last attempt still counts", () => {
    const result = countFailures(list, [
      { job: "db-1", attempt: 1, failed: ["out.test.ts"] },
      { job: "db-1", attempt: 2, failed: ["out.test.ts"] },
    ]);
    expect(result.outside).toEqual(["out.test.ts"]);
    expect(result.flakyOutside).toEqual([]);
  });

  test("the last attempt of each job decides, whatever order the reports come in", () => {
    const result = countFailures(list, [
      { job: "db-1", attempt: 2, failed: [] },
      { job: "sessions-2", attempt: 1, failed: ["s.test.ts"] },
      { job: "db-1", attempt: 1, failed: ["d.test.ts"] },
    ]);
    expect(result.outside).toEqual(["s.test.ts"]);
    expect(result.flakyOutside).toEqual(["d.test.ts"]);
  });

  test("a job that ran only in the first attempt keeps its failures", () => {
    const result = countFailures(list, [
      { job: "api-1", attempt: 1, failed: ["x.test.ts"] },
      { job: "db-1", attempt: 1, failed: [] },
      { job: "db-1", attempt: 2, failed: [] },
    ]);
    expect(result.outside).toEqual(["x.test.ts"]);
  });
});

describe("observe", () => {
  const write = async (root: string, path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };

  test("reads the reports of a run and writes the record and the summary line", async () => {
    const root = await mkdtemp(join(tmpdir(), "select-observe-"));
    try {
      // A `.github` path runs every domain, so no reach is computed; the
      // second path was deleted.
      await write(
        root,
        "paths",
        ".github/scripts/select-observe.ts\0.github/scripts/gone.ts\0",
      );
      const failing = (file: string) =>
        junit(
          `<testcase name="t" file="${file}"><failure type="Error" /></testcase>`,
        );
      await write(
        root,
        "junit/junit-db-1-1/junit.xml",
        failing("tests/not-a-suite.test.ts"),
      );
      await write(root, "junit/junit-db-1-2/junit.xml", junit(""));
      await write(
        root,
        "junit/junit-sessions-2-1/junit.xml",
        failing("tests/select-observe.test.ts"),
      );
      await write(
        root,
        "junit/junit-api-1-1/junit.xml",
        failing("tests/other-gone.test.ts"),
      );
      await write(
        root,
        "e2e/e2e-record-1/junit.xml",
        failing("tests/e2e/a.e2e.ts"),
      );
      const child = Bun.spawn(
        [
          "bun",
          script,
          "observe",
          "--paths",
          join(root, "paths"),
          "--domains",
          '["db"]',
          "--junit",
          join(root, "junit"),
          "--e2e",
          join(root, "e2e"),
          "--out",
          join(root, "out.json"),
        ],
        {
          env: {
            ...process.env,
            GITHUB_RUN_ID: "77",
            GITHUB_RUN_ATTEMPT: "2",
            PR_NUMBER: "5",
            HEAD_SHA: "abc",
            GITHUB_STEP_SUMMARY: join(root, "summary.md"),
          },
          stderr: "pipe",
          stdout: "pipe",
        },
      );
      const line = (await new Response(child.stdout).text()).trim();
      expect(await child.exited).toBe(0);

      const record = JSON.parse(
        await readFile(join(root, "out.json"), "utf8"),
      ) as Observation;
      expect(record).toMatchObject({
        run_id: 77,
        attempt: 2,
        pr: 5,
        sha: "abc",
        old_domains: ["db"],
        failed: 2,
        outside: 1,
        flaky_outside: 1,
        e2e_failed: 1,
        deleted_paths: 1,
        outside_files: ["tests/other-gone.test.ts"],
        flaky_outside_files: ["tests/not-a-suite.test.ts"],
      });
      expect(record.new).toBeGreaterThan(record.old);
      expect(line).toBe(summaryLine(record));
      expect(line).toContain("deleted_paths=1");
      expect(await readFile(join(root, "summary.md"), "utf8")).toContain(line);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  test("an unreadable input is a warning, never a failure", async () => {
    const child = Bun.spawn(
      ["bun", script, "observe", "--domains", "not json", "--out", "/nope/x"],
      { stderr: "pipe", stdout: "pipe" },
    );
    const out = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(out).toContain("::warning::select-observe:");
  });
});

describe("summarize", () => {
  const run = (over: Partial<Observation>): Observation => ({
    run_id: 1,
    attempt: 1,
    pr: 1,
    sha: "0123456789abcdef",
    reason: "",
    old_domains: [],
    new: 10,
    old: 20,
    reduced: 10,
    new_only: 0,
    failed: 0,
    outside: 0,
    flaky_outside: 0,
    e2e_failed: 0,
    deleted_paths: 0,
    outside_files: [],
    flaky_outside_files: [],
    ...over,
  });

  test("adds up the runs, the latest attempt of a run alone, and splits the runs with deleted paths", () => {
    const text = summarize(
      [
        run({ run_id: 1, attempt: 1, outside: 5, outside_files: ["old.ts"] }),
        run({
          run_id: 1,
          attempt: 2,
          outside: 1,
          outside_files: ["a.test.ts"],
        }),
        run({
          run_id: 2,
          pr: 2,
          outside: 2,
          deleted_paths: 3,
          outside_files: ["b.test.ts", "c.test.ts"],
        }),
        run({ run_id: 3, pr: 2, flaky_outside: 4, e2e_failed: 1 }),
      ],
      6,
      "2026-12-12",
    );
    expect(text).toContain("since 2026-12-12");
    expect(text).toContain(
      "runs with a record: 3 (2 pull requests), without: 6",
    );
    expect(text).toContain(
      "failed and not in the new rule (flakes left out): 3 in 2 runs",
    );
    expect(text).toContain(
      "of which in runs with deleted paths: 2 (1 runs); in the others: 1 (2 runs)",
    );
    expect(text).toContain("flaked and not in the new rule: 4");
    expect(text).toContain("failed in e2e: 1");
    expect(text).toContain("run 2 pr 2 01234567: b.test.ts c.test.ts");
    expect(text).not.toContain("old.ts");
  });
});
