import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover } from "../.github/scripts/test-files.ts";
import {
  DOCS_PARTS,
  docsFiles,
  docsPart,
  matrix,
  PARTS,
  partOf,
  pick,
  reachedParts,
  withoutSurface,
} from "../.github/scripts/unit-part.ts";

const repo = join(import.meta.dir, "..");
const script = join(repo, ".github", "scripts", "unit-part.ts");

async function part(args: string[]) {
  const process = Bun.spawn(["bun", script, ...args], {
    stderr: "pipe",
    stdout: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  return { exitCode, lines: stdout.split("\n").filter(Boolean), stderr };
}

describe("unit-part.ts", () => {
  test("separates database fixtures from the other packages, worker/web and the rest", () => {
    expect(partOf("packages/db/src/queries.test.ts")).toBe("packages-db");
    for (const dir of ["sessions", "conversations", "scheduler"]) {
      expect(partOf(`packages/db/src/${dir}/a.test.ts`)).toBe(
        "packages-db-sessions",
      );
    }
    expect(partOf("packages/db/src/sessions-extra/a.test.ts")).toBe(
      "packages-db",
    );
    expect(partOf("packages/db/scripts/sessions/a.test.ts")).toBe(
      "packages-db",
    );
    expect(partOf("packages/storage/src/git-runner.test.ts")).toBe("packages");
    expect(partOf("packages/db-extra/a.test.ts")).toBe("packages");
    expect(partOf("apps/worker/src/worker-host.test.ts")).toBe("worker-web");
    expect(partOf("apps/web/src/routes/agents.test.tsx")).toBe("worker-web");
    expect(partOf("apps/workers/a.test.ts")).toBe("rest");
    expect(partOf("apps/control-host/src/api/auth.test.ts")).toBe(
      "control-api",
    );
    expect(partOf("apps/control-host/src/apix/a.test.ts")).toBe("rest");
    expect(partOf("apps/egress-proxy/src/credential.test.ts")).toBe("rest");
    expect(partOf("tests/architecture.test.ts")).toBe("tests");
    expect(partOf("tests/dev/hot-restart.test.ts")).toBe("tests");
    for (const slow of [
      "tests/module-load.slice-1.test.ts",
      "tests/ci-plan.test.ts",
      "tests/test-ops.test.ts",
    ]) {
      expect(partOf(slow)).toBe("tests-slow");
    }
    expect(partOf("tests/dev/ci-plan.test.ts")).toBe("tests");
    expect(partOf("tests/module-loader.test.ts")).toBe("tests");
    expect(partOf("scripts/agent-sdk-compat/a.test.ts")).toBe("rest");
    expect(partOf("xapps-e2e/a.test.ts")).toBe("rest");
    expect(partOf("xtests/a.test.ts")).toBe("rest");
    expect(partOf("apps/control-host/packages/x.test.ts")).toBe("rest");
  });

  test("refuses an empty part, which bun test would read as the whole suite", () => {
    expect(() => pick(["apps/a.test.ts"], "packages")).toThrow(
      "unit part packages has no files",
    );
  });

  test("the parts of this repo cover its suite exactly once", async () => {
    const outcomes = await Promise.all(PARTS.map((name) => part([name])));
    const all = outcomes.flatMap((outcome) => outcome.lines);
    const suite = discover(repo, ["tests", "packages", "apps", "examples"]).map(
      (path) => `./${path}`,
    );

    for (const outcome of outcomes) expect(outcome.exitCode).toBe(0);
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(suite);
    expect(outcomes[PARTS.indexOf("tests")]?.lines).toContain(
      "./tests/unit-part.test.ts",
    );
  });

  test("the CI matrix comes from the same file selection as each shard", async () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(workflow.jobs["check-part"].strategy.matrix.include).toBe(
      `\${{ fromJSON(needs.changes.outputs.unit_parts) }}`,
    );
    const outcome = await part(["matrix"]);
    expect(outcome.exitCode).toBe(0);
    expect(JSON.parse(outcome.lines.join(""))).toEqual(
      matrix(discover(repo, ["tests", "packages", "apps", "examples"])),
    );
  });

  test("the workflow plans all manual shards and only complementary web shards", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8"),
    );
    const command = workflow.jobs.changes.steps.find(
      (step: { id?: string }) => step.id === "units",
    ).run;
    const dir = mkdtempSync(join(tmpdir(), "unit-matrix-"));
    try {
      for (const only of ["all", "check"]) {
        const output = join(dir, only);
        const result = Bun.spawnSync(["bash", "-e", "-c", command], {
          cwd: repo,
          env: {
            ...Bun.env,
            ONLY: only,
            EVENT_NAME: "pull_request",
            DOMAINS: '["surface"]',
            // No changed-path list here, so every complement part runs.
            RUNNER_TEMP: dir,
            GITHUB_OUTPUT: output,
          },
        });
        expect(result.exitCode).toBe(0);
        const planned = JSON.parse(
          readFileSync(output, "utf8").trim().slice("matrix=".length),
        ) as { unit: string }[];
        expect(planned.map((entry) => entry.unit)).toEqual(
          only === "check"
            ? [...PARTS]
            : matrix(
                withoutSurface(
                  discover(repo, ["tests", "packages", "apps", "examples"]),
                  readFileSync(
                    join(repo, ".github/integration-domains.yml"),
                    "utf8",
                  ),
                ),
              ).map((entry) => entry.unit),
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("web shards and surface cover the entire suite exactly once", async () => {
    const { assign, readJobs } = await import(
      "../.github/scripts/integration-jobs.ts"
    );
    const workflow = readFileSync(
      join(repo, ".github/integration-domains.yml"),
      "utf8",
    );
    const files = discover(repo, ["tests", "packages", "apps", "examples"]);
    const surface = assign(files, readJobs(workflow)).get("surface");
    if (!surface) throw new Error("surface domain is required");
    const plan = await part(["matrix", "--exclude-surface"]);
    expect(plan.exitCode).toBe(0);
    const entries = JSON.parse(plan.lines.join("")) as { unit: string }[];
    expect(entries.map((entry) => entry.unit)).not.toContain("control-slack");
    const outcomes = await Promise.all(
      entries.map((entry) => part([entry.unit, "--exclude-surface"])),
    );
    for (const outcome of outcomes) {
      expect(outcome.exitCode).toBe(0);
      expect(outcome.lines.length).toBeGreaterThan(0);
    }
    const all = [
      ...surface.map((path) => `./${path}`),
      ...outcomes.flatMap((o) => o.lines),
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(files.map((path) => `./${path}`));
    const empty = await part(["control-slack", "--exclude-surface"]);
    expect(empty.exitCode).not.toBe(0);
    expect(empty.lines).toEqual([]);
  });

  test("web exclusion rejects an incomplete integration assignment", async () => {
    const { withoutSurface } = await import("../.github/scripts/unit-part.ts");
    const workflow = readFileSync(
      join(repo, ".github/integration-domains.yml"),
      "utf8",
    );
    const files = discover(repo, ["tests", "packages", "apps", "examples"]);
    expect(() =>
      withoutSurface([...files, "unknown/new.test.ts"], workflow),
    ).toThrow("belongs to no integration job");
  });

  describe("a web-only plan runs only the parts its changed paths reach", () => {
    const declaration = readFileSync(
      join(repo, ".github/integration-domains.yml"),
      "utf8",
    );
    const suite = discover(repo, ["tests", "packages", "apps", "examples"]);
    const complement = withoutSurface(suite, declaration);
    const unitsOf = (changed: string[]) =>
      matrix(complement, reachedParts(suite, declaration, changed)).map(
        (entry) => entry.unit,
      );
    const webPath = "apps/web/src/routes/agents.tsx";

    test("web paths alone leave out the db part and keep the parts they reach", () => {
      const units = unitsOf([webPath]);
      expect(units).not.toContain("packages-db");
      expect(units).not.toContain("packages-db-sessions");
      expect(units).toEqual([
        "packages",
        "worker-web",
        "control-api",
        "tests-slow",
        "tests",
      ]);
    });

    test("a db or contracts path beside the web path keeps the db part", () => {
      for (const other of [
        "packages/db/src/queries.ts",
        "packages/contracts/src/agents.ts",
        "packages/db/migrations/0999_a.sql",
      ]) {
        expect(unitsOf([webPath, other])).toContain("packages-db");
        expect(unitsOf([webPath, other])).toContain("packages-db-sessions");
      }
    });

    test("a new web file leaves the part with the repo-reading tests in", () => {
      // turn-insert-sites.test.ts reads every file under apps/ and scripts/
      // without importing them, so no import walk can tie it to a web change.
      const reader = "tests/turn-insert-sites.test.ts";
      expect(suite).toContain(reader);
      expect(unitsOf(["apps/web/src/probe.ts"])).toContain(partOf(reader));
    });

    test("a web dependency change runs every part, like every domain", () => {
      expect(unitsOf(["apps/web/package.json"])).toEqual(
        matrix(complement).map((entry) => entry.unit),
      );
    });

    test("the matrix command reads the changed paths from a file", async () => {
      const dir = mkdtempSync(join(tmpdir(), "unit-paths-"));
      try {
        const write = (name: string, paths: string[]) => {
          const file = join(dir, name);
          writeFileSync(file, paths.map((path) => `${path}\0`).join(""));
          return file;
        };
        const unitsFrom = async (file: string) => {
          const outcome = await part([
            "matrix",
            "--exclude-surface",
            "--paths",
            file,
          ]);
          expect(outcome.exitCode).toBe(0);
          return (JSON.parse(outcome.lines.join("")) as { unit: string }[]).map(
            (entry) => entry.unit,
          );
        };
        const every = matrix(complement).map((entry) => entry.unit);
        const [web, mixed, empty, missing] = await Promise.all([
          unitsFrom(write("web", [webPath])),
          unitsFrom(write("mixed", [webPath, "packages/db/src/queries.ts"])),
          unitsFrom(write("empty", [])),
          unitsFrom(join(dir, "missing")),
        ]);
        expect(web).not.toContain("packages-db");
        expect(mixed).toEqual(every);
        // Nothing to judge by: run every part.
        expect(empty).toEqual(every);
        expect(missing).toEqual(every);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("the workflow's units step passes the plan's changed code paths", () => {
      const workflow = Bun.YAML.parse(
        readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8"),
      );
      const command = workflow.jobs.changes.steps.find(
        (step: { id?: string }) => step.id === "units",
      ).run;
      const dir = mkdtempSync(join(tmpdir(), "unit-step-"));
      try {
        let runs = 0;
        const plan = (
          changed: string[] | undefined,
          event = "pull_request",
        ) => {
          const output = join(dir, `out-${++runs}`);
          if (changed) {
            writeFileSync(
              join(dir, "ci-code-paths"),
              changed.map((path) => `${path}\0`).join(""),
            );
          } else {
            rmSync(join(dir, "ci-code-paths"), { force: true });
          }
          const result = Bun.spawnSync(["bash", "-e", "-c", command], {
            cwd: repo,
            env: {
              ...Bun.env,
              ONLY: "all",
              EVENT_NAME: event,
              DOMAINS: '["surface"]',
              RUNNER_TEMP: dir,
              GITHUB_OUTPUT: output,
            },
          });
          expect(result.exitCode).toBe(0);
          return (
            JSON.parse(
              readFileSync(output, "utf8").trim().slice("matrix=".length),
            ) as { unit: string }[]
          ).map((entry) => entry.unit);
        };
        expect(plan([webPath])).not.toContain("packages-db");
        expect(plan([webPath, "packages/db/src/queries.ts"])).toContain(
          "packages-db",
        );
        expect(plan(undefined)).toContain("packages-db");
        // A main push is planned as surface too, but runs every part.
        expect(plan([webPath], "push")).toContain("packages-db");
        expect(plan([webPath], "push")).toEqual(plan([webPath, "x"], "push"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  test("rejects anything but a part name", async () => {
    for (const args of [
      [],
      ["apps"],
      ["packages", "rest"],
      ["matrix", "--unknown"],
      ["matrix", "--exclude-surface", "extra"],
      ["matrix", "--paths", "x"],
      ["matrix", "--exclude-surface", "--paths"],
      ["packages", "--paths", "x"],
      ["docs"],
      ["docs", "0"],
      ["docs", "4"],
      ["docs", "1.5"],
      ["docs", "1", "2"],
    ]) {
      const outcome = await part(args);
      expect(outcome.exitCode).toBe(2);
      expect(outcome.stderr).toContain("usage:");
    }
  });
});

describe("docs-checks parts", () => {
  const pageTests = [
    "./apps/control-host/src/api/werft-docs.test.ts",
    "./apps/control-host/src/api/werft-test-questions.test.ts",
    "./packages/platform/src/extensions/builtin/parts/docs.test.ts",
  ];

  test("the parts cover tests/ and the docs page tests exactly once", async () => {
    const outcomes = await Promise.all(
      Array.from({ length: DOCS_PARTS }, (_, i) => part(["docs", `${i + 1}`])),
    );
    for (const outcome of outcomes) {
      expect(outcome.exitCode).toBe(0);
      expect(outcome.lines.length).toBeGreaterThan(0);
    }
    const all = outcomes.flatMap((outcome) => outcome.lines);
    expect(new Set(all).size).toBe(all.length);
    const tests = discover(repo, ["tests/"])
      .filter((path) => path.startsWith("tests/"))
      .map((path) => `./${path}`);
    expect(all.sort()).toEqual(
      [
        ...tests,
        ...pageTests,
        "./packages/db/src/migration-safety.test.ts",
      ].sort(),
    );
    expect(all).toContain("./tests/unit-part.test.ts");
  });

  test("--pages deals only the docs page tests, one to a part", async () => {
    const outcomes = await Promise.all(
      Array.from({ length: DOCS_PARTS }, (_, i) =>
        part(["docs", `${i + 1}`, "--pages"]),
      ),
    );
    for (const outcome of outcomes) {
      expect(outcome.exitCode).toBe(0);
      expect(outcome.lines.length).toBe(1);
    }
    expect(outcomes.flatMap((outcome) => outcome.lines).sort()).toEqual(
      pageTests,
    );
    expect((await part(["docs", "1", "--other"])).exitCode).toBe(2);
    expect((await part(["docs", "--pages"])).exitCode).toBe(2);
  });

  test("a docs page test that moves fails the plan, not a quiet skip", () => {
    const suite = discover(repo, ["tests", "packages", "apps", "examples"]);
    expect(() =>
      docsFiles(suite.filter((path) => !path.endsWith("werft-docs.test.ts"))),
    ).toThrow("docs tests missing from the suite");
    expect(() =>
      docsFiles(
        suite.filter((path) => !path.endsWith("migration-safety.test.ts")),
      ),
    ).toThrow("docs tests missing from the suite");
    expect(() => docsPart(["tests/a.test.ts"], 2)).toThrow(
      "docs part 2 has no files",
    );
  });

  test("the workflow runs one job per part", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8"),
    );
    const job = workflow.jobs["docs-checks"];
    expect(job.strategy).toEqual({
      "fail-fast": false,
      matrix: { part: Array.from({ length: DOCS_PARTS }, (_, i) => i + 1) },
    });
    expect(job.name).toBe(`docs-checks (\${{ matrix.part }}/${DOCS_PARTS})`);
  });
});
