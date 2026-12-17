import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assign,
  readJobs,
  treeReaders,
} from "../.github/scripts/integration-jobs.ts";
import {
  changedList,
  countFailures,
  failedFiles,
  jobRuns,
  newList,
  type Observation,
  pickedFiles,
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
      "apps/control-host/src/api/conversation-runtime.test.ts",
      "apps/control-host/src/api/master-key-loader.test.ts",
      "apps/control-host/src/api/openapi-schema-binding.test.ts",
      "apps/worker/src/conversation/wording.test.ts",
      "packages/client/src/boundary.test.ts",
      "packages/core/src/boundary.test.ts",
      "packages/core/src/schemas/schemas.test.ts",
      "packages/platform/src/catalog/small-call.test.ts",
      "packages/platform/src/checkpoints/hold-release-paths.test.ts",
      "packages/react/src/boundary.test.ts",
      "packages/ui/src/package.test.ts",
      "tests/ci-images.test.ts",
      "tests/e2e/real-model.test.ts",
      "tests/e2e/shared-network.test.ts",
      "tests/images.test.ts",
      "tests/local-sh.test.ts",
      "tests/seat-load.test.ts",
      "tests/shell-early-close.test.ts",
      "tests/stack-cleanup.test.ts",
      "tests/supply-chain.test.ts",
    ]);
  });

  test("changedList hands newList the declared tree readers: a change to scripts/test-ops.sh runs the shell reader that reaches no shell file", () => {
    // #3364's miss: shell-early-close lists every *.sh with git ls-files.
    const reader = "tests/shell-early-close.test.ts";
    expect(
      changedList({
        cwd: repo,
        declaration,
        domains: new Map([
          ["worker", ["tests/integration-jobs.test.ts", reader]],
        ]),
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

describe("selectByReach", () => {
  const domains = new Map([
    ["db", ["packages/db/a.test.ts", "packages/db/b.test.ts"]],
    ["surface", ["apps/web/c.test.ts"]],
    ["worker", ["tests/w.test.ts"]],
    ["policy", ["tests/policy.test.ts"]],
  ]);
  const reaches: Record<string, string[]> = {
    "packages/db/a.test.ts": ["packages/db/x.ts"],
    "apps/web/c.test.ts": ["apps/web/y.ts"],
  };
  const select = (changed: string[], treeReaders: string[] = []) => {
    const list = newList({
      domains,
      changed,
      exists: () => true,
      reachOf: (file) => reaches[file] ?? [],
      preload: [],
      treeReaders,
      declaration,
    });
    return {
      list,
      picked: selectByReach({ declaration, domains, list, paths: changed }),
    };
  };

  test("runs the domains that own a file of the list, in declaration order, and no other", () => {
    const { picked } = select(["apps/web/y.ts", "packages/db/x.ts"]);
    expect(picked.domains).toEqual(["db", "surface", "policy"]);
    expect(picked.reason).toBe("what the changed paths reach");
  });

  test("a domain that owns a tree reader runs for a change no file reaches", () => {
    expect(select(["packages/db/unused.ts"]).picked.domains).toEqual([
      "policy",
    ]);
    expect(
      select(["packages/db/unused.ts"], ["tests/w."]).picked.domains,
    ).toEqual(["worker", "policy"]);
  });

  test("a failure the new list keeps in a domain is never left out of the domains", () => {
    // The guard of the whole switch: whatever file the list would run, the
    // domain that owns it runs, so a file that fails there still turns the
    // job red.
    for (const changed of [
      ["packages/db/x.ts"],
      ["apps/web/y.ts"],
      ["packages/db/x.ts", "apps/web/y.ts"],
      ["tests/w.test.ts"],
      ["packages/db/unused.ts"],
    ]) {
      const { list, picked } = select(changed, ["tests/w."]);
      const owners = new Set(
        list.files
          .flatMap((file) =>
            [...domains].filter(([, files]) => files.includes(file)),
          )
          .map(([domain]) => domain),
      );
      expect(owners.size).toBeGreaterThan(0);
      expect(picked.domains.sort()).toEqual([...owners].sort());
    }
  });

  test("a root file runs every domain, and a path no file reaches the policy domain alone", () => {
    expect(select(["README.txt"]).picked.domains).toEqual([...domains.keys()]);
    expect(select(["packages/db/unused.ts"]).picked.domains).toEqual([
      "policy",
    ]);
  });

  test("an empty list keeps the declared rules' domains rather than none", () => {
    const picked = selectByReach({
      declaration,
      domains,
      list: { files: [], reason: "what the changed paths reach", deleted: [] },
      paths: ["packages/storage/src/a.ts"],
    });
    expect(picked.domains).toEqual([
      "api",
      "storage",
      "docker",
      "egress",
      "worker",
      "policy",
    ]);
    expect(picked.reason).toBe("no file in the new list: the declared rules");
  });

  test("each selected domain runs the list's files of it: every file that reaches a changed path, and a domain the list covers whole as declared", () => {
    const changed = ["packages/db/x.ts", "apps/web/y.ts"];
    const { list, picked } = select(changed, ["tests/w."]);
    const files = pickedFiles(domains, picked.domains, list);
    // b.test.ts reaches neither path; surface, worker and policy run whole.
    expect(files).toEqual({ db: ["packages/db/a.test.ts"] });
    // The guard against a missed failure: no file whose reach holds a changed
    // path is left out of what its domain runs.
    for (const [domain, owned] of domains) {
      for (const file of owned) {
        if ((reaches[file] ?? []).some((path) => changed.includes(path))) {
          expect(picked.domains).toContain(domain);
          expect(files[domain] ?? owned).toContain(file);
        }
      }
    }
    // A path that runs every domain cuts none.
    const all = select(["README.txt"]);
    expect(pickedFiles(domains, all.picked.domains, all.list)).toEqual({});
  });

  test("e2e and the guides follow the declared rules, not the list", () => {
    expect(select(["tests/architecture.test.ts"]).picked.product).toBe(false);
    expect(select(["apps/worker/src/a.ts"]).picked.product).toBe(true);
  });

  describe("of this repository's declaration", () => {
    const owned = assign(suiteFiles(repo), readJobs(declaration));
    const pick = (changed: string[]) =>
      selectByReach({
        declaration,
        domains: owned,
        list: newList({
          domains: owned,
          changed,
          exists: () => true,
          // A change no file reaches: only what runs for every change stays.
          reachOf: () => [],
          preload: [],
          treeReaders: treeReaders(declaration),
          declaration,
        }),
        paths: changed,
      }).domains;

    test("the domains that own a tree reader or the policy files run for every change", () => {
      expect(pick(["packages/db/src/no-file-reaches-this.ts"])).toEqual([
        "api",
        "surface",
        "docker",
        "worker",
        "policy",
      ]);
    });

    test("a change to scripts/test-ops.sh runs the worker domain, which owns the shell reader #3364 missed", () => {
      expect(pick(["scripts/test-ops.sh"])).toContain("worker");
      expect(owned.get("worker")).toContain("tests/shell-early-close.test.ts");
    });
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

  test("a planned file that failed to load counts as failed, and outside when the list lacks it", () => {
    const result = countFailures(
      new Set(["a.test.ts", "d.test.ts"]),
      jobRuns(
        [{ job: "db-1", files: shard }],
        [{ job: "db-1", attempt: 1, xml: LOAD_FAILURES_LEFT_OUT }],
      ),
    );
    expect(result.failed).toEqual(["a.test.ts"]);
    expect(result.unreported).toEqual(["b.test.ts", "c.test.ts"]);
    expect(result.outside).toEqual(["b.test.ts", "c.test.ts"]);
  });

  test("a planned job with no report counts every file it runs", () => {
    const result = countFailures(
      new Set(),
      jobRuns(
        [
          { job: "db-1", files: shard },
          { job: "api-1", files: ["x.test.ts", "y.test.ts"] },
        ],
        [{ job: "db-1", attempt: 1, xml: LOAD_FAILURES_LEFT_OUT }],
      ),
    );
    expect(result.unreported).toEqual([
      "b.test.ts",
      "c.test.ts",
      "x.test.ts",
      "y.test.ts",
    ]);
    expect(result.outside).toEqual([
      "a.test.ts",
      "b.test.ts",
      "c.test.ts",
      "x.test.ts",
      "y.test.ts",
    ]);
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
    expect(plan.map(({ job }) => job)).toEqual([
      "db-1",
      "db-2",
      "db-3",
      "sessions-1",
      "sessions-2",
    ]);
    for (const [domain, shard] of [
      ["db", "3"],
      ["sessions", "2"],
    ] as const) {
      const child = Bun.spawn(
        [
          "bun",
          join(repo, ".github/scripts/integration-jobs.ts"),
          "files",
          domain,
          shard,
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

  test("a domain that ran only its picked files is planned as `files --only` ran it, so the rest are not unreported", async () => {
    const jobs = readJobs(declaration);
    const owned = assign(suiteFiles(repo), jobs);
    const db = owned.get("db")!;
    const picked = { db: [db[0]!, db[5]!, db[9]!, db[20]!] };
    const plan = plannedJobs(owned, jobs, ["db", "storage"], picked);
    const dbJobs = plan.filter(({ job }) => job.startsWith("db-"));
    expect(dbJobs.flatMap(({ files }) => files).sort()).toEqual(
      [...picked.db].sort(),
    );
    expect(plan.find(({ job }) => job === "storage-1")?.files).toEqual(
      owned.get("storage"),
    );
    const dir = await mkdtemp(join(tmpdir(), "select-observe-picked-"));
    const only = join(dir, "db.json");
    await writeFile(only, JSON.stringify(picked.db));
    for (const { job, files } of dbJobs) {
      const child = Bun.spawn(
        [
          "bun",
          join(repo, ".github/scripts/integration-jobs.ts"),
          "files",
          "db",
          job.slice("db-".length),
          "--shards",
          String(dbJobs.length),
          "--only",
          only,
        ],
        { stderr: "pipe", stdout: "pipe" },
      );
      const listed = (await new Response(child.stdout).text())
        .split("\n")
        .filter(Boolean)
        .map((line) => line.replace(/^\.\//, ""));
      expect(await child.exited).toBe(0);
      expect(files).toEqual(listed);
    }
    await rm(dir, { recursive: true, force: true });
  });
});

describe("observe", () => {
  const write = async (root: string, path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };

  test("reads the reports of a run and writes the record and the summary line", async () => {
    const dbFiles =
      assign(suiteFiles(repo), readJobs(declaration)).get("db")?.length ?? 0;
    expect(dbFiles).toBeGreaterThan(3);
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
        // The last db-1 report names none of its files and db-2, db-3 sent
        // none: every db file. The `.github` path runs them all, so none
        // of them is outside.
        unreported: dbFiles,
        outside: 1,
        flaky_outside: 1,
        e2e_failed: 1,
        deleted_paths: 1,
        jobs_planned: 3,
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
      ],
      6,
      "2026-12-12",
    );
    expect(text).toContain("since 2026-12-12");
    expect(text).toContain(
      "runs with a record: 5 (3 pull requests), without: 6",
    );
    expect(text).toContain(
      "failed and not in the new rule (flakes left out): 3 in 2 runs",
    );
    expect(text).toContain(
      "of which in runs with deleted paths: 2 (1 runs); in the others: 1 (4 runs)",
    );
    // Runs 1 to 3 are records from before the count, without the field.
    expect(text).toContain(
      "runs with planned files no report named (counted as failed): 1 runs, 7 files",
    );
    expect(text).toContain("flaked and not in the new rule: 4");
    expect(text).toContain("failed in e2e: 1");
    expect(text).toContain("run 2 pr 2 01234567: b.test.ts c.test.ts");
    expect(text).not.toContain("old.ts");
  });
});
