import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUDGET_KEYS,
  type Budgets,
  junitTimes,
  layerOf,
  overBudget,
  parseBudgets,
  reportedOver,
  summaryOf,
  threeDaysOver,
} from "../.github/scripts/ci-budget";
import { readJobs } from "../.github/scripts/integration-jobs";

const root = join(import.meta.dir, "..");
const script = join(root, ".github", "scripts", "ci-budget.ts");

const budgets: Budgets = {
  unit_file_seconds: 120,
  integration_file_seconds: 330,
  unit_part_minutes: 10,
  shard_test_minutes: 7,
  run_test_minutes: 240,
  e2e_shard_minutes: 10,
  kind_job_minutes: 20,
  pr_check_wall_minutes: 10,
};

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 22, 0, minute)).toISOString();

const junit = (total: number, files: [string, number][]) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" failures="0" time="${total}">
${files
  .map(
    ([
      file,
      time,
    ]) => `  <testsuite name="${file}" file="${file}" tests="1" time="${time}">
    <testsuite name="a describe" file="${file}" line="3" tests="1" time="${time}">
      <testcase name="a test" classname="a describe" time="${time}" file="${file}" line="4" />
    </testsuite>
  </testsuite>`,
  )
  .join("\n")}
</testsuites>
`;

describe("the budgets file", () => {
  test("the checked-in file has every budget, each a positive number", async () => {
    const parsed = parseBudgets(
      Bun.YAML.parse(
        await readFile(join(root, ".github/ci-budgets.yml"), "utf8"),
      ),
    );
    expect(Object.keys(parsed).sort()).toEqual([...BUDGET_KEYS].sort());
  });

  test("an unknown key, a missing one or a non-positive one is refused", () => {
    expect(() => parseBudgets({ ...budgets, unit_file_secs: 3 })).toThrow(
      "unknown key unit_file_secs",
    );
    const { kind_job_minutes: _, ...missing } = budgets;
    expect(() => parseBudgets(missing)).toThrow("kind_job_minutes must be");
    expect(() => parseBudgets({ ...budgets, unit_part_minutes: 0 })).toThrow(
      "unit_part_minutes must be",
    );
    expect(() => parseBudgets({ ...budgets, unit_part_minutes: "4" })).toThrow(
      "unit_part_minutes must be",
    );
    expect(() => parseBudgets(null)).toThrow("not a mapping");
  });

  test("docs/ci/checks.md gives every budget its number", async () => {
    const docs = await readFile(join(root, "docs/ci/checks.md"), "utf8");
    const start = docs.indexOf("### 시간 예산 (`ci-budget`)");
    expect(start).toBeGreaterThan(-1);
    const section = docs.slice(start);
    for (const key of BUDGET_KEYS)
      expect(section).toContain(`\`${key}\` | ${budgets[key]} `);
  });
});

describe("layer of a test file", () => {
  test("an .integration.test file, or one that starts a store or a process, is integration", () => {
    expect(layerOf("packages/db/src/a.integration.test.ts", "")).toBe(
      "integration",
    );
    expect(
      layerOf(
        "packages/db/src/a.test.ts",
        'import { migratedPGlite } from "./pglite"',
      ),
    ).toBe("integration");
    expect(layerOf("tests/a.test.ts", "Bun.spawn(['bash'])")).toBe(
      "integration",
    );
    expect(layerOf("tests/a.test.ts", "expect(sum(1, 2)).toBe(3)")).toBe(
      "unit",
    );
  });

  test.each([
    ["process.env.QUEUE_DATABASE_URL", "integration"],
    ["process.env.STORAGE_LOCALSTACK_TEST", "integration"],
    ["process.env.DOCKER_BACKEND_TEST", "integration"],
    ['import { pg } from "../packages/testkit/src/postgres"', "integration"],
    ['import { LocalStack } from "./localstack"', "integration"],
    ["new PGlite()", "integration"],
    // Split so tests/fake-servers-ratchet.test.ts does not read this
    // fixture as a server the file starts.
    [["Bun.serve", "({ fetch })"].join(""), "integration"],
    ['import { spawn } from "node:child_process"', "integration"],
    ["Bun.serveStatic", "unit"],
    ["const postgres = 1", "unit"],
  ] as const)("a file whose text has %s is %s", (text, layer) => {
    expect(layerOf("tests/a.test.ts", text)).toBe(layer);
  });
});

describe("junit times", () => {
  test("the report's total and each file's own suite, not its describes", () => {
    const times = junitTimes(
      junit(80.5, [
        ["tests/a &amp; b.test.ts", 12.25],
        ["tests/c.test.ts", 0.5],
      ]),
    );
    expect(times).toEqual({
      total: 80.5,
      files: [
        { file: "tests/a & b.test.ts", seconds: 12.25 },
        { file: "tests/c.test.ts", seconds: 0.5 },
      ],
    });
  });

  test("a file name's XML escapes are read back, &amp; last", () => {
    const xml = junit(1, [
      ["tests/&lt;a&gt; &quot;b&quot; &apos;c&apos; &amp;lt;.test.ts", 1],
    ]);
    expect(junitTimes(xml).files[0]?.file).toBe(
      `tests/<a> "b" 'c' &lt;.test.ts`,
    );
  });

  test("a report without a total is refused", () => {
    expect(() => junitTimes("<testsuites></testsuites>")).toThrow(
      "no <testsuites time>",
    );
  });
});

describe("over budget", () => {
  const none = {
    files: [],
    shards: [],
    jobs: [],
    event: "push",
    runCreatedAt: at(0),
  };

  test("files by their layer, and a shard's tests, past their budgets", () => {
    const over = overBudget({
      ...none,
      budgets,
      files: [
        { file: "u.test.ts", seconds: 120.5, layer: "unit" },
        { file: "u2.test.ts", seconds: 120, layer: "unit" },
        { file: "i.test.ts", seconds: 329, layer: "integration" },
        { file: "i2.test.ts", seconds: 331, layer: "integration" },
      ],
      shards: [
        { name: "storage-1-1", seconds: 421 },
        { name: "worker-1-1", seconds: 420 },
      ],
    });
    expect(over).toEqual([
      { what: "unit file u.test.ts", took: "120.5 s", budget: "120 s" },
      { what: "integration file i2.test.ts", took: "331.0 s", budget: "330 s" },
      { what: "tests of storage-1-1", took: "7.0 min", budget: "7 min" },
    ]);
  });

  test("unit parts, e2e shards and the kind job by their own budgets; other or skipped jobs not at all", () => {
    const over = overBudget({
      ...none,
      budgets,
      jobs: [
        {
          name: "check (unit: db 1/2)",
          started_at: at(0),
          completed_at: at(11),
        },
        { name: "check (unit: web)", started_at: at(0), completed_at: at(10) },
        { name: "e2e (scenario 1/3)", started_at: at(0), completed_at: at(11) },
        { name: "k8s-smoke", started_at: at(0), completed_at: at(21) },
        { name: "k8s-smoke-levels", started_at: at(0), completed_at: at(21) },
        {
          name: "integration (db 1/4)",
          started_at: at(0),
          completed_at: at(50),
        },
        {
          name: "e2e (scenario 2/3)",
          conclusion: "skipped",
          started_at: at(0),
          completed_at: at(30),
        },
        { name: "e2e (scenario 3/3)", started_at: at(0), completed_at: null },
      ],
    });
    expect(over.map(({ what }) => what)).toEqual([
      "job check (unit: db 1/2)",
      "job e2e (scenario 1/3)",
      "job k8s-smoke",
      "job k8s-smoke-levels",
    ]);
  });

  test("a pull request's run to `check` past its budget; a push's is not held to it", () => {
    const jobs = [{ name: "check", started_at: at(10), completed_at: at(11) }];
    const pr = overBudget({ ...none, budgets, jobs, event: "pull_request" });
    expect(pr).toEqual([
      {
        what: "pull request run to `check`",
        took: "11.0 min",
        budget: "10 min",
      },
    ]);
    expect(overBudget({ ...none, budgets, jobs })).toEqual([]);
  });

  test("a pull request run whose `check` has not finished is not held to the wall budget", () => {
    const jobs = [{ name: "check", started_at: at(10), completed_at: null }];
    expect(
      overBudget({ ...none, budgets, jobs, event: "pull_request" }),
    ).toEqual([]);
  });

  // How 2026-12-24 to 12-27 grew: more files, dealt to more shards, no file
  // and no shard over its own budget.
  test("a run whose tests grew is over, however many shards share them", () => {
    const run = (files: number, shards: number) => {
      const seconds = 40;
      return overBudget({
        ...none,
        budgets,
        files: Array.from({ length: files }, (_, i) => ({
          file: `${i}.integration.test.ts`,
          seconds,
          layer: "integration" as const,
        })),
        shards: Array.from({ length: shards }, (_, i) => ({
          name: `db-${i + 1}-1`,
          seconds: (files * seconds) / shards / 4,
        })),
      });
    };
    const most = (budgets.run_test_minutes * 60) / 40;
    expect(run(most, 14)).toEqual([]);
    expect(run(most * 1.5, 28)).toEqual([
      {
        what: "all test files of the run",
        took: `${(budgets.run_test_minutes * 1.5).toFixed(1)} min`,
        budget: `${budgets.run_test_minutes} min`,
      },
    ]);
  });

  // Each budget at exactly its value is in budget; past it is over.
  test.each([
    ["integration file", 330],
    ["unit file", 120],
    ["shard", 7 * 60],
    ["check (unit: tests)", 10],
    ["e2e (scenario 1/3)", 10],
    ["k8s-smoke", 20],
    ["pull request wall", 10],
  ] as const)("%s: %d is in budget", (what, value) => {
    const layer: "unit" | "integration" =
      what === "unit file" ? "unit" : "integration";
    const input = (n: number) => {
      if (what === "integration file" || what === "unit file")
        return { files: [{ file: "f.test.ts", seconds: n, layer }] };
      if (what === "shard") return { shards: [{ name: "db-1-4", seconds: n }] };
      if (what === "pull request wall")
        return {
          event: "pull_request",
          jobs: [{ name: "check", started_at: at(0), completed_at: at(n) }],
        };
      return { jobs: [{ name: what, started_at: at(0), completed_at: at(n) }] };
    };
    const step = what.endsWith("file") || what === "shard" ? 0.1 : 1;
    expect(overBudget({ ...none, budgets, ...input(value) })).toEqual([]);
    expect(
      overBudget({ ...none, budgets, ...input(value + step) }),
    ).toHaveLength(1);
  });
});

test("the summary is a table of what is over, or says nothing is", () => {
  expect(summaryOf([])).toContain("Nothing over budget");
  expect(
    summaryOf([{ what: "job k8s-smoke", took: "26.0 min", budget: "25 min" }]),
  ).toContain("| job k8s-smoke | 26.0 min | 25 min |");
});

describe("three days running", () => {
  test("only today and both days before over budget", () => {
    expect(threeDaysOver([1, 2, 3])).toBe(true);
    expect(threeDaysOver([1, 0, 3])).toBe(false);
    expect(threeDaysOver([1, undefined, 3])).toBe(false);
    expect(threeDaysOver([0, 2, 3])).toBe(false);
    expect(threeDaysOver([1, 2])).toBe(false);
  });

  test("a run's count is read from its `Over budget <n>` step", () => {
    expect(
      reportedOver([
        { steps: [{ name: "Set up job" }] },
        {
          steps: [{ name: "Run actions/checkout" }, { name: "Over budget 4" }],
        },
      ]),
    ).toBe(4);
    expect(
      reportedOver([{ steps: [{ name: "Over budget " }] }, {}]),
    ).toBeUndefined();
  });
});

describe("the command", () => {
  async function inTemp<T>(body: (directory: string) => Promise<T>) {
    const directory = await mkdtemp(join(tmpdir(), "ci-budget-"));
    try {
      return await body(directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  test("check warns per item over, writes the summary and over=", () =>
    inTemp(async (directory) => {
      await mkdir(join(directory, "junit", "junit-storage-1-1"), {
        recursive: true,
      });
      await writeFile(
        join(directory, "junit", "junit-storage-1-1", "junit.xml"),
        junit(560, [
          ["tests/not-in-the-tree.integration.test.ts", 340],
          ["tests/also-not.test.ts", 121],
        ]),
      );
      await writeFile(
        join(directory, "jobs.json"),
        JSON.stringify({
          jobs: [{ name: "check", started_at: at(5), completed_at: at(9) }],
        }),
      );
      await writeFile(
        join(directory, "run.json"),
        JSON.stringify({ event: "pull_request", created_at: at(0) }),
      );
      const summary = join(directory, "summary.md");
      const output = join(directory, "output");
      const run = Bun.spawnSync(
        [
          "bun",
          script,
          "check",
          "--junit",
          join(directory, "junit"),
          "--jobs",
          join(directory, "jobs.json"),
          "--run",
          join(directory, "run.json"),
        ],
        {
          env: {
            ...process.env,
            GITHUB_STEP_SUMMARY: summary,
            GITHUB_OUTPUT: output,
          },
        },
      );
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toBe(
        [
          "::warning title=ci-budget::integration file tests/not-in-the-tree.integration.test.ts took 340.0 s, over 330 s",
          "::warning title=ci-budget::unit file tests/also-not.test.ts took 121.0 s, over 120 s",
          "::warning title=ci-budget::tests of storage-1-1 took 9.3 min, over 7 min",
          "3 over budget",
          "",
        ].join("\n"),
      );
      expect(await readFile(summary, "utf8")).toContain(
        "| tests of storage-1-1 | 9.3 min | 7 min |",
      );
      // One domain is not the suite: no count for a later streak to read.
      expect(existsSync(output)).toBe(false);
    }));

  test("only a run of every domain gives the count a streak reads", () =>
    inTemp(async (directory) => {
      const domains = readJobs(
        await readFile(join(root, ".github/integration-domains.yml"), "utf8"),
      ).map(({ domain }) => domain);
      await writeFile(join(directory, "jobs.json"), '{"jobs":[]}');
      await writeFile(
        join(directory, "run.json"),
        JSON.stringify({ event: "push", created_at: at(0) }),
      );
      const counted = async (reported: string[]) => {
        const reports = await mkdtemp(join(directory, "junit-"));
        for (const domain of reported) {
          await mkdir(join(reports, `junit-${domain}-1-1`));
          await writeFile(
            join(reports, `junit-${domain}-1-1`, "junit.xml"),
            junit(600, []),
          );
        }
        const output = join(reports, "output");
        await writeFile(output, "");
        const run = Bun.spawnSync(
          [
            "bun",
            script,
            "check",
            "--junit",
            reports,
            "--jobs",
            join(directory, "jobs.json"),
            "--run",
            join(directory, "run.json"),
          ],
          {
            env: {
              ...process.env,
              GITHUB_STEP_SUMMARY: "",
              GITHUB_OUTPUT: output,
            },
          },
        );
        expect(run.exitCode).toBe(0);
        return readFile(output, "utf8");
      };
      expect(await counted(domains)).toBe(`over=${domains.length}\n`);
      expect(await counted(domains.slice(1))).toBe("");
      // A main push that reuses its pull request's results.
      expect(await counted([])).toBe("");
    }));

  test("check reads a reported file's text: a PGlite file without .integration in its name has the integration budget", () =>
    inTemp(async (directory) => {
      const file = "packages/db/src/limits/budget-month.test.ts";
      expect(await readFile(join(root, file), "utf8")).toContain("PGlite");
      await mkdir(join(directory, "junit", "junit-db-1-4"), {
        recursive: true,
      });
      await writeFile(
        join(directory, "junit", "junit-db-1-4", "junit.xml"),
        junit(200, [[file, 200]]),
      );
      await writeFile(join(directory, "jobs.json"), '{"jobs":[]}');
      await writeFile(
        join(directory, "run.json"),
        JSON.stringify({ event: "push", created_at: at(0) }),
      );
      const run = Bun.spawnSync(
        [
          "bun",
          script,
          "check",
          "--junit",
          join(directory, "junit"),
          "--jobs",
          join(directory, "jobs.json"),
          "--run",
          join(directory, "run.json"),
        ],
        {
          env: { ...process.env, GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "" },
        },
      );
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toBe("0 over budget\n");
    }));

  test("check without a junit directory still holds the jobs to their budgets", () =>
    inTemp(async (directory) => {
      await writeFile(
        join(directory, "jobs.json"),
        JSON.stringify({
          jobs: [
            { name: "k8s-smoke", started_at: at(0), completed_at: at(21) },
          ],
        }),
      );
      await writeFile(
        join(directory, "run.json"),
        JSON.stringify({ event: "push", created_at: at(0) }),
      );
      const run = Bun.spawnSync(
        [
          "bun",
          script,
          "check",
          "--junit",
          join(directory, "no-such-dir"),
          "--jobs",
          join(directory, "jobs.json"),
          "--run",
          join(directory, "run.json"),
        ],
        {
          env: { ...process.env, GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: "" },
        },
      );
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toBe(
        [
          "::warning title=ci-budget::job k8s-smoke took 21.0 min, over 20 min",
          "1 over budget",
          "",
        ].join("\n"),
      );
    }));

  const utcDay = (back: number) =>
    new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);

  /**
   * A fake gh on PATH. It lists main's push runs only for the exact query of
   * yesterday (`days[0]`) and the day before (`days[1]`), in UTC: each entry
   * is a run, newest first, and the step its budget job has. Any other run
   * query gets no runs.
   */
  async function streak(
    directory: string,
    over: string,
    days: [string[], string[]],
    env: Record<string, string> = {},
  ) {
    const log = join(directory, "calls.log");
    const count = join(directory, "list-count");
    const jobs = (step: string) =>
      JSON.stringify({
        jobs: [{ steps: [{ name: "Set up job" }, { name: step }] }],
      });
    const runsOf = (day: 0 | 1) =>
      JSON.stringify({
        workflow_runs: days[day].map((_, i) => ({ id: (day + 1) * 1000 + i })),
      });
    const jobCases = days
      .flatMap((steps, day) =>
        steps.map(
          (step, i) =>
            `  "api repos/o/r/actions/runs/${(day + 1) * 1000 + i}/jobs"*) echo '${jobs(step)}' ;;`,
        ),
      )
      .join("\n");
    const query = (back: number) =>
      `api repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&created=${utcDay(back)}&per_page=100`;
    await writeFile(
      join(directory, "gh"),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${log}"
[[ -z "\${FAIL_ON:-}" || "$*" != *"$FAIL_ON"* ]] || { echo "HTTP 502" >&2; exit 1; }
case "$*" in
  "${query(1)}") echo '${runsOf(0)}' ;;
  "${query(2)}") echo '${runsOf(1)}' ;;
  "api repos/o/r/actions/workflows/ci.yml/runs?"*) echo '{"workflow_runs":[]}' ;;
${jobCases}
  "label create"*) ;;
  "issue list"*)
    n=$(cat "${count}" 2>/dev/null || echo 0); echo $((n + 1)) >"${count}"
    if [ "$n" = 0 ]; then echo '[]'; else echo '[{"number":7,"title":"t","state":"OPEN"}]'; fi ;;
  "issue create"*) echo "https://github.com/o/r/issues/7" ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
`,
    );
    await chmod(join(directory, "gh"), 0o755);
    const run = Bun.spawnSync(["bun", script, "streak", "--over", over], {
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        GH_REPO: "o/r",
        GITHUB_REF: "refs/heads/main",
        GITHUB_RUN_ID: "99",
        GITHUB_RUN_ATTEMPT: "1",
        RUNNER_TEMP: directory,
        RUN_URL: "https://github.com/o/r/actions/runs/99",
        ...env,
      },
    });
    const calls = await readFile(log, "utf8").catch(() => "");
    return { run, calls };
  }

  test("streak opens the ci-budget issue when today and the two days before were over", () =>
    inTemp(async (directory) => {
      const { run, calls } = await streak(directory, "2", [
        ["Over budget 1"],
        ["Over budget 5"],
      ]);
      expect(run.stderr.toString()).toBe("");
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toContain("today first: 2, 1, 5");
      expect(calls).toContain("label create ci-budget --force");
      expect(calls).toContain(
        "issue create --repo o/r --label ci-budget --title CI over its time budgets three days running",
      );
      expect(
        await readFile(join(directory, "ci-budget-issue.md"), "utf8"),
      ).toContain("https://github.com/o/r/actions/runs/99");
    }));

  test("streak opens nothing when a day was in budget or did not report", () =>
    inTemp(async (directory) => {
      for (const days of [
        [["Over budget 0"], ["Over budget 2"]],
        [["Over budget 2"], ["Some other step"]],
        [["Over budget 2"], []],
      ] as [string[], string[]][]) {
        const { run, calls } = await streak(directory, "3", days);
        expect(run.exitCode).toBe(0);
        expect(calls).not.toContain("issue");
        await rm(join(directory, "calls.log"), { force: true });
      }
      // A run over nothing is told as a pass, which only closes an issue.
      const { run, calls } = await streak(directory, "0", [
        ["Over budget 2"],
        ["Over budget 2"],
      ]);
      expect(run.exitCode).toBe(0);
      expect(calls).toContain("issue list --repo o/r --label ci-budget");
      expect(calls).not.toContain("issue create");
    }));

  test("streak reads the newest run of a day that reported, past runs without a report", () =>
    inTemp(async (directory) => {
      const { run, calls } = await streak(directory, "2", [
        ["Some other step", "Over budget 3", "Over budget 0"],
        ["Over budget 1"],
      ]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toContain("today first: 2, 3, 1");
      expect(calls).toContain("issue create");
      expect(calls).not.toContain("runs/1002/jobs");
    }));

  const silent = (n: number) => Array<string>(n).fill("Some other step");

  test("streak reads at most 20 runs of a day and leaves it undecided past that", () =>
    inTemp(async (directory) => {
      const { run, calls } = await streak(directory, "2", [
        [...silent(30), "Over budget 1"],
        ["Over budget 1"],
      ]);
      expect(run.exitCode).toBe(0);
      expect(calls.match(/runs\/1\d{3}\/jobs/g)).toHaveLength(20);
      expect(run.stdout.toString()).toContain(
        `${utcDay(1)} is undecided: no report in its newest 20 runs`,
      );
      expect(run.stdout.toString()).toContain("today first: 2, no report, 1");
      expect(calls).not.toContain("issue");
    }));

  test.each([
    ["the 20th run", [...silent(19), "Over budget 1"], "2, 1, 1"],
    ["no run of 20", silent(20), "2, no report, 1"],
    ["no run of a day with none", [], "2, no report, 1"],
    ["the newest of 30", ["Over budget 1", ...silent(29)], "2, 1, 1"],
  ])(
    "streak calls no day undecided when it read them all: a report in %s",
    (_, yesterday, days) =>
      inTemp(async (directory) => {
        const { run } = await streak(directory, "2", [
          yesterday,
          ["Over budget 1"],
        ]);
        expect(run.stdout.toString()).toContain(`today first: ${days}`);
        expect(run.stdout.toString()).not.toContain("undecided");
      }),
  );

  test("streak fails without touching the issue when the API fails", () =>
    inTemp(async (directory) => {
      for (const failing of ["runs?branch", "/jobs?"]) {
        const { run, calls } = await streak(
          directory,
          "1",
          [["Over budget 1"], ["Over budget 1"]],
          { FAIL_ON: failing },
        );
        expect(run.exitCode).not.toBe(0);
        expect(calls).not.toContain("issue");
      }
    }));

  // A local clock 14 hours ahead or 12 behind gives another date than UTC
  // for part of every day; between the two, at any hour.
  test.each(["Etc/GMT-14", "Etc/GMT+12"])(
    "streak asks for main's push runs of the two UTC days before today (TZ=%s)",
    (tz) =>
      inTemp(async (directory) => {
        const { run, calls } = await streak(
          directory,
          "1",
          [["Over budget 1"], ["Over budget 1"]],
          { TZ: tz },
        );
        expect(run.exitCode).toBe(0);
        expect(run.stdout.toString()).toContain("today first: 1, 1, 1");
        expect(calls).toContain("issue create");
      }),
  );

  test("streak refuses a count that is not a whole number, and a missing repository", () =>
    inTemp(async (directory) => {
      for (const over of ["-1", "x", "1.5", ""]) {
        const run = Bun.spawnSync(["bun", script, "streak", "--over", over], {
          env: { ...process.env, GH_REPO: "o/r" },
        });
        expect({ over, exit: run.exitCode }).toEqual({ over, exit: 1 });
        expect(run.stderr.toString()).toMatch(
          over === "" ? /--over is required/ : /--over needs a count/,
        );
      }
      const { run, calls } = await streak(
        directory,
        "1",
        [["Over budget 1"], ["Over budget 1"]],
        { GH_REPO: "" },
      );
      expect(run.exitCode).toBe(1);
      expect(run.stderr.toString()).toContain("GH_REPO is required");
      expect(calls).toBe("");
    }));
});

test("the ci-budget job can fail without changing a required result", async () => {
  const workflow = Bun.YAML.parse(
    await readFile(join(root, ".github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: Record<
      string,
      { needs?: string | string[]; "continue-on-error"?: boolean }
    >;
  };
  expect(workflow.jobs["ci-budget"]?.["continue-on-error"]).toBe(true);
  const needing = Object.entries(workflow.jobs)
    .filter(([, job]) => [job.needs ?? []].flat().includes("ci-budget"))
    .map(([name]) => name);
  expect(needing).toEqual([]);
});

test("no ci-budget step can run into the job's timeout, which would cancel the run", async () => {
  const workflow = Bun.YAML.parse(
    await readFile(join(root, ".github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        "timeout-minutes": number;
        steps: {
          run?: string;
          "timeout-minutes"?: number;
          "continue-on-error"?: boolean;
        }[];
      }
    >;
  };
  const job = workflow.jobs["ci-budget"];
  const steps = job?.steps ?? [];
  const limits = steps.map((step) => step["timeout-minutes"] ?? Infinity);
  expect(limits.reduce((sum, limit) => sum + limit, 0)).toBeLessThan(
    job?.["timeout-minutes"] ?? 0,
  );
  const reads = steps.find((step) => /\bstreak\b/.test(step.run ?? ""));
  expect(reads?.["continue-on-error"]).toBe(true);
});

test("only a main push's streak step can open the ci-budget issue", async () => {
  const workflow = Bun.YAML.parse(
    await readFile(join(root, ".github/workflows/ci.yml"), "utf8"),
  ) as {
    on: Record<string, unknown>;
    jobs: Record<
      string,
      {
        permissions?: Record<string, string>;
        steps?: { if?: string; run?: string }[];
      }
    >;
  };
  const job = workflow.jobs["ci-budget"];
  expect(job?.permissions).toEqual({
    contents: "read",
    actions: "read",
    issues: "write",
  });
  const issueSteps = (job?.steps ?? []).filter((step) =>
    /\bstreak\b|upsert-ci-issue|gh issue/.test(step.run ?? ""),
  );
  expect(issueSteps.map((step) => step.if)).toEqual([
    "github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.budget.outputs.over != ''",
  ]);
  expect(Object.keys(workflow.on)).not.toContain("pull_request_target");
});
