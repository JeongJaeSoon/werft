import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";
import {
  assign,
  readJobs,
  treeReaders,
} from "../.github/scripts/integration-jobs.ts";
import { ownPaths, reach } from "../.github/scripts/reach.ts";
import {
  changedList,
  countFailures,
  domainsOf,
  failedFiles,
  jobRuns,
  narrowedFiles,
  newList,
  notRunWarnings,
  type Observation,
  plannedJobs,
  reportedFiles,
  selectByReach,
  summarize,
  summaryLine,
} from "../.github/scripts/select-observe.ts";
import { suiteFiles } from "../.github/scripts/test-files.ts";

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
    options: {
      missing?: string[];
      preload?: string[];
      treeReaders?: string[];
    } = {},
  ) =>
    newList({
      domains,
      changed,
      exists: (path) => !(options.missing ?? []).includes(path),
      reachOf: (file) => reaches[file] ?? [],
      preload: options.preload ?? ["packages/ui/preload.ts"],
      treeReaders: options.treeReaders ?? [],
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

  test("a file under a tree-reader prefix runs for a path no file reaches, like the policy files", () => {
    expect(
      list(["packages/db/unused.ts"], {
        treeReaders: ["tests/w.", "apps/web/"],
      }).files,
    ).toEqual([
      "apps/web/c.test.ts",
      "tests/policy.test.ts",
      "tests/w.test.ts",
    ]);
  });

  test("every declared tree reader is a suite file that a change no file reaches still runs", () => {
    const owned = assign(suiteFiles(repo), readJobs(declaration));
    const readers = treeReaders(declaration);
    const result = newList({
      domains: owned,
      changed: ["packages/db/src/no-file-reaches-this.ts"],
      exists: () => true,
      reachOf: () => [],
      preload: [],
      treeReaders: readers,
      declaration,
    });
    const picked = result.files.filter((file) =>
      readers.some((prefix) => file.startsWith(prefix)),
    );
    // A prefix that names no file would let a renamed reader drop silently.
    for (const prefix of readers) {
      expect(picked.some((file) => file.startsWith(prefix))).toBe(true);
    }
    expect(picked).toEqual([
      "apps/control-host/src/api/github-work-assembly.test.ts",
      "apps/control-host/src/api/master-key-loader.test.ts",
      "apps/control-host/src/api/openapi-parity.test.ts",
      "apps/control-host/src/api/openapi-schema-binding.test.ts",
      "apps/control-host/src/api/redirect-hosts-wiring.test.ts",
      "apps/control-host/src/cli/database-command.test.ts",
      "apps/control-host/src/ingest/lanes.test.ts",
      "apps/control-host/src/wiring/authorization.test.ts",
      "apps/egress-proxy/src/unawaited.test.ts",
      "apps/web/src/phone-windows.test.ts",
      "apps/web/src/routes/workspace-shell-split.test.tsx",
      "apps/worker/src/conversation/wording.test.ts",
      "apps/worker/src/main.test.ts",
      "apps/worker/src/worker-log-lines.test.ts",
      "packages/adapters/chat/slack/src/slack-agent-sender.test.ts",
      "packages/adapters/chat/slack/src/slack-notice-over.test.ts",
      "packages/adapters/forge/github/src/github-writes.test.ts",
      "packages/client/src/boundary.test.ts",
      "packages/core/src/boundary.test.ts",
      "packages/core/src/schemas/schemas.test.ts",
      "packages/db/src/access-control/read-scope.test.ts",
      "packages/db/src/sessions/closed-session.test.ts",
      "packages/platform/src/catalog/small-call.test.ts",
      "packages/platform/src/checkpoints/hold-release-paths.test.ts",
      "packages/platform/src/extensions/builtin/parts/docs.test.ts",
      "packages/react/src/boundary.test.ts",
      "packages/ui/src/package.test.ts",
      "tests/agent-cleanup.test.ts",
      "tests/ci-images.test.ts",
      "tests/ci-plan.declaration.test.ts",
      "tests/ci-plan.test.ts",
      "tests/ci-static-checks.test.ts",
      "tests/docker-slot.test.ts",
      "tests/e2e/real-model.test.ts",
      "tests/e2e/shared-network.test.ts",
      "tests/eks-probe.test.ts",
      "tests/images.test.ts",
      "tests/integration-jobs.test.ts",
      "tests/kata-docker-check.test.ts",
      "tests/local-sh.test.ts",
      "tests/seat-load.test.ts",
      "tests/select-observe.test.ts",
      "tests/shell-early-close.test.ts",
      "tests/stack-cleanup.test.ts",
      "tests/supply-chain.test.ts",
      "tests/test-files.test.ts",
      "tests/unit-part.test.ts",
    ]);
  });

  test("changedList hands newList the declared tree readers: a change to scripts/test-ops.sh runs the shell reader that reaches no shell file", () => {
    // #3364's miss: shell-early-close lists every *.sh with git ls-files.
    const reader = "tests/shell-early-close.test.ts";
    expect(
      changedList({
        cwd: repo,
        declaration,
        domains: new Map([["worker", ["tests/release-auto.test.ts", reader]]]),
        changed: ["scripts/test-ops.sh"],
      }),
    ).toEqual({
      files: [reader],
      reason: "what the changed paths reach",
      deleted: [],
    });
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

// What `bun test --reporter=junit` 1.4.5 wrote for a.test.ts (a failing test),
// b.test.ts (imports a module that does not exist), c.test.ts (throws at the
// top) and d.test.ts (passes): bun counted 3 failures, the report names a and d.
const LOAD_FAILURES_LEFT_OUT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="2" assertions="1" failures="1" skipped="0" time="0.032892">
  <testsuite name="a.test.ts" file="a.test.ts" tests="1" assertions="1" failures="1" skipped="0" time="0.012023" hostname="runner">
    <testcase name="a fails" classname="" time="0.003769" file="a.test.ts" line="3" assertions="1">
      <failure type="AssertionError" message="expect(received).toBe(expected)&#10;&#10;Expected: 2&#10;Received: 1&#10;">AssertionError: expect(received).toBe(expected)&#10;&#10;Expected: 2&#10;Received: 1&#10;&#10;      at a.test.ts:4:13&#10;</failure>
    </testcase>
  </testsuite>
  <testsuite name="d.test.ts" file="d.test.ts" tests="1" assertions="0" failures="0" skipped="0" time="0.000088" hostname="runner">
    <testcase name="d passes" classname="" time="0.000006" file="d.test.ts" line="3" assertions="0" />
  </testsuite>
</testsuites>
`;

describe("unreported files", () => {
  const shard = ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"];

  test("a bun report names only the files that loaded", () => {
    expect(reportedFiles(LOAD_FAILURES_LEFT_OUT).sort()).toEqual([
      "a.test.ts",
      "d.test.ts",
    ]);
    expect(failedFiles(LOAD_FAILURES_LEFT_OUT)).toEqual(["a.test.ts"]);
  });

  test("a planned file its job's report leaves out failed to load: failed, and outside when the list lacks it", () => {
    const result = countFailures(
      new Set(["a.test.ts", "d.test.ts"]),
      jobRuns(
        [{ job: "db-1", files: shard }],
        [{ job: "db-1", attempt: 1, xml: LOAD_FAILURES_LEFT_OUT }],
      ),
    );
    expect(result.failed).toEqual(["a.test.ts", "b.test.ts", "c.test.ts"]);
    expect(result.unreported).toEqual([]);
    expect(result.outside).toEqual(["b.test.ts", "c.test.ts"]);
    expect(result.notRun).toEqual([]);
  });

  test("a planned job with no report did not run: its files count apart from the failures and from outside, and it runs again whatever the list holds", () => {
    const result = countFailures(
      // The list holds none of api-1's files: it would not have been chosen.
      new Set(["a.test.ts", "d.test.ts"]),
      jobRuns(
        [
          { job: "db-1", files: shard },
          { job: "api-1", files: ["x.test.ts", "y.test.ts"] },
        ],
        [{ job: "db-1", attempt: 1, xml: LOAD_FAILURES_LEFT_OUT }],
      ),
    );
    expect(result.unreported).toEqual(["x.test.ts", "y.test.ts"]);
    expect(result.unreportedOutside).toEqual(["x.test.ts", "y.test.ts"]);
    expect(result.failed).toEqual(["a.test.ts", "b.test.ts", "c.test.ts"]);
    expect(result.outside).toEqual(["b.test.ts", "c.test.ts"]);
    expect(result.notRun).toEqual(["api-1"]);
  });

  test("a job whose report came in a later attempt ran; one that lost it in the last did not", () => {
    const passed = `<testsuite name="x.test.ts" file="x.test.ts"><testcase name="x" file="x.test.ts" /></testsuite>`;
    const plan = [{ job: "api-1", files: ["x.test.ts"] }];
    const later = countFailures(
      new Set(),
      jobRuns(plan, [{ job: "api-1", attempt: 2, xml: passed }]),
    );
    expect(later).toMatchObject({ unreported: [], notRun: [], outside: [] });
    // The first attempt's report and no second: the last attempt decides.
    const lost = countFailures(new Set(), [
      ...jobRuns(plan, [{ job: "api-1", attempt: 1, xml: passed }]),
      { job: "api-1", attempt: 2, failed: [], unreported: ["x.test.ts"] },
    ]);
    expect(lost).toMatchObject({
      unreported: ["x.test.ts"],
      notRun: ["api-1"],
      outside: [],
      flakyOutside: [],
    });
  });

  test("a file left out of an earlier attempt and named in the last is a flake", () => {
    const passed = `<testsuite name="b.test.ts" file="b.test.ts"><testcase name="b" file="b.test.ts" /></testsuite>`;
    const result = countFailures(
      new Set(),
      jobRuns(
        [{ job: "db-1", files: ["b.test.ts"] }],
        [
          { job: "db-1", attempt: 1, xml: "<testsuites></testsuites>" },
          { job: "db-1", attempt: 2, xml: passed },
        ],
      ),
    );
    expect(result.unreported).toEqual([]);
    expect(result.outside).toEqual([]);
    expect(result.flakyOutside).toEqual(["b.test.ts"]);
  });

  test("the planned jobs run the files `integration-jobs.ts files` gives each shard", async () => {
    const jobs = readJobs(declaration);
    const plan = plannedJobs(assign(suiteFiles(repo), jobs), jobs, [
      "db",
      "sessions",
    ]);
    const planned = ["db", "sessions"].map(
      (domain) =>
        [domain, jobs.find((job) => job.domain === domain)!.shards] as const,
    );
    expect(plan.map(({ job }) => job)).toEqual(
      planned.flatMap(([domain, shards]) =>
        Array.from({ length: shards }, (_, i) => `${domain}-${i + 1}`),
      ),
    );
    for (const [domain, shard] of planned) {
      const child = Bun.spawn(
        [
          "bun",
          join(repo, ".github/scripts/integration-jobs.ts"),
          "files",
          domain,
          String(shard),
        ],
        { stderr: "pipe", stdout: "pipe" },
      );
      const listed = (await new Response(child.stdout).text())
        .split("\n")
        .filter(Boolean)
        .map((line) => line.replace(/^\.\//, ""));
      expect(await child.exited).toBe(0);
      expect(
        plan.find(({ job }) => job === `${domain}-${shard}`)?.files,
      ).toEqual(listed);
    }
  });
});

describe("notRunWarnings", () => {
  const plan = [
    { job: "db-1", files: ["a.test.ts"] },
    { job: "api-1", files: ["x.test.ts"] },
  ];

  test("no warning when every planned job sent its report", () => {
    expect(
      notRunWarnings({
        plan,
        reports: [{ job: "db-1" }, { job: "api-1" }],
        notRun: [],
        integration: "success",
      }),
    ).toEqual([]);
  });

  test("a missing report is a warning; after failed integration jobs, the jobs that did not run are to run again", () => {
    expect(
      notRunWarnings({
        plan,
        reports: [{ job: "db-1" }],
        notRun: ["api-1"],
        integration: "failure",
      }),
    ).toEqual([
      "no junit report was read for api-1: a lost upload or download, or a job that never ran",
      "the tests of api-1 did not run, which is not a pass: run those jobs again, whatever the new rule selects",
    ]);
  });

  test("after passed integration jobs, a missing report was lost on the way, not a test that did not run", () => {
    const warnings = notRunWarnings({
      plan,
      reports: [{ job: "db-1" }],
      notRun: ["api-1"],
      integration: "success",
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toBe(
      "every integration job passed, so api-1 ran all their files; the record lost their reports, and their files count as unreported",
    );
    for (const integration of ["", "failure", "cancelled", "skipped"]) {
      expect(
        notRunWarnings({
          plan,
          reports: [{ job: "db-1" }],
          notRun: ["api-1"],
          integration,
        })[1],
      ).toContain("run those jobs again");
    }
  });
});

describe("observe", () => {
  const write = async (root: string, path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };

  test("reads the reports of a run and writes the record, the summary line and the warnings", async () => {
    const jobs = readJobs(declaration);
    const plan = plannedJobs(assign(suiteFiles(repo), jobs), jobs, ["db"]);
    const [db1, ...silent] = plan.map(({ files }) => files);
    const notRun = plan.slice(1).map(({ job }) => job);
    expect(db1?.length).toBeGreaterThan(1);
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
      await write(
        root,
        "junit/junit-db-1-2/junit.xml",
        junit(
          (db1 ?? [])
            .map((file) => `<testcase name="t" file="${file}" />`)
            .join(""),
        ),
      );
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
          "--integration",
          "failure",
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
      const lines = (await new Response(child.stdout).text())
        .trim()
        .split("\n");
      expect(await child.exited).toBe(0);
      expect(lines.slice(0, -1)).toEqual([
        `::warning::select-observe: no junit report was read for ${notRun.join(", ")}: a lost upload or download, or a job that never ran`,
        `::warning::select-observe: the tests of ${notRun.join(", ")} did not run, which is not a pass: run those jobs again, whatever the new rule selects`,
      ]);
      const line = lines.at(-1) ?? "";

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
        // Every db shard but the first sent no report. The `.github` path runs every file,
        // so none of theirs is outside the list.
        unreported: silent.flat().length,
        unreported_outside: 0,
        not_run: notRun,
        outside: 1,
        flaky_outside: 1,
        e2e_failed: 1,
        deleted_paths: 1,
        jobs_planned: plan.length,
        reports_read: 4,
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
        run({ run_id: 4, pr: 3, unreported: 7 }),
        run({ run_id: 5, pr: 3, unreported: 0 }),
        // Unreported files the list lacks are not among the outside ones.
        run({ run_id: 6, pr: 4, unreported: 5, unreported_outside: 4 }),
      ],
      6,
      "2026-12-12",
    );
    expect(text).toContain("since 2026-12-12");
    expect(text).toContain(
      "runs with a record: 6 (4 pull requests), without: 6",
    );
    expect(text).toContain(
      "failed and not in the new rule (flakes left out): 3 in 2 runs",
    );
    expect(text).toContain(
      "of which in runs with deleted paths: 2 (1 runs); in the others: 1 (5 runs)",
    );
    // Runs 1 to 3 are records from before the count, without the field, and
    // run 4 from before the unreported files the list lacks were counted.
    expect(text).toContain(
      "runs with planned files no report named (not counted above): 2 runs, 12 files, of which not in the new rule: 4",
    );
    expect(text).toContain("flaked and not in the new rule: 4");
    expect(text).toContain("failed in e2e: 1");
    expect(text).toContain("run 2 pr 2 01234567: b.test.ts c.test.ts");
    expect(text).not.toContain("old.ts");
  });
});

describe("select", () => {
  const domains = new Map([
    ["db", ["packages/db/a.test.ts"]],
    ["surface", ["apps/web/c.test.ts"]],
    ["policy", ["tests/policy.test.ts"]],
  ]);
  const list = (files: string[]) => ({ files, reason: "", deleted: [] });

  test("the domains that hold a file of the list, in declaration order", () => {
    expect(
      domainsOf(
        domains,
        list(["tests/policy.test.ts", "packages/db/a.test.ts"]),
      ),
    ).toEqual(["db", "policy"]);
    expect(domainsOf(domains, list(["tests/not-owned.test.ts"]))).toEqual([]);
    expect(domainsOf(domains, list([]))).toEqual([]);
  });

  test("only a change with no product code, reaching at most half the suite, runs just the files it reaches", () => {
    const reached = {
      files: ["tests/policy.test.ts"],
      reason: "what the changed paths reach",
      deleted: [],
    };
    const chosen = (changed: string[], list = reached, every = 10) =>
      narrowedFiles(changed, list, every);
    for (const path of [
      "deploy/helm/werft/values.yaml",
      "scripts/local.sh",
      "tests/e2e/client.ts",
      "apps/docs/next.config.ts",
      "apps/web/src/a.test.tsx",
    ]) {
      expect(chosen([path])).toEqual(reached.files);
    }
    // Permissions, session isolation, secrets and what the services start
    // from: their domains run whole, whatever else the change holds.
    for (const path of [
      "packages/platform/src/authz/a.ts",
      "packages/db/src/sessions/a.ts",
      "apps/egress-proxy/src/a.ts",
      "apps/control-host/src/api/secrets/a.ts",
      "infra/compose.core.yml",
    ]) {
      expect(chosen(["scripts/local.sh", path])).toBeUndefined();
    }
    // A change that runs everything (a migration, a CI file) has another reason.
    const all = {
      ...reached,
      reason: "packages/db/migrations/1.sql: migrations",
    };
    expect(chosen(["scripts/local.sh"], all)).toBeUndefined();
    expect(chosen(["scripts/local.sh"], reached, 1)).toBeUndefined();
  });

  test("e2e and the guides follow the declared rules, which refuse an empty change", () => {
    const owned = new Map([["policy", ["tests/policy.test.ts"]]]);
    const select = (changed: string[]) =>
      selectByReach({ cwd: repo, declaration, domains: owned, changed });
    // Another suite's test file reaches neither the images nor the guides.
    expect(select(["tests/architecture.test.ts"])).toMatchObject({
      domains: ["policy"],
      product: false,
    });
    expect(select([".github/workflows/ci.yml"])).toEqual({
      domains: ["policy"],
      product: true,
      reason:
        ".github/workflows/ci.yml: CI workflows, scripts and actions (1 of 1 files)",
      files: undefined,
    });
    expect(() => select([])).toThrow("no changed paths to select by");
  });

  test("prints the plan lines ci-plan.sh reads, and fails on a list it cannot read", async () => {
    const root = await mkdtemp(join(tmpdir(), "select-observe-select-"));
    try {
      await writeFile(join(root, "paths"), ".github/workflows/ci.yml\0");
      const run = (...args: string[]) =>
        Bun.spawnSync(["bun", script, "select", ...args], {
          stderr: "pipe",
          stdout: "pipe",
        });
      const ok = run(join(root, "paths"));
      expect(ok.exitCode).toBe(0);
      const owned = assign(suiteFiles(repo), readJobs(declaration));
      expect(ok.stdout.toString()).toBe(
        `domains=${JSON.stringify([...owned.keys()])}\nproduct=true\n`,
      );
      expect(ok.stderr.toString()).toContain(
        "domains: .github/workflows/ci.yml: CI workflows, scripts and actions",
      );
      for (const bad of [[join(root, "missing")], [], ["a", "b"]]) {
        const failed = run(...bad);
        expect(failed.exitCode).not.toBe(0);
        expect(failed.stdout.toString()).toBe("");
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);
});

/**
 * The calls by which a test file lists a directory tree rather than import
 * what it reads: git ls-files, readdir with `recursive` or a walk of its own
 * (a readdir and an isDirectory test), a glob scan, and suiteFiles, which
 * lists the checkout's test files.
 */
function listsTree(text: string): string[] {
  const code = text.replace(/^\s*\/\/.*$/gm, "");
  const recursive = /\breaddir(?:Sync)?\([^)]*\brecursive\s*:\s*true/;
  return [
    /["'`]ls-files["'`]|\bgit\s+ls-files\b/.test(code) && "git ls-files",
    recursive.test(code) && "readdir recursive",
    !recursive.test(code) &&
      /\breaddir(?:Sync)?\(/.test(code) &&
      /\.isDirectory\(\)/.test(code) &&
      "readdir walk",
    /\bnew\s+(?:Bun\.)?Glob\(/.test(code) &&
      /\.scan(?:Sync)?\(/.test(code) &&
      "glob scan",
    /(?<![\w"'`])globSync\(|\bfs\.glob\(/.test(code) && "globSync",
    /\bsuiteFiles\(/.test(code) && "suiteFiles",
  ].filter((kind): kind is string => typeof kind === "string");
}

/**
 * The files that list the tree and that neither `reads_tree` names nor the
 * policy domain owns, nor `notTheCheckout` exempts.
 */
function unlistedTreeReaders(input: {
  domains: Map<string, string[]>;
  text: (file: string) => string;
  readers: string[];
  notTheCheckout: Record<string, string>;
}): string[] {
  const { domains, text, readers, notTheCheckout } = input;
  return [...domains]
    .filter(([domain]) => domain !== "policy")
    .flatMap(([, files]) => files)
    .filter((file) => listsTree(text(file)).length > 0)
    .filter((file) => !readers.some((prefix) => file.startsWith(prefix)))
    .filter((file) => !(file in notTheCheckout))
    .sort();
}

// Test files whose tree listing reads only a directory they make themselves
// (a temporary repository, workspace or home), never the checkout: a changed
// path cannot reach what they list, so `reads_tree` does not name them.
const NOT_THE_CHECKOUT: Record<string, string> = {
  "apps/worker/src/capture-submodules.test.ts":
    "git ls-tree and ls-files in the temporary repositories it captures and restores",
  "apps/worker/src/checkpoint-remote-base.test.ts":
    "git ls-files in the temporary repositories it captures and restores",
  "apps/worker/src/checkpoint-restore.test.ts":
    "git ls-files in the repositories it restores into",
  "apps/worker/src/contents-on-demand.test.ts":
    "git ls-files in the temporary workspaces it clones and restores",
  "apps/worker/src/conversation/topic-sessions.test.ts":
    "readdir of its own topic root; isDirectory is about what the code made",
  "apps/worker/src/conversation/turn-runner.integration.test.ts":
    "walks the temporary folders its engine writes under",
  "apps/worker/src/extension-bundles.test.ts":
    "lists the temporary workspace and home it installs bundles into",
  "apps/worker/src/instruction-files.test.ts":
    "git ls-files in the temporary repository it builds",
  "apps/worker/src/package-managers.test.ts":
    "readdir of its own temporary workspace and home",
  "apps/worker/src/session-checkpoints-light.test.ts":
    "readdir and git ls-files in its own temporary workspaces",
  "apps/worker/src/session-checkpoints-scenes.test.ts":
    "lists the temporary workspaces its random scenes make and restore",
  "apps/worker/src/session-checkpoints.test.ts":
    "readdir of its own temporary workspace",
  "apps/worker/src/turn-files.test.ts":
    "lists the temporary directory it lays a turn's files out in",
  "apps/worker/src/workspace-capture.test.ts":
    "git ls-files in the temporary repository it captures",
  "apps/worker/src/workspace.test.ts":
    "adds up the files of the temporary workspace it prepares",
  "packages/adapters/forge/github/src/push-secrets.test.ts":
    "names git ls-files to fail it, in the temporary repository it pushes from",
  "packages/adapters/runtimes/claude/src/engine-memory.integration.test.ts":
    "lists the transcript directory of its own temporary engine home",
  "packages/adapters/runtimes/claude/src/judged-groups.integration.test.ts":
    "names git ls-files in the shell lines it has judged, in its own temporary workspace",
  "tests/checkpoint-pins.test.ts":
    "lists the objects it wrote to its own temporary directory",
  "tests/conversation-runtime-flow.test.ts":
    "walks the temporary root its runtime writes under",
  "tests/package-routes.test.ts":
    "walks the temporary root its package managers install under",
  "tests/prepare-xfs.test.ts": "walks the temporary root it prepares",
  "tests/regen-only-check.test.ts":
    "git ls-files in the temporary repositories it commits to",
  "tests/release-pr.test.ts":
    "git ls-files in a clone of the temporary repository it releases from",
};

/**
 * What keeps NOT_THE_CHECKOUT from growing where a reviewer does not see it:
 * one object literal whose entries are each a file and a reason, read only by
 * Object.keys and by the one guard call that passes it as it is. The other
 * call, `offenders`, passes on what its tests give it for domains of their
 * own, which hold no suite file.
 */
function exemptionFaults(text: string): string[] {
  const source = ts.createSourceFile(
    "select-observe.test.ts",
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const at = (node: ts.Node) =>
    `line ${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const name = "NOT_THE_CHECKOUT";
  const declarations: ts.VariableDeclaration[] = [];
  const uses: ts.Identifier[] = [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === name)
      declarations.push(node);
    else if (
      ts.isIdentifier(node) &&
      node.text === name &&
      !ts.isVariableDeclaration(node.parent)
    )
      uses.push(node);
    else if (
      ts.isCallExpression(node) &&
      node.expression.getText() === "unlistedTreeReaders"
    )
      calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const faults: string[] = [];
  const [declaration] = declarations;
  if (declarations.length !== 1 || !declaration)
    return [`${declarations.length} declarations of ${name}`];
  const list = declaration.initializer;
  if (!list || !ts.isObjectLiteralExpression(list)) {
    faults.push(`${at(declaration)}: ${name} is not an object literal`);
  } else {
    for (const entry of list.properties) {
      if (
        !ts.isPropertyAssignment(entry) ||
        !ts.isStringLiteral(entry.name) ||
        !ts.isStringLiteralLike(entry.initializer) ||
        entry.initializer.text.trim() === ""
      )
        faults.push(`${at(entry)}: an entry is not a file with its reason`);
    }
  }
  const passed = new Set<ts.Node>();
  let guards = 0;
  let passedOn = 0;
  for (const call of calls) {
    const [input] = call.arguments;
    const given =
      input && ts.isObjectLiteralExpression(input)
        ? input.properties.find((p) => p.name?.getText() === "notTheCheckout")
        : undefined;
    if (
      !input ||
      !ts.isObjectLiteralExpression(input) ||
      input.properties.some(ts.isSpreadAssignment)
    ) {
      faults.push(`${at(call)}: its input is not an object literal of its own`);
    } else if (
      given &&
      ts.isPropertyAssignment(given) &&
      ts.isIdentifier(given.initializer) &&
      given.initializer.text === name
    ) {
      guards++;
      passed.add(given.initializer);
    } else if (given && ts.isShorthandPropertyAssignment(given)) {
      passedOn++;
    } else {
      faults.push(`${at(call)}: it is not given ${name} as it is`);
    }
  }
  if (guards !== 1 || passedOn !== 1)
    faults.push(
      `${guards} guard calls and ${passedOn} calls that pass a list on`,
    );
  for (const use of uses) {
    const keys =
      ts.isCallExpression(use.parent) &&
      use.parent.expression.getText() === "Object.keys";
    if (!keys && !passed.has(use))
      faults.push(`${at(use)}: ${name} is read other than as the guard's list`);
  }
  return faults;
}

describe("reads_tree", () => {
  const domains = new Map([
    ["worker", ["tests/lists.test.ts", "tests/imports.test.ts"]],
    ["policy", ["tests/policy.test.ts"]],
  ]);
  const listing = [
    'Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });',
    "await readdir(root, { recursive: true });",
    "for (const e of readdirSync(dir)) if (e.isDirectory()) walk(e);",
    'for (const f of new Bun.Glob("**/*.ts").scanSync(root)) read(f);',
    'globSync("**/*.ts", { cwd: root });',
    "for (const file of suiteFiles(root)) read(file);",
  ];
  const offenders = (
    body: string,
    readers: string[] = [],
    notTheCheckout: Record<string, string> = {},
  ) =>
    unlistedTreeReaders({
      domains,
      text: (file) =>
        file === "tests/imports.test.ts" ? 'import { x } from "./x";' : body,
      readers,
      notTheCheckout,
    });

  test("a test file that lists the tree, with no place in reads_tree, is named", () => {
    for (const body of listing) {
      expect(listsTree(body)).toHaveLength(1);
      expect(offenders(body)).toEqual(["tests/lists.test.ts"]);
    }
  });

  test("reads_tree, the policy domain or a listed own directory takes it; a glob match, a tool named Glob or a comment lists nothing", () => {
    for (const body of listing) {
      expect(offenders(body, ["tests/lists."])).toEqual([]);
      expect(
        offenders(body, [], { "tests/lists.test.ts": "its own directory" }),
      ).toEqual([]);
    }
    for (const body of [
      'expect(new Bun.Glob("v*").match("ui-v0.1.0")).toBe(false);',
      'tools: ["Read", "Glob", "Grep"],',
      "// lists every *.sh with git ls-files",
      "readdirSync(dir).length;",
    ]) {
      expect(listsTree(body)).toEqual([]);
    }
  });

  test("every suite file that lists the tree is in reads_tree or the policy domain, or lists only its own directory", () => {
    const owned = assign(suiteFiles(repo), readJobs(declaration));
    const text = (file: string) => readFileSync(join(repo, file), "utf8");
    expect(
      unlistedTreeReaders({
        domains: owned,
        text,
        readers: treeReaders(declaration),
        notTheCheckout: NOT_THE_CHECKOUT,
      }),
    ).toEqual([]);
    // An entry that no longer lists anything, or moved into reads_tree or
    // policy, goes: the list holds only what the rule would name.
    const policy = owned.get("policy") ?? [];
    const readers = treeReaders(declaration);
    for (const file of Object.keys(NOT_THE_CHECKOUT)) {
      expect([...owned.values()].flat()).toContain(file);
      expect(listsTree(text(file)).length).toBeGreaterThan(0);
      expect(policy).not.toContain(file);
      expect(readers.some((prefix) => file.startsWith(prefix))).toBe(false);
    }
  });

  test("an exemption is a file and its reason in the one literal list, which the guard takes as it is", () => {
    const guarded = [
      "const NOT_THE_CHECKOUT: Record<string, string> = {",
      '  "tests/a.test.ts":',
      '    "lists its own temporary directory",',
      "};",
      "const offenders = (notTheCheckout: Record<string, string>) =>",
      "  unlistedTreeReaders({ domains, text, readers: [], notTheCheckout });",
      "unlistedTreeReaders({",
      "  domains: owned,",
      "  text,",
      "  readers: treeReaders(declaration),",
      "  notTheCheckout: NOT_THE_CHECKOUT,",
      "});",
      "for (const file of Object.keys(NOT_THE_CHECKOUT)) file;",
    ].join("\n");
    expect(exemptionFaults(guarded)).toEqual([]);
    const call = "notTheCheckout: NOT_THE_CHECKOUT,";
    for (const [how, changed] of [
      // An entry with no reason, or a blank one.
      ["no reason", guarded.replace("lists its own temporary directory", "")],
      [
        "blank reason",
        guarded.replace("lists its own temporary directory", " "),
      ],
      [
        "an entry by a name it computes",
        guarded.replace('"tests/a.test.ts":', "[file]:"),
      ],
      [
        "entries spread in",
        guarded.replace(
          '  "tests/a.test.ts":',
          '  ...more,\n  "tests/a.test.ts":',
        ),
      ],
      [
        "a list read from a file",
        guarded.replace(
          /= \{[\s\S]*?\};/,
          '= JSON.parse(readFileSync("exempt.json", "utf8"));',
        ),
      ],
      // The guard handed more than the list.
      [
        "a spread at the call",
        guarded.replace(
          call,
          'notTheCheckout: { ...NOT_THE_CHECKOUT, "tests/b.test.ts": "" },',
        ),
      ],
      [
        "a computed list at the call",
        guarded.replace(
          call,
          'notTheCheckout: Object.fromEntries(files.map((f) => [f, "x"])),',
        ),
      ],
      [
        "a list read from a file at the call",
        guarded.replace(
          call,
          'notTheCheckout: JSON.parse(readFileSync("exempt.json", "utf8")),',
        ),
      ],
      ["the input spread over", guarded.replace(call, `${call}\n  ...extra,`)],
      [
        "the list grown after it is made",
        `${guarded}\nNOT_THE_CHECKOUT["tests/b.test.ts"] = "x";`,
      ],
      [
        "the list grown by Object.assign",
        `${guarded}\nObject.assign(NOT_THE_CHECKOUT, more);`,
      ],
      [
        "a second guard call",
        `${guarded}\nunlistedTreeReaders({ domains: owned, notTheCheckout: NOT_THE_CHECKOUT });`,
      ],
    ] as const) {
      expect([how, exemptionFaults(changed).length > 0]).toEqual([how, true]);
    }
    expect(exemptionFaults(readFileSync(import.meta.path, "utf8"))).toEqual([]);
  });
});

describe("paths a test file names from its own place", () => {
  const options = { rootStrings: true, precision: "file" } as const;
  const owned = assign(suiteFiles(repo), readJobs(declaration));
  /** The files changedList picks among `files` for one changed path. */
  const picks = (files: string[], path: string) => {
    expect(existsSync(join(repo, path))).toBe(true);
    return changedList({
      cwd: repo,
      declaration,
      domains: new Map([["any", files]]),
      changed: [path],
    }).files;
  };

  // #3642 B1: the test failed on this fixture with sessions not selected.
  test("a change to a fixture a test joins onto import.meta.dir selects that test's domain", () => {
    const fixture =
      "packages/db/src/sessions/__fixtures__/proc-net/fib_trie.one-network.txt";
    const reader = "packages/db/src/sessions/database-server-addresses.test.ts";
    expect(owned.get("sessions")).toContain(reader);
    expect(picks([reader], fixture)).toEqual([reader]);
    expect(
      selectByReach({
        cwd: repo,
        declaration,
        domains: owned,
        changed: [fixture],
      }).domains,
    ).toContain("sessions");
  }, 120_000);

  test("a change to a module a test names by new URL(…, import.meta.url) selects that test", () => {
    const reader = "apps/egress-proxy/src/proxy-queue.test.ts";
    expect(readFileSync(join(repo, reader), "utf8")).toContain(
      'new URL("./testing/flood-peers.ts", import.meta.url)',
    );
    expect(
      picks([reader], "apps/egress-proxy/src/testing/flood-peers.ts"),
    ).toEqual([reader]);
  });

  // The paths both name through import.meta.dir, one by one.
  test.each([
    ["tests/checkpoint-pins.test.ts", "scripts/lib/checkpoint-pins-cli.ts"],
    ["tests/checkpoint-pins.test.ts", "scripts/verify-restore.sh"],
    [
      "tests/checkpoint-pins.test.ts",
      "apps/control-host/src/api/catalog-config.ts",
    ],
    ["tests/prepare-xfs.test.ts", "scripts/prepare-xfs.sh"],
    ["tests/prepare-xfs.test.ts", "tests/fixtures/prepare-xfs-bin/mount"],
  ])("%s runs for a change to %s", (reader, path) => {
    expect(picks([reader], path)).toEqual([reader]);
  });

  /**
   * The repository paths a test's text names by a literal joined onto its
   * own place, read without ownPaths: join or resolve onto import.meta.dir,
   * `${import.meta.dir}/…`, import.meta.dir + "…" and new URL("./…",
   * import.meta.url). A path that names no file reads the directory above.
   */
  function literalOwnPaths(file: string, text: string): string[] {
    const here = dirname(file);
    const pieces = [
      ...Array.from(
        text.matchAll(
          /\b(?:join|resolve)\(\s*import\.meta\.dir(?:name)?\s*,\s*((?:(["'`])[^"'`$]*\2\s*,\s*)*(["'`])[^"'`$]*\3)/g,
        ),
        ([, args = ""]) =>
          Array.from(args.matchAll(/["'`]([^"'`]*)["'`]/g), ([, p = ""]) => p),
      ),
      ...Array.from(
        text.matchAll(/`\$\{import\.meta\.dir(?:name)?\}([^`$?#]*)/g),
        ([, p = ""]) => [p],
      ),
      ...Array.from(
        text.matchAll(/import\.meta\.dir(?:name)?\s*\+\s*["']([^"'?#]*)/g),
        ([, p = ""]) => [p],
      ),
      ...Array.from(
        text.matchAll(
          /new URL\(\s*["'`](\.{1,2}\/[^"'`$?#]*)[^"'`]*["'`]\s*,\s*import\.meta\.url\s*\)/g,
        ),
        ([, p = ""]) => [p],
      ),
    ];
    return pieces.flatMap((parts) => {
      let path = normalize(join(here, ...parts)).replace(/\/$/, "");
      while (path !== "." && !existsSync(join(repo, path)))
        path = dirname(path);
      const own = path === here || here.startsWith(`${path}/`);
      return path === "." || path.startsWith("..") || own ? [] : [path];
    });
  }

  test("every path a suite test file names from its own place reaches the test, or the test runs for every change", () => {
    const always = new Set([
      ...(owned.get("policy") ?? []),
      ...[...owned.values()]
        .flat()
        .filter((file) =>
          treeReaders(declaration).some((prefix) => file.startsWith(prefix)),
        ),
    ]);
    const missed: string[] = [];
    let named = 0;
    for (const file of [...owned.values()].flat()) {
      const text = readFileSync(join(repo, file), "utf8");
      if (!text.includes("import.meta") || always.has(file)) continue;
      // A piece no literal gives: reach cannot follow it.
      for (const use of ownPaths(file, text).computed)
        missed.push(`${file}:${use}: built from pieces; put it in reads_tree`);
      const reached = reach([file], options);
      for (const path of literalOwnPaths(file, text)) {
        named++;
        const covered = reached.some(
          (entry) =>
            entry === path ||
            (entry.endsWith("/") && `${path}/`.startsWith(entry)),
        );
        if (!covered) missed.push(`${file}: ${path} selects no domain`);
      }
    }
    expect(named).toBeGreaterThan(100);
    expect(missed).toEqual([]);
  }, 60_000);
});
