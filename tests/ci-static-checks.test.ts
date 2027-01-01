import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { changedFiles, plan, select, testRun } from "../scripts/changed.ts";
import { workspaces } from "../scripts/typecheck.ts";

type Step = {
  id?: string;
  if?: string;
  run?: string;
  name?: string;
  uses?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};
type Job = {
  if?: string;
  name?: string;
  permissions?: Record<string, string>;
  "timeout-minutes"?: number;
  needs?: string | string[];
  outputs?: Record<string, string>;
  strategy?: {
    matrix: {
      include: { part: string; unit?: string }[];
      shard?: number[];
    };
  };
  steps: Step[];
};

const workflow = Bun.YAML.parse(
  readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8"),
) as { jobs: Record<string, Job> };

function verdict(job: string, env: Record<string, string>, stepId = "verdict") {
  const steps = workflow.jobs[job]?.steps;
  const command = steps?.find((s) => s.id === stepId)?.run;
  if (!command) throw new Error(`no verdict command in ${job}`);
  return Bun.spawnSync(["bash", "-c", command], {
    env: { ...Bun.env, ...env },
  }).exitCode;
}

test("bun-setup skips both cache steps for restore-cache false and refuses it with save-cache", () => {
  const action = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/actions/bun-setup/action.yml"),
      "utf8",
    ),
  ) as { inputs: Record<string, { default: string }>; runs: { steps: Step[] } };
  expect(action.inputs["restore-cache"]?.default).toBe("false");
  const steps = action.runs.steps;
  const guard = steps.find((s) => s.run?.includes("save-cache: true"));
  expect(guard?.if).toBe(
    "inputs.restore-cache == 'false' && inputs.save-cache == 'true'",
  );
  expect(guard?.run).toContain("exit 1");
  const caches = steps.filter((s) => s.uses?.startsWith("actions/cache"));
  expect(caches.map((s) => s.if)).toEqual([
    "inputs.restore-cache != 'false' && inputs.save-cache == 'true' && github.event_name != 'pull_request'",
    "inputs.restore-cache != 'false' && (inputs.save-cache != 'true' || github.event_name == 'pull_request')",
  ]);
});

test("Bun cache restores on PRs but only saves outside PR events", () => {
  const action = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/actions/bun-setup/action.yml"),
      "utf8",
    ),
  ) as { runs: { steps: Step[] } };
  const caches = action.runs.steps.filter((s) =>
    s.uses?.startsWith("actions/cache"),
  );
  for (const event of [
    "pull_request",
    "push",
    "workflow_dispatch",
    "schedule",
  ]) {
    for (const restore of ["true", "false"])
      for (const save of ["true", "false"]) {
        const selected = caches.filter((s) =>
          Boolean(
            new Function(
              `return (${s.if
                ?.replaceAll("inputs.restore-cache", JSON.stringify(restore))
                .replaceAll("inputs.save-cache", JSON.stringify(save))
                .replaceAll("github.event_name", JSON.stringify(event))});`,
            )(),
          ),
        );
        expect(selected.length).toBe(restore === "false" ? 0 : 1);
        expect(selected.some((s) => s.uses?.startsWith("actions/cache@"))).toBe(
          restore === "true" && save === "true" && event !== "pull_request",
        );
      }
  }
  const log = action.runs.steps.find((s) => s.name === "Cache restore result");
  expect(log?.if).toBe("inputs.restore-cache != 'false'");
  expect(log?.env?.CACHE_HIT).toContain("steps.writer.outputs.cache-hit");
  expect(log?.env?.CACHE_HIT).toContain("steps.reader.outputs.cache-hit");
  for (const hit of ["true", "false"]) {
    const result = Bun.spawnSync(["bash", "-c", log?.run as string], {
      env: {
        ...process.env,
        CACHE_KEY: "bun-root-test",
        CACHE_HIT: hit,
        EVENT: "pull_request",
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain(`exact-hit=${hit}`);
    expect(result.stdout.toString()).toContain("bun-root-test");
  }
});

test("unit parts isolate slow Slack fixtures and reject every empty part", async () => {
  const { PARTS, partOf, pick } = await import(
    "../.github/scripts/unit-part.ts"
  );
  expect(partOf("apps/control-host/src/slack/main.test.ts")).toBe(
    "control-slack",
  );
  expect(partOf("apps/control-host/src/slack-extra/a.test.ts")).toBe("rest");
  expect(partOf("apps/control-host/src/api/auth.test.ts")).toBe("control-api");
  const files = PARTS.map((unit) => {
    const paths = {
      packages: "packages/a.test.ts",
      "packages-db": "packages/db/a.test.ts",
      "packages-db-sessions": "packages/db/src/sessions/a.test.ts",
      "worker-web": "apps/web/a.test.ts",
      "control-slack": "apps/control-host/src/slack/a.test.ts",
      "control-api": "apps/control-host/src/api/a.test.ts",
      rest: "apps/egress-proxy/a.test.ts",
      "tests-slow": "tests/ci-a.test.ts",
      tests: "tests/a.test.ts",
    };
    return paths[unit];
  });
  const { matrix } = await import("../.github/scripts/unit-part.ts");
  expect(
    matrix(files)
      .map((entry) => entry.unit)
      .sort(),
  ).toEqual([...PARTS].sort());
  expect(workflow.jobs["check-part"]?.strategy?.matrix.include).toBe(
    `\${{ fromJSON(needs.changes.outputs.unit_parts) }}`,
  );
  expect(workflow.jobs["check-part"]?.["timeout-minutes"]).toBe(20);
  for (const part of PARTS) {
    expect(() => pick([], part)).toThrow(`unit part ${part} has no files`);
  }
});

test("the baseline ratchet gates pull requests in a job of its own, and both jobs read only", () => {
  const job = workflow.jobs.static;
  const shard = `--shard \${{ matrix.shard }}/2`;
  const typecheck = {
    [`bun scripts/changed.ts typecheck --base HEAD^1 ${shard}`]:
      "github.event_name == 'pull_request'",
    [`bun run typecheck ${shard}`]: "github.event_name != 'pull_request'",
  };
  for (const [command, condition] of Object.entries(typecheck)) {
    const steps = workflow.jobs.typecheck?.steps.filter(
      (step) => step.run === command,
    );
    expect(steps).toHaveLength(1);
    expect(steps?.[0]?.if).toBe(condition);
  }
  for (const command of [
    "bun run lint",
    "bun scripts/third-party-notices.ts --check",
    "bun .github/scripts/vendor-names.ts",
    "bun .github/scripts/shipped-migrations.ts",
  ]) {
    const steps = job?.steps.filter((step) => step.run === command);
    expect(steps).toHaveLength(1);
    expect(steps?.[0]?.if).toBe(
      "!cancelled() && steps.install.outcome == 'success'",
    );
  }
  expect(job?.permissions).toBeUndefined();
  // One script runs the package, repository-script and test-import checks,
  // as many at a time as there are CPUs, and fails when any of them does.
  const scripts = JSON.parse(
    readFileSync(join(import.meta.dir, "../package.json"), "utf8"),
  ).scripts;
  expect(scripts.typecheck).toBe("bun scripts/typecheck.ts");
  // The baseline ratchet runs on pull requests against their base, and reads
  // their labels for the one way past it. Only its own job runs it, so a
  // re-run after the label repeats neither the typecheck nor the lint.
  const command = "bun .github/scripts/baseline-ratchet.ts";
  expect(
    Object.entries(workflow.jobs)
      .filter(([, { steps }]) => steps.some((step) => step.run === command))
      .map(([id]) => id),
  ).toEqual(["baseline-ratchet"]);
  const ratchet = workflow.jobs["baseline-ratchet"];
  // No need and no other condition: nothing skips it on a pull request, and
  // the ratchet runs whatever the release check before it says.
  expect(ratchet?.if).toBe("github.event_name == 'pull_request'");
  expect(ratchet?.needs).toBeUndefined();
  // The release check runs main's files, so nothing of the pull request runs
  // before it: a local action or script is main's from the second step on.
  expect(
    ratchet?.steps.map((step): unknown[] => [
      step.name ?? step.uses ?? step.run,
      step.if,
    ]),
  ).toEqual([
    [expect.stringContaining("actions/checkout@"), undefined],
    ["The main this merge is onto", undefined],
    ["./.github/actions/bun-setup", undefined],
    ["The release this merge makes", undefined],
    ['git checkout --quiet --force --detach "$MERGE"', "!cancelled()"],
    ["./.github/actions/bun-setup", "!cancelled()"],
    [command, "!cancelled()"],
  ]);
  expect(ratchet?.steps[1]?.run).toEndWith(
    "git checkout --quiet --detach HEAD^1\n",
  );
  // The merge's two parents.
  expect(ratchet?.steps[0]?.with).toEqual({ "fetch-depth": 2 });
  expect(ratchet?.steps[6]?.env).toEqual({
    HEAD_SHA: `\${{ github.event.pull_request.head.sha }}`,
    PR_NUMBER: `\${{ github.event.pull_request.number }}`,
    GH_REPO: `\${{ github.repository }}`,
    GH_TOKEN: `\${{ github.token }}`,
  });
  expect(JSON.stringify(ratchet)).not.toContain("continue-on-error");
  expect(ratchet?.permissions).toEqual({
    contents: "read",
    "pull-requests": "read",
  });
});

test("the release pull request holds the bundle to the release gate's totals", () => {
  const steps = workflow.jobs.static?.steps ?? [];
  const bundle = steps.find(
    (step) => step.run === "bun .github/scripts/bundle-size.ts",
  );
  expect(bundle?.if).toEndWith("&& github.head_ref == 'release/next'");
});

test("the typecheck jobs share out every target, and a reusing push asks for each job", async () => {
  const { typecheckTargets, shardOf } = await import("../scripts/typecheck.ts");
  const shards = workflow.jobs.typecheck?.strategy?.matrix.shard ?? [];
  expect(shards).toEqual([1, 2]);
  const taken = shards.flatMap(
    (at) => shardOf(typecheckTargets(), `${at}/${shards.length}`) ?? [],
  );
  expect(taken.map(({ name }) => name).sort()).toEqual(
    typecheckTargets()
      .map(({ name }) => name)
      .sort(),
  );
  for (const value of ["0/2", "3/2", "1", "1/0", "a/2", ""])
    expect(shardOf(typecheckTargets(), value)).toBeUndefined();
  const reuse = readFileSync(
    join(import.meta.dir, "../.github/scripts/ci-reuse.sh"),
    "utf8",
  );
  expect([...(reuse.match(/^need job_passed "typecheck .*$/gm) ?? [])]).toEqual(
    shards.map(
      (at) => `need job_passed "typecheck (shard ${at}/${shards.length})"`,
    ),
  );
});

test("the typecheck runs every package that has a typecheck script, plus root and the test imports", async () => {
  const { typecheckTargets, HEAVIEST_FIRST } = await import(
    "../scripts/typecheck.ts"
  );
  const root = join(import.meta.dir, "..");
  // The workspaces globs are what the script reads; this list comes from git,
  // so a package that falls outside the globs shows up as a difference.
  const tracked = Bun.spawnSync(["git", "ls-files", "*package.json"], {
    cwd: root,
  })
    .stdout.toString()
    .split("\n")
    .filter(Boolean)
    // The root has its own entries below; the SDK compatibility check has a job.
    .filter(
      (file) =>
        file !== "package.json" &&
        file !== "scripts/agent-sdk-compat/package.json",
    );
  const expected = tracked
    .filter(
      (file) =>
        JSON.parse(readFileSync(join(root, file), "utf8")).scripts?.typecheck,
    )
    .map((file) => file.slice(0, -"/package.json".length));
  expect(expected.length).toBeGreaterThan(0);
  const names = typecheckTargets().map((target) => target.name);
  expect([...names].sort()).toEqual([...expected, "root", "tests"].sort());
  expect(HEAVIEST_FIRST).toEqual([
    "tests",
    "apps/control-host",
    "root",
    "packages/db",
    "apps/web",
  ]);
  expect(names.slice(0, HEAVIEST_FIRST.length)).toEqual(HEAVIEST_FIRST);
});

const PACKAGE_TYPECHECK = ["bun", "run", "typecheck"];
// What `bun run typecheck:packages`, `typecheck:root` and
// `typecheck:test-imports` ran before one script ran them all.
const TYPECHECK_COMMANDS: Record<string, string[]> = {
  root: ["node_modules/.bin/tsc", "-p", "."],
  tests: ["bun", "scripts/typecheck-test-imports.ts"],
  "apps/control-host": PACKAGE_TYPECHECK,
  "apps/docs": PACKAGE_TYPECHECK,
  "apps/egress-proxy": PACKAGE_TYPECHECK,
  "apps/web": PACKAGE_TYPECHECK,
  "apps/worker": PACKAGE_TYPECHECK,
  "packages/adapters/chat/slack": PACKAGE_TYPECHECK,
  "packages/adapters/execution/kubernetes": PACKAGE_TYPECHECK,
  "packages/adapters/execution/local-docker": PACKAGE_TYPECHECK,
  "packages/adapters/forge/github": PACKAGE_TYPECHECK,
  "packages/adapters/runtimes/claude": PACKAGE_TYPECHECK,
  "packages/adapters/runtimes/claude-codec": PACKAGE_TYPECHECK,
  "packages/adapters/runtimes/codec-kit": PACKAGE_TYPECHECK,
  "packages/adapters/runtimes/codecs": PACKAGE_TYPECHECK,
  "packages/adapters/runtimes/registry": PACKAGE_TYPECHECK,
  "packages/client": PACKAGE_TYPECHECK,
  "packages/contracts": PACKAGE_TYPECHECK,
  "packages/core": PACKAGE_TYPECHECK,
  "packages/db": PACKAGE_TYPECHECK,
  "packages/observability": PACKAGE_TYPECHECK,
  "packages/platform": PACKAGE_TYPECHECK,
  "packages/react": PACKAGE_TYPECHECK,
  "packages/runtime-core": PACKAGE_TYPECHECK,
  "packages/storage": PACKAGE_TYPECHECK,
  "packages/system": PACKAGE_TYPECHECK,
  "packages/testkit": PACKAGE_TYPECHECK,
  "packages/ui": PACKAGE_TYPECHECK,
};

test("every typecheck target runs the command it ran before the script existed, in the folder it ran in", async () => {
  const { typecheckTargets } = await import("../scripts/typecheck.ts");
  const root = join(import.meta.dir, "..");
  const targets = typecheckTargets();
  expect(Object.keys(TYPECHECK_COMMANDS)).toHaveLength(28);
  expect(
    Object.fromEntries(targets.map((target) => [target.name, target.command])),
  ).toEqual(TYPECHECK_COMMANDS);
  for (const target of targets) {
    expect(target.cwd).toBe(
      target.name === "root" || target.name === "tests"
        ? root
        : join(root, target.name),
    );
  }
});

describe("the typecheck pool", () => {
  const sh = (name: string, script: string) => ({
    name,
    cwd: tmpdir(),
    command: ["sh", "-c", script],
  });
  async function runPool(
    targets: ReturnType<typeof sh>[],
    jobs = 2,
  ): Promise<{ code: number; lines: string[] }> {
    const { runAll } = await import("../scripts/typecheck.ts");
    const lines: string[] = [];
    const code = await runAll(targets, jobs, {
      log: (line: string) => void lines.push(line),
      error: (line: string) => void lines.push(line),
    });
    return { code, lines };
  }

  test("exits 0 when every target passes", async () => {
    const targets = [sh("a", "true"), sh("b", "true")];
    const { code, lines } = await runPool(targets);
    expect(code).toBe(0);
    // The list it was given is still whole afterwards.
    expect(targets).toHaveLength(2);
    expect(lines.filter((line) => line.startsWith("ok "))).toHaveLength(2);
    expect(lines.at(-1)).toStartWith("all passed in ");
  });

  test("exits 1 when one target fails, keeps the others running and prints its output", async () => {
    const { code, lines } = await runPool(
      [
        sh("bad", "echo out-text; echo err-text >&2; exit 2"),
        sh("a", "true"),
        sh("b", "true"),
      ],
      1,
    );
    expect(code).toBe(1);
    expect(lines.filter((line) => line.startsWith("ok "))).toHaveLength(2);
    const failure = lines.find((line) => line.includes("FAILED bad"));
    expect(failure).toContain("FAILED bad (exit 2,");
    expect(failure).toContain("out-text");
    expect(failure).toContain("err-text");
    expect(lines.at(-1)).toStartWith("1 failed: bad in ");
  });

  test("names every failed target in the summary", async () => {
    const { code, lines } = await runPool(
      [sh("x", "exit 2"), sh("ok", "true"), sh("y", "exit 3")],
      1,
    );
    expect(code).toBe(1);
    expect(lines.at(-1)).toStartWith("2 failed: x, y in ");
  });

  test("exits 1 when a target is killed by a signal", async () => {
    const { code, lines } = await runPool([
      sh("killed", "kill -9 $$"),
      sh("a", "true"),
    ]);
    expect(code).toBe(1);
    expect(lines.some((line) => line.includes("FAILED killed (exit "))).toBe(
      true,
    );
    expect(lines.at(-1)).toStartWith("1 failed: killed in ");
  });

  test("exits 1 when a target's command cannot start, and the others still run", async () => {
    const { code, lines } = await runPool([
      { name: "gone", cwd: tmpdir(), command: ["/nonexistent/typecheck-tool"] },
      sh("a", "true"),
    ]);
    expect(code).toBe(1);
    const failure = lines.find((line) => line.includes("FAILED gone"));
    expect(failure).toContain("FAILED gone (exit none,");
    expect(failure).toContain("/nonexistent/typecheck-tool");
    expect(lines.some((line) => line.startsWith("ok a "))).toBe(true);
    expect(lines.at(-1)).toStartWith("1 failed: gone in ");
  });

  test("runs as many targets at a time as it was given jobs, no more and no fewer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "typecheck-pool-"));
    try {
      const marks = join(dir, "marks");
      const targets = ["a", "b", "c", "d"].map((name) =>
        sh(name, `echo s >> ${marks}; sleep 0.3; echo e >> ${marks}`),
      );
      const { code, lines } = await runPool(targets, 2);
      expect(code).toBe(0);
      // Two rounds of 0.3 s each: the seconds in the log are seconds.
      const seconds = (line?: string) =>
        Number.parseFloat(/ (\d+\.\d)s$/.exec(line ?? "")?.[1] ?? "");
      // Counting in tenths of a second would print 3.0 and 6.0 here.
      for (const line of lines.filter((line) => line.startsWith("ok "))) {
        expect(seconds(line)).toBeGreaterThanOrEqual(0.3);
        expect(seconds(line)).toBeLessThan(1.5);
      }
      expect(seconds(lines.at(-1))).toBeGreaterThanOrEqual(0.6);
      expect(seconds(lines.at(-1))).toBeLessThan(3);
      let running = 0;
      let most = 0;
      for (const mark of readFileSync(marks, "utf8")
        .split("\n")
        .filter(Boolean)) {
        running += mark === "s" ? 1 : -1;
        most = Math.max(most, running);
      }
      expect(most).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// For a repository with no API to make files from.
const NO_API =
  "export const generateApi = () => {};\nexport const generatedFrom = () => [];\n";

describe("scripts/typecheck.ts as a command", () => {
  // The script finds its repository from its own place, so a copy inside a
  // small repository of its own runs against that one.
  function fakeRepo() {
    const dir = mkdtempSync(join(tmpdir(), "typecheck-repo-"));
    const put = (file: string, text: string, mode?: number) => {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), text, { mode });
    };
    put(
      "package.json",
      JSON.stringify({ workspaces: ["apps/*", "packages/*"] }),
    );
    for (const folder of ["apps/control-host", "apps/web", "packages/db"]) {
      put(
        `${folder}/package.json`,
        JSON.stringify({ scripts: { typecheck: "true" } }),
      );
    }
    put("node_modules/.bin/tsc", "#!/bin/sh\nexit 0\n", 0o755);
    put("scripts/typecheck-test-imports.ts", "");
    put(
      "scripts/typecheck.ts",
      readFileSync(join(import.meta.dir, "../scripts/typecheck.ts"), "utf8"),
    );
    put("scripts/generate-api.ts", NO_API);
    return dir;
  }
  const typecheck = (dir: string, ...args: string[]) =>
    Bun.spawnSync([process.execPath, "scripts/typecheck.ts", ...args], {
      cwd: dir,
      env: { ...process.env, CI: "" },
    });

  test("exits 0 when every target passes and 1 when one fails", () => {
    const dir = fakeRepo();
    try {
      const passed = typecheck(dir);
      expect(passed.stdout.toString()).toContain(
        "5 typecheck targets, 1 at a time",
      );
      expect(passed.exitCode).toBe(0);
      // CI runs one per CPU.
      const ci = Bun.spawnSync([process.execPath, "scripts/typecheck.ts"], {
        cwd: dir,
        env: { ...process.env, CI: "true" },
      });
      expect(ci.stdout.toString()).toContain(
        `5 typecheck targets, ${availableParallelism()} at a time`,
      );
      // CI="false" is not CI.
      const notCi = Bun.spawnSync([process.execPath, "scripts/typecheck.ts"], {
        cwd: dir,
        env: { ...process.env, CI: "false" },
      });
      expect(notCi.stdout.toString()).toContain(
        "5 typecheck targets, 1 at a time",
      );
      writeFileSync(
        join(dir, "packages/db/package.json"),
        JSON.stringify({ scripts: { typecheck: "echo db-broke; exit 2" } }),
      );
      const failed = typecheck(dir, "--jobs", "2");
      expect(failed.exitCode).toBe(1);
      expect(failed.stderr.toString()).toContain("FAILED packages/db");
      expect(failed.stderr.toString()).toContain("db-broke");
      // Of the two shards, the one that holds it fails.
      const codes = ["1/2", "2/2"].map(
        (shard) => typecheck(dir, "--shard", shard).exitCode,
      );
      expect(codes.sort()).toEqual([0, 1]);
      expect(typecheck(dir, "--shard", "3/2").exitCode).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--jobs is the number of targets that run at once, not the number of targets", () => {
    const dir = fakeRepo();
    try {
      const marks = join(dir, "marks");
      for (const folder of ["apps/control-host", "apps/web", "packages/db"]) {
        writeFileSync(
          join(dir, folder, "package.json"),
          JSON.stringify({
            scripts: {
              typecheck: `echo s >> ${marks}; sleep 0.5; echo e >> ${marks}`,
            },
          }),
        );
      }
      for (const jobs of [1, 2, 3]) {
        rmSync(marks, { force: true });
        const result = typecheck(dir, "--jobs", String(jobs));
        expect(result.exitCode).toBe(0);
        let running = 0;
        let most = 0;
        for (const mark of readFileSync(marks, "utf8")
          .split("\n")
          .filter(Boolean)) {
          running += mark === "s" ? 1 : -1;
          most = Math.max(most, running);
        }
        expect(most).toBe(jobs);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("skips a package without a typecheck script, and refuses a repository missing a heaviest-first name", async () => {
    const { typecheckTargets } = await import("../scripts/typecheck.ts");
    const dir = fakeRepo();
    try {
      mkdirSync(join(dir, "packages/no-typecheck"), { recursive: true });
      writeFileSync(
        join(dir, "packages/no-typecheck/package.json"),
        JSON.stringify({ scripts: { build: "true" } }),
      );
      mkdirSync(join(dir, "packages/no-scripts"), { recursive: true });
      writeFileSync(join(dir, "packages/no-scripts/package.json"), "{}");
      const names = typecheckTargets(dir).map((target) => target.name);
      expect(names).not.toContain("packages/no-typecheck");
      expect(names).not.toContain("packages/no-scripts");
      expect(names).toHaveLength(5);

      rmSync(join(dir, "apps/web"), { recursive: true });
      expect(() => typecheckTargets(dir)).toThrow(
        "HEAVIEST_FIRST names no target: apps/web",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses an option it does not know instead of dropping it", () => {
    const dir = fakeRepo();
    try {
      const result = typecheck(dir, "--job", "2");
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("--job");
      expect(result.stdout.toString()).not.toContain("typecheck targets");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a --jobs that is not a positive integer", () => {
    const dir = fakeRepo();
    try {
      for (const jobs of ["0", "abc", "1.5", "-1"]) {
        const result = typecheck(dir, `--jobs=${jobs}`);
        expect(result.exitCode).toBe(2);
        expect(result.stderr.toString()).toContain(
          "--jobs needs a positive integer",
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("required check only accepts verified product or documentation results", () => {
  const job = workflow.jobs.check;
  expect(job?.needs).toEqual([
    "changes",
    "static",
    "typecheck",
    "baseline-ratchet",
    "migration-order",
    "check-part",
    "integration-domain",
    "docs-checks",
    "docs",
    "workspace-quota",
    "helm-chart",
  ]);
  expect(job?.if).toMatch(/^always\(\)/);
  expect(job?.steps.find((s) => s.id === "verdict")?.env?.RESULT).toBe(
    `\${{ (github.event.inputs.only == 'check' || needs.changes.outputs.domains == '["surface"]' || (needs.changes.outputs.reused != '' && needs.changes.outputs.unit_parts != '' && needs.changes.outputs.unit_parts != '[]')) && needs.check-part.result || needs.integration-domain.result }}`,
  );
  const product = {
    PLAN: "success",
    STATIC: "success",
    TYPECHECK: "success",
    BASELINE: "success",
    ORDER: "success",
    EVENT: "pull_request",
    PLANNED_AS: "pull_request",
    DOCS: "skipped",
    TESTS: "true",
    DOCS_ONLY: "false",
    RESULT: "success",
  };
  expect(verdict("check", product)).toBe(0);
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    expect(verdict("check", { ...product, RESULT: result })).not.toBe(0);
    // On a pull request none of these may be anything but a success: a skip
    // never reads as green.
    for (const key of ["STATIC", "TYPECHECK", "BASELINE", "ORDER"])
      expect(verdict("check", { ...product, [key]: result })).not.toBe(0);
  }
  // The ratchet has no pull request to read elsewhere, and the migrations'
  // order no main in a manual run: where one is skipped, a result from it, or
  // none, fails, and where it runs, all but a success.
  for (const [event, order] of [
    ["push", "success"],
    ["workflow_dispatch", "skipped"],
  ] as const) {
    const expected = { BASELINE: "skipped", ORDER: order };
    const other = { ...product, EVENT: event, ...expected };
    expect(verdict("check", other)).toBe(0);
    for (const [key, want] of Object.entries(expected))
      for (const result of ["success", "skipped", "failure", "cancelled", ""])
        if (result !== want)
          expect(verdict("check", { ...other, [key]: result })).not.toBe(0);
  }
  expect(verdict("check", { ...product, EVENT: "" })).not.toBe(0);
  const docs = {
    ...product,
    DOCS: "success",
    TESTS: "false",
    DOCS_ONLY: "true",
    RESULT: "skipped",
  };
  expect(verdict("check", docs)).toBe(0);
  for (const key of [
    "PLAN",
    "STATIC",
    "TYPECHECK",
    "BASELINE",
    "ORDER",
    "DOCS",
  ]) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      expect(verdict("check", { ...docs, [key]: result })).not.toBe(0);
    }
  }
  expect(verdict("check", { ...docs, DOCS_ONLY: "" })).not.toBe(0);
  expect(verdict("check", { ...docs, RESULT: "failure" })).not.toBe(0);
  // Code next to docs pages: the page tests run, and `check` holds the run to
  // that plan. Without the plan flag a docs job that ran is not accepted, and
  // a planned one that was skipped or failed is not either.
  const mixed = {
    ...product,
    DOCS: "success",
    DOCS_PAGES: "true",
  };
  expect(verdict("check", mixed)).toBe(0);
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    expect(verdict("check", { ...mixed, DOCS: result })).not.toBe(0);
  }
  expect(verdict("check", { ...mixed, DOCS_PAGES: "false" })).not.toBe(0);
  expect(verdict("check", { ...mixed, DOCS_PAGES: "" })).not.toBe(0);
  expect(verdict("check", { ...product, DOCS_PAGES: "true" })).not.toBe(0);
  expect(verdict("check", { ...mixed, RESULT: "failure" })).not.toBe(0);
  // No domain holds a test file the code paths reach, yet the page tests are
  // planned: the integration result is skipped and the docs job must pass.
  const noDomain = { ...mixed, DOMAINS: "[]", RESULT: "skipped" };
  expect(verdict("check", noDomain)).toBe(0);
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    expect(verdict("check", { ...noDomain, DOCS: result })).not.toBe(0);
  }
  expect(verdict("check", { ...noDomain, DOCS_PAGES: "false" })).not.toBe(0);
  // The workflow wiring the verdict cases above rely on: a dropped output or
  // env line would leave `verdict()` green while the real run goes unchecked.
  expect(workflow.jobs.changes?.outputs?.docs_pages).toBe(
    `\${{ steps.plan.outputs.docs_pages }}`,
  );
  expect(job?.steps.find((s) => s.id === "verdict")?.env?.DOCS_PAGES).toBe(
    `\${{ needs.changes.outputs.docs_pages }}`,
  );
  expect(workflow.jobs["docs-checks"]?.if).toBe(
    "(needs.changes.outputs.docs_only == 'true' || needs.changes.outputs.docs_pages == 'true') && contains(fromJSON('[\"all\",\"check\"]'), github.event.inputs.only || 'all')",
  );
  const pages = workflow.jobs["docs-checks"]?.steps.find(
    ({ name }) => name === "Repository policy and documentation tests",
  );
  expect(pages?.env?.DOCS_ONLY).toBe(`\${{ needs.changes.outputs.docs_only }}`);
  expect(pages?.run).toBe(
    [
      'args=(--slice "$SLICE")',
      '[ "$DOCS_ONLY" = true ] || args=(--pages)',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      'files=$(bun .github/scripts/unit-part.ts docs "${args[@]}")',
      'mapfile -t files <<<"$files"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      'bun test --timeout=15000 "${files[@]}"',
      "",
    ].join("\n"),
  );
});

const plannedConsumers = ["helm-chart", "docs", "workspace-quota"] as const;

// The heavy jobs `integration` holds to the plan; `check` does not wait for them.
const heavyConsumers = [
  "k8s-smoke",
  "ui-pack",
  "compose-scenes",
  "otel-ingest",
  "web-e2e",
  "web-snapshots",
  "test-ops",
] as const;

function productNeeds() {
  return {
    changes: {
      result: "success",
      outputs: {
        helm: "true",
        k8s: "true",
        site: "true",
        product: "true",
        conformance: "true",
        ui_pack: "true",
        domains:
          '["db","sessions","api","surface","storage","docker","egress","worker"]',
      },
    },
    static: { result: "success" },
    "check-part": { result: "skipped" },
    "docs-checks": { result: "skipped" },
    "integration-domain": { result: "success" },
    "helm-chart": { result: "success" },
    "k8s-smoke": { result: "success" },
    docs: { result: "success" },
    "ui-pack": { result: "success" },
    "workspace-quota": { result: "success" },
  };
}

function productVerdict(needs: unknown, only = "all", event = "push") {
  return verdict(
    "check",
    { RESULTS: JSON.stringify(needs), ONLY: only, EVENT: event },
    "product-results",
  );
}

test("product results bind named jobs to the plan and selection", () => {
  const step = workflow.jobs.check?.steps.find(
    (s) => s.id === "product-results",
  );
  const { env: bindings } = step ?? {};
  expect(bindings).toEqual({
    RESULTS: `\${{ toJSON(needs) }}`,
    ONLY: `\${{ github.event.inputs.only || 'all' }}`,
    EVENT: `\${{ needs.changes.outputs.planned_as }}`,
  });
  expect(productVerdict(productNeeds())).toBe(0);
  expect(productVerdict(productNeeds(), "all", "")).not.toBe(0);
  const main = productNeeds();
  main.changes.outputs.site = "false";
  main.docs.result = "skipped";
  expect(productVerdict(main)).toBe(0);
  const web = productNeeds();
  Object.assign(web.changes.outputs, {
    helm: "false",
    k8s: "false",
    domains: '["surface"]',
  });
  for (const job of ["helm-chart", "k8s-smoke", "workspace-quota"] as const)
    web[job].result = "skipped";
  web["check-part"].result = "success";
  expect(productVerdict(web)).toBe(0);
  const docs = productNeeds();
  Object.assign(docs.changes.outputs, {
    helm: "false",
    k8s: "false",
    site: "false",
    product: "false",
    ui_pack: "false",
    domains: "[]",
  });
  for (const job of plannedConsumers) docs[job].result = "skipped";
  docs["integration-domain"].result = "skipped";
  docs["docs-checks"].result = "success";
  expect(productVerdict(docs)).toBe(0);
  docs.changes.outputs.site = "true";
  docs.docs.result = "success";
  expect(productVerdict(docs)).toBe(0);
});

test.each(plannedConsumers)(
  "a planned %s must succeed, including when its condition skips it",
  (job) => {
    for (const result of [
      "skipped",
      "failure",
      "cancelled",
      "pending",
      "",
      null,
    ]) {
      expect(productVerdict({ ...productNeeds(), [job]: { result } })).not.toBe(
        0,
      );
    }
    expect(productVerdict({ ...productNeeds(), [job]: undefined })).not.toBe(0);
  },
);

test.each(["helm", "site", "product"])(
  "the %s plan accepts only explicit boolean strings",
  (flag) => {
    for (const value of ["", "TRUE", "unknown", true, false, null, undefined]) {
      const needs = productNeeds();
      const consumers = {
        helm: ["helm-chart"],
        site: ["docs"],
        product: ["workspace-quota"],
      } as const;
      for (const job of consumers[flag as keyof typeof consumers])
        needs[job].result = "skipped";
      expect(
        productVerdict({
          ...needs,
          changes: {
            ...needs.changes,
            outputs: { ...needs.changes.outputs, [flag]: value },
          },
        }),
      ).not.toBe(0);
    }
  },
);

test("omitted consumers must be skipped and workspace requires a product Docker domain", () => {
  for (const job of plannedConsumers) {
    const needs = productNeeds();
    Object.assign(needs.changes.outputs, {
      helm: "false",
      k8s: "false",
      site: "false",
      product: "false",
      ui_pack: "false",
      domains: "[]",
    });
    for (const other of plannedConsumers) needs[other].result = "skipped";
    needs[job].result = "success";
    expect(productVerdict(needs)).not.toBe(0);
  }
  const withoutDocker = productNeeds();
  withoutDocker.changes.outputs.domains = '["surface"]';
  expect(productVerdict(withoutDocker)).not.toBe(0);
  withoutDocker["workspace-quota"].result = "skipped";
  expect(productVerdict(withoutDocker)).toBe(0);
  const withoutProduct = productNeeds();
  withoutProduct.changes.outputs.product = "false";
  expect(productVerdict(withoutProduct)).not.toBe(0);
  withoutProduct["workspace-quota"].result = "skipped";
  expect(productVerdict(withoutProduct)).toBe(0);
});

test("workspace-quota runs for a release push or a manual run with docker planned", () => {
  const pr = productNeeds();
  pr.changes.outputs.conformance = "false";
  expect(productVerdict(pr, "all", "pull_request")).not.toBe(0);
  expect(productVerdict(pr, "all", "push")).not.toBe(0);
  pr["workspace-quota"].result = "skipped";
  expect(productVerdict(pr, "all", "pull_request")).toBe(0);
  expect(productVerdict(pr, "all", "push")).toBe(0);
  for (const event of ["push", "workflow_dispatch"]) {
    expect(productVerdict(productNeeds(), "all", event)).toBe(0);
    for (const result of ["skipped", "failure", "cancelled"]) {
      const needs = productNeeds();
      needs["workspace-quota"].result = result;
      expect(productVerdict(needs, "all", event)).not.toBe(0);
    }
  }
});

test("manual only=check permits only the explicitly unselected consumers to skip", () => {
  const needs = productNeeds();
  for (const job of plannedConsumers) needs[job].result = "skipped";
  needs["check-part"].result = "success";
  needs["integration-domain"].result = "skipped";
  expect(productVerdict(needs, "check")).toBe(0);
  expect(productVerdict(needs)).not.toBe(0);
  for (const job of plannedConsumers) {
    expect(
      productVerdict({ ...needs, [job]: { result: "success" } }, "check"),
    ).not.toBe(0);
  }
  for (const result of ["failure", "cancelled", "pending", "", null]) {
    expect(productVerdict({ ...needs, static: { result } }, "check")).not.toBe(
      0,
    );
  }
});

test("product results reject malformed needs, domains and job selections", () => {
  for (const invalid of ["", "[]", "null", "{}", "not-json"]) {
    expect(
      verdict(
        "check",
        { RESULTS: invalid, ONLY: "all", EVENT: "push" },
        "product-results",
      ),
    ).not.toBe(0);
  }
  for (const domains of ["", "not-json", "null", "{}", '"docker"', "[true]"]) {
    const needs = productNeeds();
    needs.changes.outputs.domains = domains;
    expect(productVerdict(needs)).not.toBe(0);
  }
  for (const only of ["", "integration", "unknown"])
    expect(productVerdict(productNeeds(), only)).not.toBe(0);
});

test("required integration never treats an unplanned skip as success", () => {
  const job = workflow.jobs.integration;
  expect(job?.needs).toEqual([
    "changes",
    "integration-domain",
    "e2e-gate",
    "conformance",
    "quickstart-gate",
    "k8s-smoke",
    "ui-pack",
    "compose-scenes",
    "otel-ingest",
    "web-e2e",
    "web-snapshots",
    "test-ops",
  ]);
  expect(job?.if).toMatch(/^always\(\)/);
  expect(job?.steps.find((s) => s.id === "verdict")?.env?.RESULT).toBe(
    `\${{ needs.integration-domain.result }}`,
  );
  const product = {
    PLAN: "success",
    TESTS: "true",
    DOCS_ONLY: "false",
    RESULT: "success",
    EVENT: "pull_request",
    ONLY: "all",
    E2E: "success",
    CONFORMANCE_PLAN: "false",
    CONFORMANCE: "skipped",
    QUICKSTART: "success",
    ALL_DOMAINS: integrationDomains(),
    DOMAINS: integrationDomains(),
  };
  expect(verdict("integration", product)).toBe(0);
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    expect(verdict("integration", { ...product, RESULT: result })).not.toBe(0);
  }
  const docs = {
    ...product,
    PLAN: "success",
    TESTS: "false",
    DOCS_ONLY: "true",
    RESULT: "skipped",
  };
  expect(verdict("integration", docs)).toBe(0);
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    expect(verdict("integration", { ...docs, PLAN: result })).not.toBe(0);
  }
  expect(verdict("integration", { ...docs, DOCS_ONLY: "" })).not.toBe(0);
  expect(verdict("integration", { ...docs, RESULT: "failure" })).not.toBe(0);
});

function heavyVerdict(needs: unknown, only = "all") {
  return verdict(
    "integration",
    { RESULTS: JSON.stringify(needs), ONLY: only },
    "heavy-results",
  );
}

const planKey = {
  "k8s-smoke": "k8s",
  "ui-pack": "ui_pack",
  "compose-scenes": "compose_scenes",
  "otel-ingest": "otel",
  "web-e2e": "web_e2e",
  "web-snapshots": "web_e2e",
  "test-ops": "test_ops",
} as const;

test("heavy results bind named jobs to the plan and selection", () => {
  const step = workflow.jobs.integration?.steps.find(
    (s) => s.id === "heavy-results",
  );
  expect(step?.if).toBe("!cancelled()");
  expect(step?.env).toEqual({
    RESULTS: `\${{ toJSON(needs) }}`,
    ONLY: `\${{ github.event.inputs.only || 'all' }}`,
  });
});

test.each([
  ...heavyConsumers.map((job) => [job, planKey[job]] as const),
  // One job of two parts, each by its own plan.
  ["k8s-smoke", "k8s_levels"] as const,
])(
  "integration holds %s to the plan (%s): a planned run must succeed, an omitted one must skip",
  (job, flag) => {
    const needs = (plan: string, result: string | null | undefined) => ({
      changes: {
        result: "success",
        outputs: {
          k8s: "false",
          k8s_levels: "false",
          ui_pack: "false",
          compose_scenes: "false",
          otel: "false",
          web_e2e: "false",
          test_ops: "false",
          [flag]: plan,
        },
      },
      "k8s-smoke": { result: "skipped" },
      "ui-pack": { result: "skipped" },
      "compose-scenes": { result: "skipped" },
      "otel-ingest": { result: "skipped" },
      "web-e2e": { result: "skipped" },
      "web-snapshots": { result: "skipped" },
      "test-ops": { result: "skipped" },
      // web-e2e and web-snapshots share one plan flag: the other job ends
      // as this one does.
      ...Object.fromEntries(
        heavyConsumers
          .filter((other) => other !== job && planKey[other] === flag)
          .map((other) => [
            other,
            result === undefined ? undefined : { result },
          ]),
      ),
      [job]: result === undefined ? undefined : { result },
    });
    expect(heavyVerdict(needs("true", "success"))).toBe(0);
    expect(heavyVerdict(needs("false", "skipped"))).toBe(0);
    for (const result of [
      "skipped",
      "failure",
      "cancelled",
      "",
      null,
      undefined,
    ])
      expect(heavyVerdict(needs("true", result))).not.toBe(0);
    for (const result of ["success", "failure", "cancelled"])
      expect(heavyVerdict(needs("false", result))).not.toBe(0);
    // An `only` other than all or integration plans no heavy job at all.
    expect(heavyVerdict(needs("true", "skipped"), "k8s-smoke")).not.toBe(0);
    expect(heavyVerdict(needs("true", "success"), "integration")).not.toBe(0);
    expect(heavyVerdict(needs("true", "skipped"), "integration")).toBe(0);
    for (const value of ["", "TRUE", "unknown"])
      expect(heavyVerdict(needs(value, "skipped"))).not.toBe(0);
  },
);

test("every scene file of the console runs in one part of web-e2e, and a red part leaves the job red", () => {
  const { jobs } = Bun.YAML.parse(
    readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        strategy?: {
          "fail-fast"?: boolean;
          matrix: { include: { part: string; scenes: string }[] };
        };
        "continue-on-error"?: unknown;
        steps: { name?: string; run?: string; "continue-on-error"?: unknown }[];
      }
    >;
  };
  const job = jobs["web-e2e"];
  const parts = job?.strategy?.matrix.include ?? [];
  expect(parts.map(({ part }) => part)).toEqual([
    "phone",
    "steady",
    "settings",
  ]);
  expect(job?.strategy?.["fail-fast"]).toBe(false);
  // Either would let `needs.web-e2e.result` be a success with a red part.
  for (const at of [job, ...(job?.steps ?? [])])
    expect(at?.["continue-on-error"]).toBeUndefined();

  // The step's own script, with a `bun` that says what it was asked to run.
  const run = job?.steps.find((s) => s.name === "Scenes in the browser")?.run;
  const out = mkdtempSync(join(tmpdir(), "web-e2e-parts-"));
  try {
    const asked = parts.flatMap(({ scenes }) => {
      const ran = Bun.spawnSync(
        ["bash", "-euo", "pipefail", "-c", `bun() { echo "$*"; }\n${run}`],
        { env: { ...Bun.env, SCENES: scenes, WEB_E2E_OUT: out } },
      );
      expect(ran.exitCode).toBe(0);
      return ran.stdout
        .toString()
        .split(/\s+/)
        .filter((word) => word.endsWith(".web.ts"));
    });
    expect(asked.sort()).toEqual(
      readdirSync(join(import.meta.dir, "web-e2e"))
        .filter((file) => file.endsWith(".web.ts"))
        .map((file) => `./tests/web-e2e/${file}`)
        .sort(),
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

/** The integration verdict's list of every domain, as its step sets it. */
function integrationDomains() {
  const env = workflow.jobs.integration?.steps.find(
    (s) => s.id === "verdict",
  )?.env;
  return env?.ALL_DOMAINS ?? "";
}

test("a run of some domains names the planned ones that passed and the ones not selected; a run of every domain says all passed", () => {
  const declared = (
    Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "../.github/integration-domains.yml"),
        "utf8",
      ),
    ) as { domains: { domain: string }[] }
  ).domains.map(({ domain }) => domain);
  expect(JSON.parse(integrationDomains())).toEqual(declared);
  const passed = {
    PLAN: "success",
    TESTS: "true",
    DOCS_ONLY: "false",
    RESULT: "success",
    EVENT: "pull_request",
    ONLY: "all",
    E2E: "success",
    CONFORMANCE_PLAN: "false",
    CONFORMANCE: "skipped",
    QUICKSTART: "success",
    ALL_DOMAINS: integrationDomains(),
  };
  const run = (domains: string, event = "pull_request") => {
    const command = workflow.jobs.integration?.steps.find(
      (s) => s.id === "verdict",
    )?.run;
    const result = Bun.spawnSync(["bash", "-c", command ?? "exit 9"], {
      env: { ...Bun.env, ...passed, EVENT: event, DOMAINS: domains },
    });
    return { exitCode: result.exitCode, stdout: result.stdout.toString() };
  };
  expect(
    run('["db","sessions","api","surface","docker","worker","policy"]'),
  ).toEqual({
    exitCode: 0,
    stdout:
      "integration: planned domains passed (db, sessions, api, surface, docker, worker, policy)\nnot selected: storage, egress\n",
  });
  for (const event of ["pull_request", "push"]) {
    expect(run(integrationDomains(), event)).toEqual({
      exitCode: 0,
      stdout: "integration: all domains passed\n",
    });
  }
  // A plan it cannot read is no pass.
  for (const domains of ["", "not-json", "{}"]) {
    expect(run(domains).exitCode).not.toBe(0);
  }
});

test("a pull request that plans no integration domain skips it by an explicit verdict, and nothing else may", () => {
  const output = (job: string, env: Record<string, string>) => {
    const command = workflow.jobs[job]?.steps.find(
      (s) => s.id === "verdict",
    )?.run;
    const run = Bun.spawnSync(["bash", "-c", command ?? "exit 9"], {
      env: { ...Bun.env, ...env },
    });
    return { exitCode: run.exitCode, stdout: run.stdout.toString() };
  };
  for (const job of ["check", "integration"]) {
    expect(
      workflow.jobs[job]?.steps.find((s) => s.id === "verdict")?.env?.DOMAINS,
    ).toBe(`\${{ needs.changes.outputs.domains }}`);
  }
  const integration = {
    PLAN: "success",
    TESTS: "true",
    DOCS_ONLY: "false",
    RESULT: "skipped",
    EVENT: "pull_request",
    ONLY: "all",
    E2E: "success",
    CONFORMANCE_PLAN: "false",
    CONFORMANCE: "skipped",
    QUICKSTART: "success",
    DOMAINS: "[]",
  };
  const check = {
    PLAN: "success",
    STATIC: "success",
    TYPECHECK: "success",
    BASELINE: "success",
    ORDER: "success",
    EVENT: "pull_request",
    PLANNED_AS: "pull_request",
    DOCS: "skipped",
    TESTS: "true",
    DOCS_ONLY: "false",
    RESULT: "skipped",
    DOMAINS: "[]",
  };
  const skipped =
    "skipped; no integration domain holds a test file the changed paths reach";
  expect(output("integration", integration)).toEqual({
    exitCode: 0,
    stdout: `integration: ${skipped}\n`,
  });
  expect(output("check", check)).toEqual({
    exitCode: 0,
    stdout: `check: ${skipped}\n`,
  });
  // A manual run of a branch, planned as its pull request.
  const manual = { EVENT: "workflow_dispatch", BASELINE: "skipped" };
  expect(verdict("check", { ...check, ...manual, ORDER: "skipped" })).toBe(0);
  for (const [job, env] of [
    ["integration", integration],
    ["check", check],
  ] as const) {
    // A skip with a planned domain, or anywhere but a pull request.
    for (const domains of ['["db"]', "", "[ ]"])
      expect(verdict(job, { ...env, DOMAINS: domains })).not.toBe(0);
    // With what each other event wants of the ratchet and the migrations'
    // order, so only the empty plan decides there.
    for (const [event, order] of [
      ["push", "success"],
      ["workflow_dispatch", "skipped"],
    ] as const)
      expect(
        verdict(job, {
          ...env,
          EVENT: event,
          PLANNED_AS: event,
          BASELINE: "skipped",
          ORDER: order,
        }),
      ).not.toBe(0);
    // An empty plan whose jobs ran anyway, or failed.
    for (const result of ["success", "failure", "cancelled", ""])
      expect(verdict(job, { ...env, RESULT: result })).not.toBe(0);
    expect(verdict(job, { ...env, REUSED: "run 1" })).not.toBe(0);
    expect(verdict(job, { ...env, TESTS: "false" })).not.toBe(0);
  }
});

test("each job behind integration-domain sets its own condition, so a skipped domain matrix skips none of them", () => {
  const behind = Object.entries(workflow.jobs).filter(([, job]) =>
    [job.needs ?? []].flat().includes("integration-domain"),
  );
  expect(behind.map(([name]) => name).sort()).toEqual([
    "check",
    "ci-budget",
    "integration",
    "select-observe",
  ]);
  for (const [, job] of behind) {
    expect(job.if).toMatch(/^(always\(\)|!cancelled\(\))/);
  }
});

test("integration refuses cancelled heavy jobs even after every domain passed", () => {
  // A pull request: the conformance suite is not planned and never runs.
  const passed = {
    PLAN: "success",
    TESTS: "true",
    DOCS_ONLY: "false",
    RESULT: "success",
    EVENT: "pull_request",
    ONLY: "all",
    E2E: "success",
    CONFORMANCE_PLAN: "false",
    CONFORMANCE: "skipped",
    QUICKSTART: "success",
    ALL_DOMAINS: integrationDomains(),
    DOMAINS: integrationDomains(),
  };
  expect(verdict("integration", passed)).toBe(0);
  for (const key of ["E2E", "QUICKSTART"]) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      expect(verdict("integration", { ...passed, [key]: result })).not.toBe(0);
    }
  }
  // An unplanned suite that ran anyway, or a plan a pull request cannot have.
  for (const result of ["success", "failure", "cancelled", ""]) {
    expect(verdict("integration", { ...passed, CONFORMANCE: result })).not.toBe(
      0,
    );
  }
  expect(
    verdict("integration", {
      ...passed,
      CONFORMANCE_PLAN: "true",
      CONFORMANCE: "success",
    }),
  ).not.toBe(0);
  // A release push and a manual run of everything must run and pass it.
  const release = {
    ...passed,
    EVENT: "push",
    CONFORMANCE_PLAN: "true",
    CONFORMANCE: "success",
  };
  expect(verdict("integration", release)).toBe(0);
  expect(
    verdict("integration", { ...release, EVENT: "workflow_dispatch" }),
  ).toBe(0);
  for (const event of ["push", "workflow_dispatch"]) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      expect(
        verdict("integration", {
          ...release,
          EVENT: event,
          CONFORMANCE: result,
        }),
      ).not.toBe(0);
    }
  }
  for (const plan of ["", "maybe"]) {
    expect(
      verdict("integration", { ...release, CONFORMANCE_PLAN: plan }),
    ).not.toBe(0);
  }
  // An ordinary main push plans none; a manual run of everything always does.
  expect(verdict("integration", { ...passed, EVENT: "push" })).toBe(0);
  expect(
    verdict("integration", { ...passed, EVENT: "workflow_dispatch" }),
  ).not.toBe(0);
  const manual = {
    ...passed,
    EVENT: "workflow_dispatch",
    ONLY: "integration",
    E2E: "skipped",
    CONFORMANCE: "skipped",
    QUICKSTART: "skipped",
  };
  expect(verdict("integration", manual)).toBe(0);
  for (const key of ["E2E", "CONFORMANCE", "QUICKSTART"]) {
    for (const result of ["failure", "cancelled", "success", ""]) {
      expect(verdict("integration", { ...manual, [key]: result })).not.toBe(0);
    }
  }
  expect(verdict("integration", { ...manual, EVENT: "pull_request" })).not.toBe(
    0,
  );
  expect(verdict("integration", { ...manual, ONLY: "all" })).not.toBe(0);
  expect(verdict("integration", { ...manual, RESULT: "failure" })).not.toBe(0);
  for (const key of ["EVENT", "ONLY"]) {
    expect(verdict("integration", { ...passed, [key]: "" })).not.toBe(0);
  }
  // The scenario and guide verdicts are the two gate jobs, which hold
  // those jobs' results to the plan.
  const env = workflow.jobs.integration?.steps.find(
    (s) => s.id === "verdict",
  )?.env;
  expect(env?.E2E).toBe(`\${{ needs.e2e-gate.result }}`);
  expect(env?.CONFORMANCE).toBe(`\${{ needs.conformance.result }}`);
  expect(env?.CONFORMANCE_PLAN).toBe(
    `\${{ needs.changes.outputs.conformance }}`,
  );
  expect(env?.QUICKSTART).toBe(`\${{ needs.quickstart-gate.result }}`);
  expect(env?.EVENT).toBe(`\${{ needs.changes.outputs.planned_as }}`);
  expect(env?.ONLY).toBe(`\${{ github.event.inputs.only || 'all' }}`);
});

test("e2e and quickstart start only with work, and the gate holds their results to the plan", () => {
  for (const [name, flag] of [["quickstart", "quickstart"]] as const) {
    const job = workflow.jobs[name];
    // One job per guide, side by side; the gate carries the required name.
    expect(job?.name).toBe(`${name} (\${{ matrix.guide }})`);
    expect(job?.needs).toEqual(["changes"]);
    expect(job?.if).toContain("needs.changes.outputs.conformance == 'true'");
    expect(job?.if).toContain(
      "(needs.changes.outputs.quickstart == 'true' || github.event.inputs.only == 'quickstart')",
    );
    // A manual run of the job alone always starts it, and fails on a plan
    // that failed or left it nothing to do.
    const manual = job?.steps[0];
    expect(manual?.name).toBe("Plan of a manual run");
    expect(manual?.if).toBe(`github.event.inputs.only == '${name}'`);
    expect(manual?.env?.QUICKSTART).toBe(
      `\${{ needs.changes.outputs.${flag} }}`,
    );
    const plan = (env: Record<string, string>) =>
      Bun.spawnSync(["bash", "-e", "-c", manual?.run ?? "exit 9"], {
        env: { PATH: Bun.env.PATH ?? "", ...env },
      }).exitCode;
    expect(plan({ PLAN: "success", QUICKSTART: "true" })).toBe(0);
    for (const state of ["failure", "cancelled", "skipped", ""]) {
      expect(plan({ PLAN: state, QUICKSTART: "true" })).not.toBe(0);
    }
    for (const value of ["false", ""]) {
      expect(plan({ PLAN: "success", QUICKSTART: value })).not.toBe(0);
    }
    const gate = workflow.jobs[`${name}-gate`];
    expect(gate?.needs).toEqual(["changes", name]);
    expect(gate?.steps.find((s) => s.id === "verdict")?.if).toBe(
      "!cancelled()",
    );
  }
  expect(workflow.jobs["e2e-gate"]?.needs).toEqual(["changes", "e2e"]);
  expect(
    workflow.jobs["e2e-gate"]?.steps.find((s) => s.id === "verdict")?.if,
  ).toBe("!cancelled()");
  const e2e = (env: Record<string, string>) =>
    verdict("e2e-gate", {
      PLAN: "success",
      EVENT: "push",
      CONFORMANCE_PLAN: "true",
      ...env,
    });
  // A release push, nightly or manual run: the gate follows
  // the scenario.
  for (const EVENT of ["push", "workflow_dispatch"]) {
    expect(
      e2e({ EVENT, PRODUCT: "true", DOCS_ONLY: "false", SCENARIO: "success" }),
    ).toBe(0);
    expect(
      e2e({ EVENT, PRODUCT: "false", DOCS_ONLY: "true", SCENARIO: "skipped" }),
    ).toBe(0);
    for (const state of ["failure", "cancelled", "skipped", ""]) {
      expect(
        e2e({ EVENT, PRODUCT: "true", DOCS_ONLY: "false", SCENARIO: state }),
      ).not.toBe(0);
      // A plan that never came: the job skipped with it.
      expect(
        e2e({
          EVENT,
          PLAN: state,
          PRODUCT: "false",
          DOCS_ONLY: "true",
          SCENARIO: "skipped",
        }),
      ).not.toBe(0);
    }
    expect(
      e2e({ EVENT, PRODUCT: "false", DOCS_ONLY: "false", SCENARIO: "skipped" }),
    ).not.toBe(0);
    expect(
      e2e({ EVENT, PRODUCT: "false", DOCS_ONLY: "true", SCENARIO: "success" }),
    ).not.toBe(0);
    expect(
      e2e({ EVENT, PRODUCT: "", DOCS_ONLY: "true", SCENARIO: "skipped" }),
    ).not.toBe(0);
  }
  // No pull request runs the scenario: there the gate passes on its skip,
  // whatever the plan, and on nothing else.
  for (const PRODUCT of ["true", "false"]) {
    const pr = {
      EVENT: "pull_request",
      CONFORMANCE_PLAN: "false",
      PRODUCT,
      DOCS_ONLY: "false",
    };
    expect(e2e({ ...pr, SCENARIO: "skipped" })).toBe(0);
    for (const SCENARIO of ["success", "failure", "cancelled", ""]) {
      expect(e2e({ ...pr, SCENARIO })).not.toBe(0);
    }
    expect(e2e({ ...pr, PLAN: "failure", SCENARIO: "skipped" })).not.toBe(0);
  }
  expect(
    e2e({
      EVENT: "",
      PRODUCT: "true",
      DOCS_ONLY: "false",
      SCENARIO: "skipped",
    }),
  ).not.toBe(0);
  const e2eJob = workflow.jobs.e2e;
  expect(e2eJob?.if).toContain("needs.changes.outputs.conformance == 'true'");

  const guides = (env: Record<string, string>) =>
    verdict("quickstart-gate", {
      PLAN: "success",
      EVENT: "push",
      CONFORMANCE_PLAN: "true",
      ...env,
    });
  for (const QUICKSTART of ["true", "false"]) {
    const pr = {
      EVENT: "pull_request",
      CONFORMANCE_PLAN: "false",
      QUICKSTART,
      DOCS_ONLY: "false",
    };
    expect(guides({ ...pr, GUIDES: "skipped" })).toBe(0);
    for (const GUIDES of ["success", "failure", "cancelled", ""]) {
      expect(guides({ ...pr, GUIDES })).not.toBe(0);
    }
    expect(guides({ ...pr, PLAN: "failure", GUIDES: "skipped" })).not.toBe(0);
  }
  for (const state of ["failure", "cancelled", "skipped", ""]) {
    expect(
      guides({
        EVENT: "workflow_dispatch",
        QUICKSTART: "true",
        DOCS_ONLY: "false",
        GUIDES: state,
      }),
    ).not.toBe(0);
  }
  for (const docs of ["true", "false"]) {
    expect(
      guides({ QUICKSTART: "true", DOCS_ONLY: docs, GUIDES: "success" }),
    ).toBe(0);
    // Only the guide plan may be off outside a prose PR: a leaf-app change
    // reaches neither the images nor the guides.
    expect(
      guides({ QUICKSTART: "false", DOCS_ONLY: docs, GUIDES: "skipped" }),
    ).toBe(0);
    expect(
      guides({ QUICKSTART: "false", DOCS_ONLY: docs, GUIDES: "success" }),
    ).not.toBe(0);
    for (const state of ["failure", "cancelled", "skipped", ""]) {
      expect(
        guides({ QUICKSTART: "true", DOCS_ONLY: docs, GUIDES: state }),
      ).not.toBe(0);
      expect(
        guides({
          PLAN: state,
          QUICKSTART: "false",
          DOCS_ONLY: docs,
          GUIDES: "skipped",
        }),
      ).not.toBe(0);
    }
  }
  expect(
    guides({ QUICKSTART: "", DOCS_ONLY: "true", GUIDES: "skipped" }),
  ).not.toBe(0);

  const env = (job: string) =>
    workflow.jobs[job]?.steps.find((s) => s.id === "verdict")?.env;
  expect(env("e2e-gate")?.SCENARIO).toBe(`\${{ needs.e2e.result }}`);
  expect(env("quickstart-gate")?.GUIDES).toBe(
    `\${{ needs.quickstart.result }}`,
  );
  for (const gate of ["e2e-gate", "quickstart-gate"]) {
    expect(env(gate)?.EVENT).toBe(`\${{ needs.changes.outputs.planned_as }}`);
  }
});

test("the required e2e and quickstart names are gate jobs of this workflow, never check runs it creates", () => {
  // A check run created through the API joins the oldest check suite of the
  // commit, whichever workflow owns it. Once that workflow runs again on the
  // commit the merge gate no longer counts the check, and the pull request
  // stays blocked with every required name green. A job reports in the suite
  // of its own run.
  const source = readFileSync(
    join(import.meta.dir, "../.github/workflows/ci.yml"),
    "utf8",
  );
  expect(source).not.toContain("check-runs");
  for (const job of Object.values(workflow.jobs)) {
    expect(job.permissions?.checks).toBeUndefined();
  }
  // A manual run of e2e or quickstart alone reports through the gate too: a
  // shard or guide under the required name could cover another's failure.
  for (const [name, all] of [
    [
      "e2e",
      `contains(fromJSON('["all","e2e"]'), github.event.inputs.only || 'all')`,
    ],
    [
      "quickstart",
      `contains(fromJSON('["all","quickstart"]'), github.event.inputs.only || 'all')`,
    ],
  ] as const) {
    const gate = workflow.jobs[`${name}-gate`];
    // It runs whenever it carries the name: a skipped check of a required
    // name passes. Skipped under another `only`, GitHub names the check by
    // this expression (unevaluated, or its other branch), not by the name.
    expect(gate?.name).toBe(`\${{ ${all} && '${name}' || '${name} (gate)' }}`);
    expect(gate?.if).toBe(`always() && ${all}`);
    expect(gate?.steps.map((s) => s.id)).toEqual(["verdict", "cancelled"]);
    expect(JSON.stringify(gate)).not.toContain("continue-on-error");
  }
  // Outside the gates no job carries those names, so a skipped one cannot
  // stand in.
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (id === "e2e-gate" || id === "quickstart-gate") continue;
    expect(["e2e", "quickstart"]).not.toContain(job.name ?? id);
  }
  expect(workflow.jobs.integration?.steps.map((s) => s.id)).toEqual([
    "verdict",
    "heavy-results",
    "cancelled",
  ]);
});

test("docs/ci/checks.md names each required check by the one job that reports it", () => {
  const root = join(import.meta.dir, "..");
  const dir = join(root, ".github/workflows");
  const reporters = readdirSync(dir).flatMap((file) => {
    const { on, jobs } = Bun.YAML.parse(
      readFileSync(join(dir, file), "utf8"),
    ) as {
      on: string | string[] | Record<string, unknown>;
      jobs: Record<string, Job>;
    };
    const events =
      typeof on === "string" ? [on] : Array.isArray(on) ? on : Object.keys(on);
    if (!events.includes("pull_request")) return [];
    return Object.entries(jobs).map(([id, job]) => {
      // The name a pull request sees: `only` is a dispatch input, unset there.
      const [, only, value, chosen, other] =
        /^\$\{\{ (github\.event\.inputs\.only|\(github\.event\.inputs\.only \|\| 'all'\)) == '([^']*)' && '([^']*)' \|\| '([^']*)' \}\}$/.exec(
          job.name ?? "",
        ) ?? [];
      const unset = only === "github.event.inputs.only" ? "" : "all";
      // A gate's `contains(list, only || 'all') && 'name' || '... (gate)'`:
      // true for a pull request, where `only` is unset.
      const gate =
        /^\$\{\{ contains\(fromJSON\('\[[^\]]*"all"[^\]]*\]'\), github\.event\.inputs\.only \|\| 'all'\) && '([^']*)' \|\| '[^']*' \}\}$/.exec(
          job.name ?? "",
        );
      const name = gate
        ? (gate[1] ?? id)
        : only
          ? unset === value
            ? chosen
            : other
          : (job.name ?? id);
      // An expression this test does not evaluate may still pick any string
      // it quotes (images.yml's build). One taken from a matrix is not seen.
      const quoted =
        only || gate
          ? []
          : [...(job.name ?? "").matchAll(/'([^']*)'/g)].map(
              ([, text]) => text,
            );
      return { file, id, name, quoted };
    });
  });
  const section =
    readFileSync(join(root, "docs/ci/checks.md"), "utf8")
      .split(/^## 필수 check$/m)[1]
      ?.split(/^### /m)[0] ?? "";
  const rows = [
    ...section.matchAll(/^\| `([^`]+)` \| `([^`]+)` · `([^`]+)` \|/gm),
  ].map(([, name, file, id]) => ({ file, id, name, quoted: [] }));
  // The ruleset's names (the document gives the command that compares them).
  expect(rows.map((row) => row.name).sort()).toEqual([
    "check",
    "e2e",
    "gitleaks",
    "integration",
    "quickstart",
    "supply-chain",
  ]);
  for (const row of rows) {
    // A second job of the name could report it skipped, and a skipped required
    // check passes.
    expect(
      reporters.filter(
        (job) => job.name === row.name || job.quoted.includes(row.name),
      ),
    ).toEqual([row]);
  }
});

test("a documentation-only pull request still gets a result from every required check", () => {
  const root = join(import.meta.dir, "..");
  const section =
    readFileSync(join(root, "docs/ci/checks.md"), "utf8")
      .split(/^## 필수 check$/m)[1]
      ?.split(/^### /m)[0] ?? "";
  const rows = [
    ...section.matchAll(/^\| `([^`]+)` \| `([^`]+)` · `([^`]+)` \|/gm),
  ].map(([, name, file, id]) => ({ name, file: file ?? "", id: id ?? "" }));
  expect(rows).toHaveLength(6);
  for (const row of rows) {
    const { on, jobs } = Bun.YAML.parse(
      readFileSync(join(root, ".github/workflows", row.file), "utf8"),
    ) as { on: unknown; jobs: Record<string, Job> };
    // A path filter on the trigger leaves a required check pending forever.
    const events =
      typeof on === "string"
        ? [on]
        : Array.isArray(on)
          ? on
          : Object.keys((on as Record<string, unknown>) ?? {});
    expect(events).toContain("pull_request");
    const trigger =
      typeof on === "object" && on !== null && !Array.isArray(on)
        ? (on as Record<string, unknown>).pull_request
        : null;
    const filters = (trigger as Record<string, unknown> | null) ?? {};
    for (const key of ["paths", "paths-ignore", "branches-ignore"]) {
      expect(Object.keys(filters)).not.toContain(key);
    }
    // A branch or type filter must still let an open pull request into main run.
    // A negated pattern after it could take main out again.
    if (filters.branches !== undefined) {
      expect([filters.branches].flat()).toContain("main");
      for (const branch of [filters.branches].flat())
        expect(String(branch).startsWith("!")).toBe(false);
    }
    if (filters.types !== undefined)
      expect([filters.types].flat()).toEqual(
        expect.arrayContaining(["opened", "synchronize", "reopened"]),
      );
    // The reporter runs whatever the plan selects: no condition, or one that
    // starts with always() so a skipped need does not skip it with it.
    const job = jobs[row.id];
    expect(job).toBeDefined();
    // always() alone, or always() and an `only` choice that holds when a
    // pull request leaves `only` unset.
    if (job?.if !== undefined || [job?.needs ?? []].flat().length > 0) {
      expect(String(job?.if ?? "")).toMatch(
        /^always\(\)( && (contains\(fromJSON\('\[[^\]]*"all"[^\]]*\]'\), github\.event\.inputs\.only \|\| 'all'\)|\(github\.event\.inputs\.only \|\| 'all'\) == 'all'))?$/,
      );
    }
  }
});

test("main-push-run.yml can read the annotation that tells a job timeout", () => {
  // check-agent-sdk-compat-job.sh: without it every lookup fails and counts
  // as a timeout, so no cancelled job would read as superseded.
  const { permissions } = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/workflows/main-push-run.yml"),
      "utf8",
    ),
  ) as { permissions: Record<string, string> };
  expect(permissions.checks).toBe("read");
});

test("every workflow that keeps an issue tells it a pass as well as a failure", () => {
  const directory = join(import.meta.dir, "../.github/workflows");
  const calls = readdirSync(directory).flatMap((file) => {
    const text = readFileSync(join(directory, file), "utf8");
    return [...text.matchAll(/^(?!\s*#).*upsert-ci-issue\.sh (\S+)/gm)].map(
      ([, result]) => `${file} ${result}`,
    );
  });
  expect(calls.sort()).toEqual([
    'ci.yml "$HARNESS"',
    'd2-gate.yml "$RESULT"',
    'daily-suites.yml "$RESULT"',
    'images.yml "$RESULT"',
    'install-rehearsal.yml "$result"',
    'k8s-istio.yml "$RESULT"',
    'k8s-replicas.yml "$result"',
    'k8s-upgrade.yml "$RESULT"',
    'keycloak-login.yml "$RESULT"',
    'litellm-price-drift.yml "$RESULT"',
    // Failures its own check found; ci.yml's job tells the passes.
    "main-push-run.yml failed",
    "main-push-run.yml failed",
    "main-push-run.yml passed",
    'package-advisories.yml "$RESULT"',
  ]);
});

test("a push run of CI or Images on main brings its issue up to date", () => {
  const { on, permissions, jobs } = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/workflows/main-failure.yml"),
      "utf8",
    ),
  ) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    concurrency?: unknown;
    jobs: Record<string, Job>;
  };
  // The names are those of ci.yml and images.yml: a renamed workflow would
  // stop being watched without a word.
  const name = (file: string) =>
    (
      Bun.YAML.parse(
        readFileSync(
          join(import.meta.dir, "../.github/workflows", file),
          "utf8",
        ),
      ) as { name: string }
    ).name;
  expect(on).toEqual({
    workflow_run: {
      workflows: [
        "ci.yml",
        "images.yml",
        "k8s-netpol.yml",
        "property-daily.yml",
        "worker-compat.yml",
        "package-retention.yml",
        "main-push-run.yml",
      ].map(name),
      types: ["completed"],
      branches: ["main"],
    },
    schedule: [{ cron: "47 */4 * * *" }],
    workflow_dispatch: null,
  });
  expect(permissions).toEqual({ contents: "read" });
  expect(Object.keys(jobs)).toEqual(["report", "daily-suites"]);
  const report = jobs.report;
  // A green run clears what failed before. A cancelled push run counts too: a
  // job may have failed before it was cancelled.
  expect(report?.if).toBe(
    `(github.event.workflow_run.event == 'push'\n  || (github.event.workflow_run.event == 'schedule'\n    && contains(fromJSON('["K8s NetworkPolicy","property daily","Worker compatibility","Package retention (dry run)","main push run"]'), github.event.workflow_run.name)))\n&& contains(fromJSON('["success","failure","timed_out","startup_failure","cancelled"]'), github.event.workflow_run.conclusion)`,
  );
  // checks: a job timeout ends `cancelled`, and only its check run's
  // annotation tells; without the scope every lookup fails and counts as one.
  expect(report?.permissions).toEqual({
    actions: "read",
    checks: "read",
    contents: "read",
    issues: "write",
    "pull-requests": "read",
  });
  const step = report?.steps.at(-1);
  // The run id reaches the shell through the environment, never the script text.
  expect(step?.env?.RUN_ID).toBe("${{ github.event.workflow_run.id }}");
  // The attempt that failed: read by id alone, a rerun may already be green.
  expect(step?.env?.RUN_ATTEMPT).toBe(
    "${{ github.event.workflow_run.run_attempt }}",
  );
  expect(step?.run).toBe(
    '.github/scripts/main-run-issue.sh "$RUN_ID" "$RUN_ATTEMPT"',
  );

  // The end of a run GITHUB_TOKEN started fires no workflow_run, so the daily
  // suite runs are read on the clock.
  const daily = jobs["daily-suites"];
  expect(daily?.if).toBe("github.event_name != 'workflow_run'");
  expect(daily?.permissions).toEqual(report?.permissions ?? {});
  expect(daily?.steps.at(-1)?.run).toBe(
    ".github/scripts/daily-suite-failures.sh",
  );
});

describe("the daily suite runs", () => {
  const file = join(import.meta.dir, "../.github/workflows/daily-suites.yml");
  const daily = Bun.YAML.parse(readFileSync(file, "utf8")) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    concurrency: unknown;
    jobs: Record<string, Job>;
  };
  const dispatch = daily.jobs.dispatch;
  const step = dispatch?.steps.at(-1);

  test("runs once a day and by hand, with only the permission it uses", () => {
    expect(daily.on).toEqual({
      schedule: [{ cron: "53 21 * * *" }],
      workflow_dispatch: null,
    });
    expect(daily.permissions).toEqual({});
    expect(daily.concurrency).toEqual({
      group: "daily-suites",
      "cancel-in-progress": false,
    });
    expect(Object.keys(daily.jobs)).toEqual(["dispatch", "report"]);
    expect(dispatch?.permissions).toEqual({
      actions: "write",
      contents: "read",
    });
    // A dispatch that failed leaves no CI run to report, so this job does.
    const report = daily.jobs.report;
    expect(report?.needs).toBe("dispatch");
    expect(report?.if).toBe("always() && github.ref == 'refs/heads/main'");
    expect(report?.permissions).toEqual({ contents: "read", issues: "write" });
    expect(report?.steps.at(-1)?.run).not.toContain("${{");
    expect(report?.steps.at(-1)?.run).toContain(
      'upsert-ci-issue.sh "$RESULT" ci-conformance-daily-failure \\\n  "CI: a daily suite failed on main" body.md "daily suites: dispatch"',
    );
    expect(readFileSync(file, "utf8")).not.toMatch(
      /packages:|id-token:|docker login|ghcr\.io/,
    );
    expect(dispatch?.steps[0]?.with?.["persist-credentials"]).toBe(false);
  });

  test("is no required check: the manual conformance run starts no gate", () => {
    const required = [
      "check",
      "integration",
      "e2e",
      "quickstart",
      "supply-chain",
      "gitleaks",
    ];
    const names = Object.entries(workflow.jobs).map(
      ([id, job]) => job.name ?? id,
    );
    for (const [id, job] of Object.entries(daily.jobs)) {
      expect(required).not.toContain(job.name ?? id);
    }
    // ci.yml's jobs that carry the required names run for `only` values that
    // never include conformance: their whole conditions, so a clause added
    // beside the list cannot start one.
    const only = (list: string) =>
      `always() && contains(fromJSON('${list}'), github.event.inputs.only || 'all')`;
    expect(
      Object.fromEntries(
        ["check", "integration", "e2e-gate", "quickstart-gate"].map((id) => [
          id,
          workflow.jobs[id]?.if,
        ]),
      ),
    ).toEqual({
      check: only('["all","check"]'),
      integration: only('["all","integration"]'),
      "e2e-gate": only('["all","e2e"]'),
      "quickstart-gate": only('["all","quickstart"]'),
    });
    expect(names).toContain(`conformance (\${{ matrix.engine }})`);
  });

  // The step against a fake `gh` whose ci.yml runs come from a file; a
  // dispatch whose `only` is listed in `refuse` fails.
  type Row = {
    name: string;
    conclusion: string;
    steps?: { name: string; conclusion: string }[];
  };
  function dispatchWith(
    runs: unknown,
    jobs: Row[],
    fail = false,
    refuse: string[] = [],
  ) {
    const dir = mkdtempSync(join(tmpdir(), "daily-suites-"));
    try {
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "runs.json"), JSON.stringify(runs));
      writeFileSync(join(dir, "jobs.json"), JSON.stringify({ jobs }));
      writeFileSync(
        join(dir, "refuse"),
        refuse.map((o) => `only=${o}\n`).join(""),
      );
      writeFileSync(
        join(dir, "bin/gh"),
        `#!/usr/bin/env bash
echo "$*" >>"$FAKE/calls"
if [ "$1" = workflow ]; then
  for arg in "$@"; do grep -qxF -- "$arg" "$FAKE/refuse" && exit 1; done
  exit 0
fi
shift
q=.
while [ $# -gt 0 ]; do
  case "$1" in --paginate) ;; --jq) q=$2; shift ;; *) path=$1 ;; esac
  shift
done
case "$path" in
  */commits/main) echo '{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}' | jq -r "$q" ;;
  */workflows/ci.yml/runs*) [ -e "$FAKE/fail" ] && exit 1; jq -r "$q" "$FAKE/runs.json" ;;
  */jobs*) jq -r "$q" "$FAKE/jobs.json" ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o755 },
      );
      if (fail) writeFileSync(join(dir, "fail"), "");
      const run = Bun.spawnSync(["bash", "-e", "-c", step?.run ?? "exit 9"], {
        cwd: join(import.meta.dir, ".."),
        env: {
          ...Bun.env,
          PATH: `${dir}/bin:${Bun.env.PATH}`,
          FAKE: dir,
          GH_REPO: "o/r",
          GH_TOKEN: "x",
        },
      });
      let calls = "";
      try {
        calls = readFileSync(join(dir, "calls"), "utf8");
      } catch {}
      return { code: run.exitCode, out: run.stdout.toString(), calls };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const suites = [
    "conformance",
    "k8s-smoke",
    "e2e",
    "quickstart",
    "workspace-quota",
    "compose-scenes",
    "otel-ingest",
    "web-e2e",
    "web-snapshots",
    "test-ops",
  ];
  const started = (only: string) =>
    `workflow run ci.yml --ref main -f only=${only} -f allow_parallel=true`;
  const run = { id: 5, head_sha: "a".repeat(40), event: "workflow_dispatch" };
  const passed = (name: string, step: string): Row => ({
    name,
    conclusion: "success",
    steps: [{ name: step, conclusion: "success" }],
  });
  const rows: Record<string, Row[]> = {
    conformance: [
      { name: "conformance (claude_agent_sdk)", conclusion: "success" },
    ],
    e2e: [1, 2, 3].map((n) =>
      passed(`e2e (scenario ${n}/3)`, "Alpha path against the compose stack"),
    ),
    quickstart: [
      "docs/quickstart.md",
      "getting-started/quickstart.mdx",
      "reference/api-guide.mdx",
    ].map((g) => passed(`quickstart (${g})`, g)),
    "workspace-quota": [
      passed(
        "workspace-quota",
        "Workspace suite against a quota-capable daemon",
      ),
    ],
    "k8s-smoke": ["k8s-smoke", "k8s-smoke-levels"].map((name) =>
      passed(name, "deploy/kind/smoke.sh"),
    ),
    "compose-scenes": [
      passed("compose-scenes", "Scenes against the compose stack"),
    ],
    "otel-ingest": [
      passed("otel-ingest", "Trace ingest against the compose stack"),
    ],
    "web-e2e": ["phone", "steady", "settings"].map((part) =>
      passed(`web-e2e (${part})`, "Scenes in the browser"),
    ),
    "web-snapshots": [passed("web-snapshots", "Screens against the baseline")],
    "test-ops": [
      passed(
        "test-ops",
        "Installation scripts against PostgreSQL and LocalStack",
      ),
    ],
  };
  const all = suites.flatMap((s) => rows[s] ?? []);

  test("starts each suite's manual ci.yml run on main when the head has not passed it", () => {
    const r = dispatchWith({ workflow_runs: [] }, []);
    expect(r.code).toBe(0);
    for (const only of suites) expect(r.calls).toContain(started(only));
    expect(r.out).not.toContain("::error::");
  });

  test("does not run a suite again where the head passed it", () => {
    const r = dispatchWith({ workflow_runs: [run] }, all);
    expect(r.code).toBe(0);
    expect(r.calls).not.toContain("workflow run");
    expect(r.out).toContain("conformance: passed in ci.yml run 5");
    expect(r.out).toContain("workspace-quota: passed in ci.yml run 5");
    expect(r.out).toContain("web-snapshots: passed in ci.yml run 5");
    expect(r.out).toContain("k8s-smoke: passed in ci.yml run 5");
    const some = dispatchWith({ workflow_runs: [run] }, [
      ...(rows.conformance ?? []),
      ...(rows.quickstart ?? []),
    ]);
    expect(some.code).toBe(0);
    expect(some.calls).not.toContain(started("conformance"));
    expect(some.calls).not.toContain(started("quickstart"));
    expect(some.calls).toContain(started("e2e"));
    expect(some.calls).toContain(started("workspace-quota"));
  });

  test("a job missing, or a lookup that fails, runs it", () => {
    // An ordinary main push runs k8s-smoke without its levels.
    expect(
      dispatchWith(
        { workflow_runs: [run] },
        all.filter(({ name }) => name !== "k8s-smoke-levels"),
      ).calls,
    ).toContain(started("k8s-smoke"));
    expect(
      dispatchWith({ workflow_runs: [run] }, all.slice(0, -1)).calls,
    ).toContain(started("test-ops"));
    const lookup = dispatchWith({ workflow_runs: [run] }, all, true);
    for (const only of suites) expect(lookup.calls).toContain(started(only));
  });

  test("a refused dispatch still starts the others, then fails the job", () => {
    const r = dispatchWith({ workflow_runs: [] }, [], false, ["e2e"]);
    expect(r.code).toBe(1);
    for (const only of suites) expect(r.calls).toContain(started(only));
    expect(r.out).toContain("::error::could not start ci.yml for: e2e");
  });
});

test("every e2e shard runs, and the required e2e check waits for all of them", () => {
  const job = workflow.jobs.e2e;
  expect(job?.name).toBe(`e2e (scenario \${{ matrix.shard }}/3)`);
  expect(job?.strategy as unknown).toEqual({
    "fail-fast": false,
    matrix: { shard: [1, 2, 3] },
  });
  expect(job?.if).toBe(
    `!cancelled() && (needs.changes.outputs.planned_as == 'workflow_dispatch' || needs.changes.outputs.conformance == 'true') && needs.changes.outputs.product == 'true' && contains(fromJSON('["all","e2e"]'), github.event.inputs.only || 'all')`,
  );
  expect(job?.steps.find((s) => s.id === "scenario")?.run).toBe(
    `tests/e2e/run.sh --shard \${{ matrix.shard }}`,
  );
  // One record per shard: a shared artifact name fails the second upload.
  expect(
    job?.steps.find((s) => s.uses?.startsWith("actions/upload-artifact"))?.with
      ?.name,
  ).toBe(`e2e-record-\${{ matrix.shard }}`);
  // The gate reads the matrix's one result, which is success only when every
  // shard's is; its verdict rejects the others (see below).
  expect(workflow.jobs["e2e-gate"]?.needs).toEqual(["changes", "e2e"]);
});

// docs-checks is a matrix: its one result is success only when every slice's is.
test("check passes a planned docs-checks only on success", () => {
  expect(workflow.jobs.check?.needs).toContain("docs-checks");
  expect(
    workflow.jobs.check?.steps.find((step) => step.id === "verdict")?.env?.DOCS,
  ).toBe("${{ needs.docs-checks.result }}");
  const shared = {
    PLAN: "success",
    STATIC: "success",
    TYPECHECK: "success",
    BASELINE: "success",
    ORDER: "success",
    EVENT: "pull_request",
    DOMAINS: "[]",
  };
  const docsOnly = {
    ...shared,
    TESTS: "false",
    DOCS_ONLY: "true",
    RESULT: "skipped",
  };
  const pages = {
    ...shared,
    DOMAINS: '["db"]',
    TESTS: "true",
    DOCS_ONLY: "false",
    DOCS_PAGES: "true",
    RESULT: "success",
  };
  for (const env of [docsOnly, pages]) {
    expect(verdict("check", { ...env, DOCS: "success" })).toBe(0);
    for (const DOCS of ["failure", "cancelled", "skipped", ""]) {
      expect(verdict("check", { ...env, DOCS })).not.toBe(0);
    }
  }
});

test("a reused PR run passes the required gates only with its URL", () => {
  const reused = "https://github.com/o/r/actions/runs/1";
  const check = {
    PLAN: "success",
    STATIC: "success",
    TYPECHECK: "success",
    BASELINE: "skipped",
    ORDER: "success",
    EVENT: "push",
    RESULT: "skipped",
    DOCS: "skipped",
    TESTS: "false",
    DOCS_ONLY: "false",
  };
  expect(verdict("check", { ...check, REUSED: reused }, "verdict")).toBe(0);
  expect(verdict("check", { ...check, REUSED: "" }, "verdict")).not.toBe(0);
  // The unit parts the PR run lacked ran on the push: they must have passed.
  const lacked = { ...check, REUSED: reused };
  expect(verdict("check", { ...lacked, RESULT: "success" })).toBe(0);
  for (const result of ["failure", "cancelled"]) {
    expect(verdict("check", { ...lacked, RESULT: result })).not.toBe(0);
  }
  expect(
    verdict("check", { ...check, RESULT: "success", REUSED: "" }),
  ).not.toBe(0);
  expect(
    verdict(
      "check",
      { ...check, RESULT: "success", TESTS: "true", REUSED: reused },
      "verdict",
    ),
  ).not.toBe(0);
  const integration = {
    PLAN: "success",
    RESULT: "skipped",
    E2E: "success",
    CONFORMANCE_PLAN: "false",
    CONFORMANCE: "skipped",
    QUICKSTART: "success",
    EVENT: "push",
    ONLY: "all",
    TESTS: "false",
    DOCS_ONLY: "false",
  };
  expect(
    verdict("integration", { ...integration, REUSED: reused }, "verdict"),
  ).toBe(0);
  expect(
    verdict("integration", { ...integration, REUSED: "" }, "verdict"),
  ).not.toBe(0);
  // The push skips its own static job only on reuse; a failed one never passes.
  const unreused = { ...check, STATIC: "skipped", TYPECHECK: "skipped" };
  expect(verdict("check", { ...unreused, REUSED: reused })).toBe(0);
  expect(verdict("check", { ...unreused, REUSED: "" })).not.toBe(0);
  // Reuse never stands in for the ratchet: a push only passes its skip.
  for (const state of ["success", "failure", "cancelled", ""]) {
    expect(
      verdict("check", { ...unreused, BASELINE: state, REUSED: reused }),
    ).not.toBe(0);
  }
  // Nor for the order the migrations came into main, which no tree tells.
  for (const state of ["skipped", "failure", "cancelled", ""]) {
    expect(
      verdict("check", { ...unreused, ORDER: state, REUSED: reused }),
    ).not.toBe(0);
  }
  for (const state of ["failure", "cancelled", ""]) {
    expect(
      verdict("check", { ...check, STATIC: state, REUSED: reused }),
    ).not.toBe(0);
    expect(
      verdict("check", { ...check, TYPECHECK: state, REUSED: reused }),
    ).not.toBe(0);
  }
  // One of the two skipped and the other run is no reuse.
  for (const key of ["STATIC", "TYPECHECK"])
    expect(
      verdict("check", { ...check, [key]: "skipped", REUSED: reused }),
    ).not.toBe(0);
  // conformance is planned apart from reuse (see the conformance plan test).
  // A normal push defers e2e even with product inputs; a release push must pass it.
  const final = {
    PLAN: "success",
    EVENT: "push",
    PRODUCT: "true",
    DOCS_ONLY: "false",
    CONFORMANCE_PLAN: "true",
    REUSED: reused,
  };
  expect(verdict("e2e-gate", { ...final, SCENARIO: "success" })).toBe(0);
  const deferred = { ...final, CONFORMANCE_PLAN: "false" };
  expect(verdict("e2e-gate", { ...deferred, SCENARIO: "skipped" })).toBe(0);
  expect(verdict("e2e-gate", { ...deferred, SCENARIO: "success" })).not.toBe(0);
  expect(
    verdict("quickstart-gate", {
      ...deferred,
      GUIDES: "skipped",
      QUICKSTART: "true",
    }),
  ).toBe(0);
  expect(
    verdict("quickstart-gate", {
      ...deferred,
      GUIDES: "failure",
      QUICKSTART: "true",
    }),
  ).not.toBe(0);
  for (const SCENARIO of ["skipped", "failure", "cancelled"]) {
    expect(verdict("e2e-gate", { ...final, SCENARIO })).not.toBe(0);
  }
  expect(
    verdict("e2e-gate", { ...final, PRODUCT: "false", SCENARIO: "skipped" }),
  ).not.toBe(0);
  // The non-blocking probe has no PR run to reuse, so it still runs, also
  // for the changes of push runs ci.yml's main group cancelled.
  expect(workflow.jobs["agent-sdk-compat"]?.if).toContain(
    "(needs.changes.outputs.product == 'true' || needs.changes.outputs.reused != '')",
  );
  expect(workflow.jobs["agent-sdk-compat"]?.if).toContain(
    "|| needs.changes.outputs.dropped != '')",
  );
});

test("the conformance suite runs on a release push or a manual run, never on a pull request", () => {
  const changes = workflow.jobs.changes;
  expect(changes?.outputs?.conformance).toBe(
    `\${{ steps.conformance.outputs.run }}`,
  );
  const job = workflow.jobs.conformance;
  expect(job?.needs).toEqual(["changes"]);
  expect(job?.if).toContain("needs.changes.outputs.conformance == 'true'");
  const command = changes?.steps.find((s) => s.id === "conformance")?.run;
  if (!command) throw new Error("no conformance plan step");
  // detect, stood in for: what it prints and how it exits. It must not write
  // its own `tag=` into this step's outputs.
  const plan = (env: Record<string, string>, detect = "exit 9") => {
    const dir = mkdtempSync(join(tmpdir(), "conformance-plan-"));
    try {
      mkdirSync(join(dir, ".github/scripts"), { recursive: true });
      writeFileSync(
        join(dir, ".github/scripts/release-auto.sh"),
        `echo "tag=from-detect" >>"$GITHUB_OUTPUT"\n${detect}\n`,
      );
      const output = join(dir, "output");
      writeFileSync(output, "");
      const run = Bun.spawnSync(["bash", "-e", "-c", command], {
        cwd: dir,
        env: { PATH: Bun.env.PATH ?? "", GITHUB_OUTPUT: output, ...env },
      });
      expect(run.exitCode).toBe(0);
      return readFileSync(output, "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  expect(plan({ EVENT: "pull_request", ONLY: "all" })).toBe("run=false\n");
  expect(plan({ EVENT: "workflow_dispatch", ONLY: "all" })).toBe("run=true\n");
  expect(plan({ EVENT: "workflow_dispatch", ONLY: "conformance" })).toBe(
    "run=true\n",
  );
  expect(plan({ EVENT: "workflow_dispatch", ONLY: "integration" })).toBe(
    "run=false\n",
  );
  const push = { EVENT: "push", ONLY: "all" };
  expect(plan(push, 'echo "release tag: none"')).toBe("run=false\n");
  expect(plan(push, 'echo "release tag: v1.2.3"')).toBe("run=true\n");
  // A push detect cannot read is treated as a release.
  expect(plan(push, "exit 1")).toBe("run=true\n");
});

test("an integration domain no changed path reaches starts no job", () => {
  const job = workflow.jobs["integration-domain"];
  expect(job?.strategy?.matrix.include).toBe(
    "${{ fromJSON(needs.changes.outputs.integration_matrix) }}",
  );
  expect(JSON.stringify(job?.steps)).not.toContain("steps.gate");
  const changes = workflow.jobs.changes;
  expect(changes?.outputs?.integration_matrix).toBe(
    "${{ steps.domains.outputs.matrix }}",
  );
  // The bun and the dependencies the plan and the planners need, before the
  // plan selects a pull request's domains, on every run. A failed install
  // leaves the selection to the declared rules, so it fails no plan.
  const steps = changes?.steps ?? [];
  const setupAt = steps.findIndex(
    (s) => s.uses === "./.github/actions/bun-setup",
  );
  expect(steps[setupAt]?.if).toBeUndefined();
  const planAt = steps.findIndex((s) => s.id === "plan");
  expect(setupAt).toBe(planAt - 2);
  const install = steps[planAt - 1] as Step & {
    "continue-on-error"?: boolean;
  };
  expect(install?.run).toBe("scripts/bun-install.sh --frozen-lockfile");
  expect(install?.if).toBeUndefined();
  expect(install?.["continue-on-error"]).toBe(true);
  expect(changes?.steps.find((s) => s.id === "plan")?.env?.PLAN_DOMAINS).toBe(
    "true",
  );
  const step = changes?.steps.find((s) => s.id === "domains");
  // Made before reuse is judged: ci-reuse.sh holds a reused run to these job
  // names. A reused run still starts no domain, as its tests flag is off, and
  // a pull request whose changed paths reach no domain's test file has none.
  expect(step?.if).toBe(
    "steps.plan.outputs.tests == 'true' && steps.plan.outputs.domains != '[]'",
  );
  expect(job?.if).toContain("needs.changes.outputs.domains != '[]'");
  const ids = changes?.steps.map((s) => s.id) ?? [];
  expect(ids.indexOf("domains")).toBeGreaterThan(-1);
  expect(ids.indexOf("domains")).toBeLessThan(ids.indexOf("reuse"));
  expect(changes?.outputs?.tests).toContain("steps.reuse.outputs.reused != ''");
  expect(
    changes?.steps.find((s) => s.id === "reuse")?.env?.INTEGRATION_MATRIX,
  ).toBe("${{ steps.domains.outputs.matrix }}");
  expect(step?.env?.DOMAINS).toBe("${{ steps.plan.outputs.domains }}");
  const plan = (domains: string) => {
    const dir = mkdtempSync(join(tmpdir(), "integration-matrix-"));
    try {
      const output = join(dir, "output");
      writeFileSync(output, "");
      const run = Bun.spawnSync(["bash", "-e", "-c", step?.run ?? "exit 9"], {
        cwd: join(import.meta.dir, ".."),
        env: { ...Bun.env, GITHUB_OUTPUT: output, DOMAINS: domains },
      });
      return { exitCode: run.exitCode, output: readFileSync(output, "utf8") };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const web = plan('["surface"]');
  expect(web.exitCode).toBe(0);
  // One line, one entry per shard of the one planned domain.
  expect(web.output).toStartWith("matrix=[");
  expect(web.output.split("\n")).toEqual([expect.any(String), ""]);
  const entries = JSON.parse(web.output.slice("matrix=".length)) as {
    domain: string;
    name: string;
    postgres: boolean;
  }[];
  expect(entries.length).toBeGreaterThan(0);
  for (const entry of entries) {
    expect(entry).toMatchObject({ domain: "surface", postgres: true });
  }
  expect(entries.map((e) => e.name)).toEqual(
    entries.length === 1
      ? ["surface"]
      : entries.map((_, i) => `surface ${i + 1}/${entries.length}`),
  );
  // A plan the declaration cannot meet fails `changes`, and with it the gates.
  for (const domains of ['["nope"]', "[]", ""]) {
    const bad = plan(domains);
    expect(bad.exitCode).not.toBe(0);
    expect(bad.output).toBe("");
  }
  expect(workflow.jobs["workspace-quota"]?.if).toContain(
    "contains(fromJSON(needs.changes.outputs.domains), 'docker')",
  );
});

test("cancelled workflows fail without unsupported status functions in env", () => {
  for (const name of ["check", "integration", "e2e-gate", "quickstart-gate"]) {
    const job = workflow.jobs[name];
    expect(job?.steps.at(-1)?.id).toBe("cancelled");
    const cancelled = job?.steps.find((s) => s.id === "cancelled");
    expect(cancelled?.if).toBe("cancelled()");
    expect(verdict(name, {}, "cancelled")).not.toBe(0);
    expect(job?.steps.find((s) => s.id === "verdict")?.if).toContain(
      "!cancelled()",
    );
  }
  for (const job of Object.values(workflow.jobs)) {
    for (const step of job.steps) {
      for (const value of Object.values(step.env ?? {})) {
        expect(String(value)).not.toMatch(
          /\b(always|cancelled|success|failure)\s*\(/,
        );
      }
    }
  }
});

test("a heavy job that passed ran every step it carries", () => {
  // The gate reads the job's result, so no step may skip itself on a plan or
  // a status: only the after-the-fact checks and uploads have conditions.
  for (const [name, ran] of [
    ["e2e", ["scenario"]],
    ["quickstart", ["guide"]],
  ] as const) {
    const steps = workflow.jobs[name]?.steps ?? [];
    for (const id of ran) {
      expect(steps.filter((s) => s.id === id)).toHaveLength(1);
    }
    // Nor may a step or the job swallow a failure.
    expect(JSON.stringify(workflow.jobs[name])).not.toContain(
      "continue-on-error",
    );
    for (const step of steps.slice(1)) {
      expect([undefined, "!cancelled()", "always()"]).toContain(step.if);
    }
    expect(steps.some((s) => s.id === "verdict" || s.id === "cancelled")).toBe(
      false,
    );
  }
});

test.each(["k8s-replicas", "k8s-upgrade"])(
  "%s runs every night and keeps an issue of how it goes on main",
  (name) => {
    const nightly = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, `../.github/workflows/${name}.yml`),
        "utf8",
      ),
    ) as {
      on: { schedule?: { cron: string }[] };
      permissions: Record<string, string>;
      jobs: Record<
        string,
        {
          needs?: string | string[];
          if?: string;
          permissions?: Record<string, string>;
          steps: { run?: string }[];
        }
      >;
    };
    // Once a day, every day.
    expect(nightly.on.schedule?.map(({ cron }) => cron)).toEqual([
      expect.stringMatching(/^\d+ \d+ \* \* \*$/),
    ]);
    const checked = Object.keys(nightly.jobs).filter((job) => job !== "report");
    const report = nightly.jobs.report;
    if (name === "k8s-upgrade") {
      // A plan job picks the releases to start from; a push that is no
      // release plans none, and that skip is no failure. Only the nightly run
      // takes both paths, so only it can tell a pass.
      expect(report?.needs).toEqual(["plan", "upgrade"]);
      expect(report?.if).toBe(
        "always() && github.ref == 'refs/heads/main' && (github.event_name == 'schedule' || needs.plan.result != 'success' || (needs.plan.outputs.from != '' && needs.upgrade.result != 'success'))",
      );
    } else {
      expect(report?.needs).toEqual(checked);
      expect(report?.if).toBe("always() && github.ref == 'refs/heads/main'");
    }
    expect(nightly.permissions).toEqual({ contents: "read" });
    expect(report?.permissions).toEqual({ contents: "read", issues: "write" });
    expect(report?.steps.at(-1)?.run).toMatch(
      new RegExp(
        `\\.github/scripts/upsert-ci-issue\\.sh "\\$result" ci-${name}-failure`,
        "i",
      ),
    );
  },
);

test.each([
  ["d2-gate", "d2-gate"],
  ["keycloak-login", "keycloak-login"],
])(
  "%s tells its issue only of a finished run of main, or a cancelled nightly",
  (name, checked) => {
    const jobs = (
      Bun.YAML.parse(
        readFileSync(
          join(import.meta.dir, `../.github/workflows/${name}.yml`),
          "utf8",
        ),
      ) as { jobs: Record<string, { needs?: string; if?: string }> }
    ).jobs;
    expect(jobs.report?.needs).toBe(checked);
    // A pull request and a branch run never match the ref; a cancelled run
    // matches only on the nightly.
    expect(jobs.report?.if?.replace(/\s+/g, " ")).toBe(
      `always() && github.ref == 'refs/heads/main' && (needs.${checked}.result != 'cancelled' || github.event_name == 'schedule')`,
    );
  },
);

test("litellm-price-drift tells its issue only of a finished run of main, or a cancelled weekly run, and gives the compare step a read-only token", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(
      join(import.meta.dir, "../.github/workflows/litellm-price-drift.yml"),
      "utf8",
    ),
  ) as {
    permissions: Record<string, string>;
    jobs: Record<
      string,
      {
        needs?: string;
        if?: string;
        steps: { id?: string; env?: Record<string, string> }[];
      }
    >;
  };
  expect(workflow.jobs.report?.needs).toBe("compare");
  expect(workflow.jobs.report?.if?.replace(/\s+/g, " ")).toBe(
    "always() && github.ref == 'refs/heads/main' && (needs.compare.result != 'cancelled' || github.event_name == 'schedule')",
  );
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(
    workflow.jobs.compare?.steps.find((step) => step.id === "compare")?.env
      ?.GITHUB_TOKEN,
  ).toBe("${{ github.token }}");
});

describe("scripts/bun-install.sh", () => {
  const script = join(import.meta.dir, "../scripts/bun-install.sh");
  // A fake bun on PATH that records each call and fails the first `failures`.
  function install(failures: number, env: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), "bun-install-"));
    try {
      const calls = join(dir, "calls");
      writeFileSync(
        join(dir, "bun"),
        `#!/bin/sh\necho "$BUN_CONFIG_HTTP_IDLE_TIMEOUT $*" >>"${calls}"\n[ "$(wc -l <"${calls}")" -gt ${failures} ]\n`,
        { mode: 0o755 },
      );
      const result = Bun.spawnSync(
        ["sh", script, "--frozen-lockfile", "--filter", "./apps/web"],
        { env: { PATH: `${dir}:${process.env.PATH}`, ...env } },
      );
      return {
        exitCode: result.exitCode,
        stderr: result.stderr.toString(),
        calls: readFileSync(calls, "utf8").trim().split("\n"),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("a first success runs bun install once, with a 60 s idle timeout", () => {
    const result = install(0);
    expect(result.exitCode).toBe(0);
    expect(result.calls).toEqual([
      "60 install --frozen-lockfile --filter ./apps/web",
    ]);
    expect(result.stderr).toBe("");
  });

  test("a failed install runs once more and passes on its result", () => {
    const result = install(1);
    expect(result.exitCode).toBe(0);
    expect(result.calls).toEqual([
      "60 install --frozen-lockfile --filter ./apps/web",
      "60 install --frozen-lockfile --filter ./apps/web",
    ]);
    expect(result.stderr).toContain(
      "::warning::bun install failed; running it once more",
    );
  });

  test("two failed installs fail the step, with no third run", () => {
    const result = install(2);
    expect(result.exitCode).toBe(1);
    expect(result.calls).toHaveLength(2);
  });

  test("an idle timeout the caller set is kept", () => {
    const result = install(0, { BUN_CONFIG_HTTP_IDLE_TIMEOUT: "15" });
    expect(result.calls).toEqual([
      "15 install --frozen-lockfile --filter ./apps/web",
    ]);
  });
});

describe("scripts/changed.ts select", () => {
  const pkg = (dir: string, deps: string[] = []) => ({
    dir,
    name: `@x/${dir.split("/").pop()}`,
    deps,
    scripts: {},
  });
  const packages = [
    pkg("packages/core"),
    pkg("packages/db", ["@x/core"]),
    pkg("apps/web", ["@x/db"]),
    pkg("apps/docs"),
  ];

  test("a changed package selects the packages that depend on it, through other packages", () => {
    const picked = select(["packages/core/src/a.ts"], packages);
    expect([...picked.changed]).toEqual(["packages/core"]);
    expect([...picked.affected].sort()).toEqual([
      "apps/web",
      "packages/core",
      "packages/db",
    ]);
  });

  test("root configuration selects everything, other repository files only the loose flag", () => {
    expect(select(["bun.lock"], packages).all).toBe(true);
    expect(select(["tsconfig.base.json"], packages).all).toBe(true);
    expect(select(["packages/db/package.json"], packages).all).toBe(false);
    expect(select(["scripts/a.ts"], packages).loose).toBe(true);
    expect(select(["docs/a.md"], packages).loose).toBe(false);
  });

  test("a dependency of any kind makes the package depend on it", () => {
    const dir = mkdtempSync(join(tmpdir(), "changed-deps-"));
    try {
      const write = (path: string, body: object) => {
        mkdirSync(join(dir, path), { recursive: true });
        writeFileSync(join(dir, path, "package.json"), JSON.stringify(body));
      };
      write(".", { workspaces: ["packages/*"] });
      write("packages/a", { name: "@x/a" });
      write("packages/d", { name: "@x/d", dependencies: { "@x/a": "1" } });
      write("packages/v", { name: "@x/v", devDependencies: { "@x/a": "1" } });
      write("packages/p", { name: "@x/p", peerDependencies: { "@x/a": "1" } });
      write("packages/n", { name: "@x/n" });
      const picked = select(["packages/a/x.ts"], workspaces(dir));
      expect([...picked.affected].sort()).toEqual([
        "packages/a",
        "packages/d",
        "packages/p",
        "packages/v",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("scripts/changed.ts changedFiles", () => {
  test("reads the diff from the merge base, then the untracked files", () => {
    const calls: string[] = [];
    const files = changedFiles((...args) => {
      calls.push(args.join(" "));
      if (args[0] === "merge-base") return ["abc123"];
      return args[0] === "diff" ? ["a.ts"] : ["new.ts"];
    });
    expect(files).toEqual(["a.ts", "new.ts"]);
    expect(calls).toEqual([
      "merge-base origin/main HEAD",
      "diff --name-only --no-renames abc123",
      "ls-files --others --exclude-standard",
    ]);
  });
});

describe("scripts/changed.ts testRun", () => {
  test("skips integration files and blanks the database URL", () => {
    const run = testRun(["packages/core/"], {
      QUEUE_DATABASE_URL: "postgres://elsewhere",
      KEEP: "1",
    });
    expect(run.argv).toEqual([
      "bun",
      "--no-env-file",
      "test",
      "packages/core/",
      "--path-ignore-patterns=**/*.integration.test.ts",
    ]);
    expect(run.env.QUEUE_DATABASE_URL).toBe("");
    expect(run.env.KEEP).toBe("1");
  });
});

describe("scripts/changed.ts plan", () => {
  const pkg = (dir: string, deps: string[] = []) => ({
    dir,
    name: dir,
    deps,
    scripts: {},
  });
  const packages = [
    pkg("packages/core"),
    pkg("packages/db", ["packages/core"]),
    pkg("apps/web", ["packages/db"]),
    pkg("apps/docs"),
  ];
  const target = (name: string) => ({ name, cwd: name, command: ["tsc"] });
  const targets = [
    "packages/core",
    "packages/db",
    "apps/web",
    "apps/docs",
    "root",
    "tests",
  ].map(target);
  const suite = () => [
    "packages/core/a.test.ts",
    "packages/core/b.integration.test.ts",
    "packages/db/only.integration.test.ts",
    "apps/web/w.test.ts",
    "tests/t.test.ts",
  ];
  const names = (made: ReturnType<typeof plan>) =>
    made.run === "typecheck" ? made.targets.map(({ name }) => name) : [];

  test("typecheck with no changed file stops with exit 0 and a message", () => {
    expect(plan("typecheck", [], packages, targets, suite)).toEqual({
      run: "stop",
      message: "no typecheck target changed",
    });
  });

  test("typecheck takes the dependents, and root and tests only when something changed", () => {
    expect(
      names(plan("typecheck", ["packages/db/a.ts"], packages, targets, suite)),
    ).toEqual(["packages/db", "apps/web", "root", "tests"]);
    expect(
      names(plan("typecheck", ["apps/docs/a.ts"], packages, targets, suite)),
    ).toEqual(["apps/docs", "root", "tests"]);
  });

  test("a TypeScript file outside every package reaches root and tests only", () => {
    expect(
      names(plan("typecheck", ["scripts/a.ts"], packages, targets, suite)),
    ).toEqual(["root", "tests"]);
    expect(plan("typecheck", ["docs/a.md"], packages, targets, suite).run).toBe(
      "stop",
    );
  });

  test("a root configuration file takes every typecheck target", () => {
    const made = plan("typecheck", ["bun.lock"], packages, targets, suite);
    expect(names(made)).toEqual(targets.map(({ name }) => name));
    expect(made.run === "typecheck" && made.label).toBe(
      "a root config changed, 6 typecheck targets: packages/core packages/db apps/web apps/docs root tests",
    );
  });

  test("the test files are listed only when tests are picked", () => {
    const calls: string[] = [];
    const counted = (mode: "typecheck" | "test") => {
      plan(mode, ["packages/core/a.ts"], packages, targets, () => {
        calls.push(mode);
        return suite();
      });
    };
    counted("typecheck");
    expect(calls).toEqual([]);
    counted("test");
    expect(calls).toEqual(["test"]);
  });
});

describe("scripts/changed.ts as a command", () => {
  const changed = (...args: string[]) =>
    Bun.spawnSync([process.execPath, "scripts/changed.ts", ...args], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, QUEUE_DATABASE_URL: "" },
    });

  test("an unknown mode prints the usage and exits 2", () => {
    const result = changed("nope");
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("usage:");
  });

  test("--base without a commit, or a second mode, exits 2", () => {
    expect(changed("typecheck", "--base").exitCode).toBe(2);
    const empty = changed("typecheck", "--base", "");
    expect(empty.exitCode).toBe(2);
    expect(empty.stderr.toString()).toContain("--base needs a commit");
    expect(changed("typecheck", "test").exitCode).toBe(2);
  });

  test("--base an unknown commit names it and exits 2", () => {
    const result = changed("typecheck", "--base", "no-such-commit-zz");
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain(
      "cannot compare with no-such-commit-zz",
    );
  });

  test("without origin/main it asks for a fetch and exits 2", () => {
    // The script finds its repository from its own location, so run a copy
    // inside a throwaway repository that has no remote.
    const dir = mkdtempSync(join(tmpdir(), "changed-no-origin-"));
    try {
      const repo = join(import.meta.dir, "..");
      for (const file of [
        "scripts/changed.ts",
        "scripts/typecheck.ts",
        ".github/scripts/test-files.ts",
      ]) {
        mkdirSync(join(dir, file, ".."), { recursive: true });
        copyFileSync(join(repo, file), join(dir, file));
      }
      writeFileSync(join(dir, "scripts/generate-api.ts"), NO_API);
      expect(Bun.spawnSync(["git", "init", "-q"], { cwd: dir }).exitCode).toBe(
        0,
      );
      const result = Bun.spawnSync(
        [process.execPath, "scripts/changed.ts", "typecheck"],
        { cwd: dir },
      );
      expect(result.exitCode).toBe(2);
      expect(result.stderr.toString()).toContain("git fetch origin main");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("test runs the changed test and the one importing a changed file, one process each", () => {
    const dir = mkdtempSync(join(tmpdir(), "changed-test-run-"));
    try {
      const repo = join(import.meta.dir, "..");
      for (const file of [
        "scripts/changed.ts",
        "scripts/typecheck.ts",
        ".github/scripts/test-files.ts",
      ]) {
        mkdirSync(join(dir, file, ".."), { recursive: true });
        copyFileSync(join(repo, file), join(dir, file));
      }
      writeFileSync(join(dir, "scripts/generate-api.ts"), NO_API);
      // The typecheck targets must exist even when only tests are picked.
      const manifests: Record<string, object> = {
        "package.json": { workspaces: ["packages/*", "apps/*"] },
        "apps/control-host/package.json": { scripts: { typecheck: "true" } },
        "apps/web/package.json": { scripts: { typecheck: "true" } },
        "packages/db/package.json": { scripts: { typecheck: "true" } },
        "packages/pkg/package.json": { name: "pkg" },
      };
      for (const [file, manifest] of Object.entries(manifests)) {
        mkdirSync(join(dir, file, ".."), { recursive: true });
        writeFileSync(join(dir, file), JSON.stringify(manifest));
      }
      const git = (...args: string[]) =>
        Bun.spawnSync(
          ["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args],
          { cwd: dir },
        ).exitCode;
      const ran =
        'import { expect, test } from "bun:test";\ntest("ran", () => expect(1).toBe(1));\n';
      const source = join(dir, "packages/pkg/index.ts");
      writeFileSync(source, "export {};\n");
      writeFileSync(
        join(dir, "packages/pkg/uses.test.ts"),
        `import "./index.ts";\n${ran}`,
      );
      writeFileSync(join(dir, "packages/pkg/other.test.ts"), ran);
      // Its path holds the whole of a picked one: a name filter takes it too.
      mkdirSync(join(dir, "apps/web/packages/pkg"), { recursive: true });
      writeFileSync(join(dir, "apps/web/packages/pkg/new.test.ts"), ran);
      expect(git("init", "-q")).toBe(0);
      expect(git("add", ".")).toBe(0);
      expect(git("commit", "-q", "-m", "base")).toBe(0);
      expect(git("update-ref", "refs/remotes/origin/main", "HEAD")).toBe(0);
      writeFileSync(source, "export const a = 1;\n");
      writeFileSync(join(dir, "packages/pkg/new.test.ts"), ran);
      const result = Bun.spawnSync(
        [process.execPath, "scripts/changed.ts", "test"],
        { cwd: dir, env: { ...process.env, QUEUE_DATABASE_URL: "" } },
      );
      const output = result.stdout.toString() + result.stderr.toString();
      expect(output).toContain("[1/2] packages/pkg/new.test.ts");
      expect(output).toContain("[2/2] packages/pkg/uses.test.ts");
      expect(output).not.toContain("other.test.ts");
      expect(output.match(/Ran 1 test across 1 file/g)).toHaveLength(2);
      expect(result.exitCode).toBe(0);

      writeFileSync(join(dir, "bun.lock"), "");
      const deferred = Bun.spawnSync(
        [process.execPath, "scripts/changed.ts", "test"],
        { cwd: dir },
      );
      expect(deferred.stdout.toString()).toContain("check in CI");
      expect(deferred.exitCode).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
