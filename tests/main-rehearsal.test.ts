import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(30_000);

const root = join(import.meta.dir, "..");
type Step = { name?: string; uses?: string; run?: string };
type Job = {
  name?: string;
  uses?: string;
  if?: string;
  needs?: string | string[];
  strategy?: {
    "max-parallel"?: number;
    matrix?: Record<string, unknown>;
  };
  with?: Record<string, unknown>;
  steps?: Step[];
};
type Workflow = {
  on: Record<string, { branches?: string[]; paths?: string[] } | null>;
  concurrency: { group: string; "cancel-in-progress": unknown };
  jobs: Record<string, Job>;
};
const load = (path: string) =>
  Bun.YAML.parse(readFileSync(join(root, path), "utf8")) as Workflow;
const workflow = load(".github/workflows/main-rehearsal.yml");

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const sha = "a".repeat(40);

/**
 * A checkout of its own with the script, a release before it, and a `gh` that
 * answers by the path's prefix from `api.json`; an array of answers is given
 * one call after another, the last for good. A path nobody declared fails.
 */
function repository() {
  const dir = mkdtempSync(join(tmpdir(), "main-rehearsal-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".github/scripts"), { recursive: true });
  mkdirSync(join(dir, "scripts/lib"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  const script = ".github/scripts/main-rehearsal.sh";
  cpSync(join(root, script), join(dir, script));
  writeFileSync(
    join(dir, "scripts/lib/release-tags.sh"),
    '#!/bin/sh\n[ "$1" = before-head ] && echo v1.0.0\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, "bin/gh"),
    `#!/usr/bin/env bun
const { readFileSync, writeFileSync } = require("node:fs");
const file = process.env.FAKE_API;
const replies = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(3);
const path = args.find((arg) => arg.startsWith("repos/"));
const key = Object.keys(replies).find((prefix) => path.startsWith(prefix));
if (!key) { console.error("gh: Not Found (HTTP 404) " + path); process.exit(1); }
const list = replies[key];
const reply = list.length > 1 ? list.shift() : list[0];
writeFileSync(file, JSON.stringify(replies));
const jq = Bun.spawnSync(["jq", "-r", args[args.indexOf("--jq") + 1]], { stdin: Buffer.from(JSON.stringify(reply)) });
process.stdout.write(jq.stdout);
process.exit(jq.exitCode);
`,
    { mode: 0o755 },
  );
  return {
    dir,
    run(
      args: string[],
      api: Record<string, unknown[]>,
      env: Record<string, string> = {},
    ) {
      const output = join(dir, "output");
      writeFileSync(output, "");
      writeFileSync(join(dir, "api.json"), JSON.stringify(api));
      const run = Bun.spawnSync(["bash", join(dir, script), ...args], {
        cwd: dir,
        env: {
          PATH: `${dir}/bin:${process.env.PATH}`,
          FAKE_API: join(dir, "api.json"),
          GH_REPO: "o/r",
          GH_TOKEN: "x",
          GITHUB_SHA: sha,
          GITHUB_REF: "refs/heads/main",
          GITHUB_RUN_ID: "7",
          GITHUB_OUTPUT: output,
          POLL_SECONDS: "0",
          IMAGES_WAIT_SECONDS: "0",
          CI_WAIT_SECONDS: "0",
          ...env,
        },
      });
      return {
        code: run.exitCode,
        out: run.stdout.toString().trim(),
        err: run.stderr.toString().trim(),
        output: readFileSync(output, "utf8").trim().split("\n"),
      };
    },
  };
}

const jobsOf = (id: number) => `repos/o/r/actions/runs/${id}/jobs`;
const runsOf = (file: string) => `repos/o/r/actions/workflows/${file}/runs`;
const runs = (...workflow_runs: object[]) => ({ workflow_runs });
const conclusions = (jobs: Record<string, string>) => ({
  jobs: Object.entries(jobs).map(([name, conclusion]) => ({
    name,
    conclusion,
  })),
});

describe("images", () => {
  const images = runsOf("images.yml");
  const published = { "promote-main": "success", "release-asserts": "success" };
  const run = (id: number, status: string, conclusion: string | null = null) =>
    runs({ id, status, conclusion });

  test("takes what the commit's push run published, and waits for it", () => {
    const { code, output } = repository().run(
      ["images"],
      {
        [images]: [runs(), run(5, "in_progress")],
        [jobsOf(5)]: [
          conclusions({ ...published, "release-asserts": "none" }),
          conclusions(published),
        ],
      },
      { IMAGES_WAIT_SECONDS: "60" },
    );
    expect({ code, output }).toEqual({
      code: 0,
      output: ["images=published", "run=5"],
    });
  });

  test("a run that made way for a newer one leaves nothing to rehearse", () => {
    for (const conclusion of ["cancelled", "success"]) {
      const { code, output } = repository().run(["images"], {
        [images]: [run(5, "completed", conclusion)],
        [jobsOf(5)]: [conclusions({ plan: "success" })],
      });
      expect({ code, output }).toEqual({ code: 0, output: ["images=none"] });
    }
  });

  test("a run that failed, or none in time, fails", () => {
    const failed = repository().run(["images"], {
      [images]: [run(5, "completed", "failure")],
      [jobsOf(5)]: [
        conclusions({ ...published, "release-asserts": "failure" }),
      ],
    });
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("ended failure: release-asserts failure");
    const none = repository().run(["images"], { [images]: [runs()] });
    expect(none.code).toBe(1);
    expect(none.err).toContain("no Images push run");
  });

  test("a branch's commit builds its own", () => {
    const { output } = repository().run(
      ["images"],
      { [images]: [runs()] },
      { GITHUB_REF: "refs/heads/fix" },
    );
    expect(output).toEqual(["images=checkout"]);
  });
});

test("ci: the push run is taken as it ended, and run again only where it was dropped", () => {
  const ci = (...answers: object[]) =>
    repository().run(
      ["ci"],
      { [runsOf("ci.yml")]: answers },
      { CI_WAIT_SECONDS: answers.length > 1 ? "60" : "0" },
    );
  const ended = (conclusion: string) =>
    runs({ id: 5, status: "completed", conclusion });
  const going = runs({ id: 5, status: "in_progress", conclusion: null });
  expect(ci(going, ended("success")).output).toEqual(["rest=false"]);
  expect(ci(ended("cancelled")).output).toEqual(["rest=true"]);
  expect(ci(ended("failure"))).toMatchObject({ code: 1, output: [""] });
  expect(ci(going)).toMatchObject({ code: 1, output: [""] });
});

describe("passed", () => {
  type Ran = {
    name: string;
    conclusion: string;
    run_attempt: number;
    steps: { name: string; conclusion: string }[];
  };
  const ran = (name: string, steps: string[] = [], run_attempt = 1): Ran => ({
    name,
    conclusion: "success",
    run_attempt,
    steps: steps.map((step) => ({ name: step, conclusion: "success" })),
  });
  const verdict = (jobs: Ran[], rest = false) =>
    repository().run(
      ["passed"],
      { [jobsOf(7)]: [{ jobs }] },
      { REST: String(rest) },
    );

  // What the planners make of the matrices only they know, on main.
  const planned: Record<string, Record<string, unknown>[]> = {
    "k8s-smoke": [{ part: "core" }, { part: "levels" }],
    compat: [{ old: { name: "v1.0.0" }, engine: "claude_agent_sdk" }],
    resume: [{ old: { name: "v1.0.0" }, engine: "claude_agent_sdk" }],
    upgrade: [{ from: "v1.0.0" }, { from: "none" }],
  };
  const entries = (id: string, job: Job): Record<string, unknown>[] => {
    const matrix = job.strategy?.matrix;
    if (!matrix) return [{}];
    if (planned[id]) return planned[id];
    if (Array.isArray(matrix.include)) return matrix.include;
    const [[key, values] = []] = Object.entries(matrix);
    if (!key || !Array.isArray(values)) return [];
    return values.map((value) => ({ [key]: value }));
  };
  const nameOf = (id: string, job: Job, matrix: Record<string, unknown>) =>
    (
      ({
        "k8s-smoke": matrix.part === "core" ? "k8s-smoke" : "k8s-smoke-levels",
        upgrade:
          matrix.from === "none"
            ? "upgrade"
            : `upgrade from ${String(matrix.from)}`,
        compose: "compose upgrade from v1.0.0",
      }) as Record<string, string>
    )[id] ??
    (job.name ?? id).replace(
      /\$\{\{ matrix\.([\w.]+) \}\}/g,
      (_, path: string) =>
        String(
          path
            .split(".")
            .reduce<unknown>(
              (at, key) => (at as Record<string, unknown>)[key],
              matrix,
            ),
        ),
    );
  const stepsOf = (job: Job, matrix: Record<string, unknown>) =>
    (job.steps ?? []).flatMap(({ name }) =>
      name ? [name.replace("${{ matrix.guide }}", String(matrix.guide))] : [],
    );
  const jobsIn = (of: Workflow, prefix: string, only?: string): Ran[] =>
    Object.entries(of.jobs)
      .filter(
        ([id, job]) =>
          !only ||
          job.if?.includes(`"${only}"`) ||
          job.if?.includes(`inputs.only == '${only}'`) ||
          id === "changes",
      )
      .flatMap(([id, job]) =>
        entries(id, job).map((matrix) =>
          ran(`${prefix}${nameOf(id, job, matrix)}`, stepsOf(job, matrix)),
        ),
      );
  /** Each job of main-rehearsal.yml with what it starts, all passed. */
  const everything = (rest: boolean) =>
    new Map(
      Object.entries(workflow.jobs)
        .filter(([id]) => id !== "passed" && (rest || id !== "rest"))
        .flatMap(([id, job]): [string, Ran[]][] => {
          if (!job.uses) return [[id, [ran(id, stepsOf(job, {}))]]];
          const called = load(job.uses);
          if (!job.uses.endsWith("/ci.yml"))
            return [[id, jobsIn(called, `${id} / `)]];
          return entries(id, job).map(({ only }) => [
            String(only),
            jobsIn(called, `${only} / `, String(only)),
          ]);
        }),
    );

  test("the list holds to the workflows: all of them pass, and none may be missing", () => {
    for (const rest of [false, true]) {
      const all = everything(rest);
      const whole = verdict([...all.values()].flat(), rest);
      expect({ rest, code: whole.code, err: whole.err }).toEqual({
        rest,
        code: 0,
        err: "",
      });
      for (const part of all.keys()) {
        // With `rest`, what the push run came to is no matter.
        if (rest && part === "ci") continue;
        const others = [...all].filter(([id]) => id !== part);
        const { code } = verdict(
          others.flatMap(([, jobs]) => jobs),
          rest,
        );
        expect({ rest, without: part, code }).toEqual({
          rest,
          without: part,
          code: 1,
        });
      }
    }
  }, 120_000);

  test("a green job whose work was skipped, and a rerun that failed, are no pass", () => {
    const all = [...everything(false).values()].flat();
    const at = "test-ops / test-ops";
    const but = (job: Partial<Ran>) =>
      verdict(all.map((one) => (one.name === at ? { ...one, ...job } : one)));
    expect(but({ steps: [] }).err).toContain("has no pass of: test-ops");
    const again = (conclusion: string) =>
      verdict([
        ...all.map((one) =>
          one.name === at && conclusion === "success"
            ? { ...one, conclusion: "failure" }
            : one,
        ),
        ...all
          .filter(({ name }) => name === at)
          .map((one) => ({ ...one, conclusion, run_attempt: 2 })),
      ]);
    expect(again("success").code).toBe(0);
    expect(again("failure").err).toContain("has no pass of: test-ops");
  });
});

describe("find", () => {
  /** A main whose commits are named; `changelog` changes CHANGELOG.md. */
  const main = (...messages: string[]) => {
    const here = repository();
    const git = (...args: string[]) => {
      const { exitCode, stdout, stderr } = Bun.spawnSync(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args],
        { cwd: here.dir },
      );
      if (exitCode !== 0) throw new Error(stderr.toString());
      return stdout.toString().trim();
    };
    git("init", "-q", "-b", "main");
    const commits: Record<string, string> = {};
    for (const message of messages) {
      if (message.startsWith("changelog"))
        writeFileSync(join(here.dir, "CHANGELOG.md"), `${message}\n`);
      git(
        "add",
        "-A",
        "--",
        ...(message.startsWith("changelog") ? ["CHANGELOG.md"] : ["scripts"]),
      );
      git("commit", "-q", "--allow-empty", "-m", message);
      commits[message] = git("rev-parse", "HEAD");
    }
    const list = runsOf("main-rehearsal.yml");
    /** The rehearsals by commit, in order: what each one's `passed` said. */
    const find = (...rehearsals: [commit: string, passed: string][]) => {
      const api: Record<string, unknown[]> = {
        [`${list}?branch=main&status=success`]: [
          runs(...rehearsals.map(([at]) => ({ head_sha: commits[at] }))),
        ],
      };
      rehearsals.forEach(([, passed], id) => {
        api[jobsOf(id)] = [conclusions({ passed })];
      });
      for (const [message, commit] of Object.entries(commits))
        api[`${list}?branch=main&head_sha=${commit}&`] = [
          runs(
            ...rehearsals.flatMap(([at], id) =>
              at === message ? [{ id }] : [],
            ),
          ),
        ];
      const { code, out } = here.run(["find"], api);
      const [commit, id] = out.split(" ");
      const at = Object.entries(commits).find(([, one]) => one === commit);
      return { code, at: at?.[0], id };
    };
    return find;
  };

  test("the newest commit whose rehearsal passed, no older than the last changelog", () => {
    const find = main("old", "changelog 1", "a", "b", "c");
    expect(find(["a", "success"], ["b", "success"])).toEqual({
      code: 0,
      at: "b",
      id: "1",
    });
    // A run that made way is green too, with its verdict skipped.
    expect(find(["a", "success"], ["c", "skipped"])).toMatchObject({ at: "a" });
    expect(find(["changelog 1", "success"])).toMatchObject({
      at: "changelog 1",
    });
    expect(find(["old", "success"])).toEqual({
      code: 0,
      at: undefined,
      id: undefined,
    });
  });
});

test("of: a commit without a pass is refused, and so is a list that cannot be read", () => {
  const list = runsOf("main-rehearsal.yml");
  const of = (passed: string) =>
    repository().run(["of", sha], {
      [list]: [runs({ id: 3 }, { id: 4 })],
      [jobsOf(3)]: [conclusions({ passed: "success" })],
      [jobsOf(4)]: [conclusions({ passed })],
    });
  expect(of("success")).toMatchObject({ code: 0, out: "4" });
  expect(of("failure")).toMatchObject({ code: 0, out: "3" });
  const none = repository().run(["of", sha], { [list]: [runs()] });
  expect(none.code).toBe(1);
  expect(none.err).toContain(`no rehearsal of ${sha} on main passed`);
  expect(repository().run(["of", sha], {}).code).toBe(1);
});

describe("main-rehearsal.yml", () => {
  test("no merge waits for it, and the newest push goes next", () => {
    expect(Object.keys(workflow.on)).toEqual(["push", "workflow_dispatch"]);
    expect(workflow.on.push?.branches).toEqual(["main"]);
    expect(workflow.concurrency).toEqual({
      // A rerun of a commit, and a run by hand, keep a group of their own.
      group: `main-rehearsal-\${{ github.event_name == 'push' && github.run_attempt == 1 && 'main' || github.run_id }}`,
      "cancel-in-progress": false,
    });
  });

  test("its suites leave runners to the pull requests", () => {
    const parallel = (id: string) =>
      workflow.jobs[id]?.strategy?.["max-parallel"];
    expect([parallel("suite"), parallel("rest")]).toEqual([2, 1]);
  });

  // GitHub's filter: the last pattern that matches a path decides, `*` stays
  // in one folder, and a push starts the workflow if any of its paths is in.
  const rehearsed = (path: string) => {
    let starts = false;
    for (const pattern of workflow.on.push?.paths ?? []) {
      const glob = pattern.replace(/^!/, "");
      const regex = glob
        .replace(/[.+?^$()|[\]\\]/g, "\\$&")
        .replace(/\*\*|\*/g, (stars) => (stars === "**" ? ".*" : "[^/]*"));
      if (new RegExp(`^${regex}$`).test(path))
        starts = !pattern.startsWith("!");
    }
    return starts;
  };
  const isDoc = (() => {
    const plan = readFileSync(join(root, ".github/scripts/ci-plan.sh"), "utf8");
    const functions = ["is_fragment_path", "is_doc_path"].map(
      (name) =>
        plan.match(
          new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, "m"),
        )?.[0],
    );
    return (paths: string[]) => {
      const { stdout, exitCode, stderr } = Bun.spawnSync([
        "bash",
        "-euc",
        `${functions.join("\n")}\nfor path; do is_doc_path "$path" && echo doc || echo code; done`,
        "bash",
        ...paths,
      ]);
      if (exitCode !== 0) throw new Error(stderr.toString());
      return stdout.toString().trim().split("\n");
    };
  })();

  test("a push of prose alone starts none, as ci-plan.sh reads prose", () => {
    const paths = Bun.spawnSync(["git", "ls-files"], { cwd: root })
      .stdout.toString()
      .trim()
      .split("\n")
      .filter(
        (path) =>
          path.endsWith(".md") ||
          /^\.(claude|github)\//.test(path) ||
          path.endsWith(".mdx"),
      )
      .concat(["bun.lock", "apps/web/src/main.tsx", "docs/a.ts"]);
    const read = isDoc(paths);
    expect(read).toHaveLength(paths.length);
    expect(
      paths.filter((path, n) => rehearsed(path) === (read[n] === "doc")),
    ).toEqual([]);
    expect(new Set(read)).toEqual(new Set(["doc", "code"]));
  });
});
