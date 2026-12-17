import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// .github/scripts/ci-reuse.sh against a real git history and a fake `gh`
// whose answers are files: a main push reuses a PR run only when that run
// tested its exact tree and ran every suite the push would run.

const root = join(import.meta.dir, "..");
const script = join(root, ".github/scripts/ci-reuse.sh");
const domains = [
  "db",
  "sessions",
  "api",
  "surface",
  "storage",
  "docker",
  "egress",
  "worker",
];

let dir = "";
let origin = "";
let work = "";
let fake = "";
const sha: Record<string, string> = {};

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...Bun.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return run.stdout.toString().trim();
}

function commitFile(cwd: string, name: string, text: string, message: string) {
  writeFileSync(join(cwd, name), text);
  git(cwd, "add", ".");
  git(cwd, "commit", "--quiet", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

type Job = {
  name: string;
  conclusion: string;
  steps: { name: string; conclusion: string }[];
};
const job = (name: string, step?: string, conclusion = "success"): Job => ({
  name,
  conclusion: "success",
  steps: step ? [{ name: step, conclusion }] : [],
});
// The step that says the planned domains ran every one of their test files.
const allFiles = {
  name: "Test files of the planned domains all",
  conclusion: "success",
};
const fullJobs = (): Job[] => [
  // The tree the run checked out: a pull request run tests its merge.
  {
    name: "changes",
    conclusion: "success",
    steps: [
      { name: `Tested tree ${sha.tree}`, conclusion: "success" },
      allFiles,
    ],
  },
  // Typecheck and lint: a reusing push skips its own.
  job("check (static)"),
  ...domains.map((d) => job(`integration (${d})`, "Tests of this domain")),
  // No conformance, e2e, guide or workspace-quota jobs: no pull request runs
  // those suites, and reuse never asks for them.
  job("ui-pack", "Install, type-check, build and render in an empty app"),
  job("helm-chart", "kubeconform"),
];
type Answers = {
  pulls?: unknown;
  runs?: unknown;
  jobs?: unknown;
  // true fails every lookup; a name fails only that one (the others answer).
  fail?: boolean | "pulls" | "runs" | "jobs";
  [perRun: `jobs-${number}`]: unknown;
};
function answer(a: Answers) {
  for (const [key, value] of Object.entries(a)) {
    if (key === "fail") continue;
    writeFileSync(join(fake, `${key}.json`), JSON.stringify(value));
  }
  if (a.fail) writeFileSync(join(fake, "fail"), a.fail === true ? "" : a.fail);
  else rmSync(join(fake, "fail"), { force: true });
}
const pr = (head = sha.head, mergeSha = sha.merge) => [
  {
    number: 7,
    merge_commit_sha: mergeSha,
    base: { ref: "main" },
    head: { sha: head, ref: "feature" },
  },
];
const runs = (head = sha.head, conclusion = "success") => ({
  workflow_runs: [
    {
      id: 11,
      status: "completed",
      conclusion,
      head_sha: head,
      head_branch: "feature",
      html_url: "https://github.invalid/runs/11",
    },
  ],
});

function run(env: Record<string, string> = {}, at = sha.merge) {
  git(work, "checkout", "--quiet", "--detach", at ?? "");
  const out = Bun.spawnSync(["bash", script], {
    cwd: work,
    env: {
      PATH: `${fake}/bin:${Bun.env.PATH}`,
      GH_REPO: "o/r",
      FAKE: fake,
      GITHUB_SHA: at ?? "",
      BEFORE_SHA: sha.base ?? "",
      TESTS: "true",
      HELM: "true",
      K8S: "true",
      SDK_PACK: "false",
      UI_PACK: "true",
      DOCS_ONLY: "false",
      DOMAINS: JSON.stringify(domains),
      INTEGRATION_MATRIX: JSON.stringify(
        domains.map((domain) => ({ domain, name: domain })),
      ),
      ...env,
    },
  });
  const outputs = Object.fromEntries(
    out.stdout
      .toString()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => [
        line.slice(0, line.indexOf("=")),
        line.slice(line.indexOf("=") + 1),
      ]),
  );
  return { code: out.exitCode, outputs, why: out.stderr.toString() };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ci-reuse-"));
  origin = join(dir, "origin");
  work = join(dir, "work");
  fake = join(dir, "fake");
  mkdirSync(join(fake, "bin"), { recursive: true });
  mkdirSync(origin);
  git(origin, "init", "--quiet", "--initial-branch=main");
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  sha.base = commitFile(origin, "a.ts", "a\n", "base");
  git(origin, "switch", "--quiet", "-c", "feature");
  sha.head = commitFile(origin, "b.ts", "b\n", "feature");
  // Squash merge: one commit on main with the head's tree.
  git(origin, "switch", "--quiet", "main");
  git(origin, "checkout", "--quiet", "feature", "--", ".");
  git(origin, "commit", "--quiet", "-m", "squash (#7)");
  sha.merge = git(origin, "rev-parse", "HEAD");
  sha.tree = git(origin, "rev-parse", `${sha.merge}^{tree}`);
  // Main moved on after the head forked from sha.base; the squash of the same
  // head onto that newer main holds files the head's own tree lacks.
  git(origin, "switch", "--quiet", "-c", "moved", sha.base);
  sha.moved = commitFile(origin, "c.ts", "c\n", "main moved");
  git(origin, "checkout", "--quiet", "feature", "--", ".");
  git(origin, "commit", "--quiet", "-m", "squash behind (#7)");
  sha.mergeBehind = git(origin, "rev-parse", "HEAD");
  sha.behindTree = git(origin, "rev-parse", "HEAD^{tree}");
  // A head with the same parent and another tree.
  git(origin, "switch", "--quiet", "-c", "sibling", sha.base);
  commitFile(origin, "b.ts", "b2\n", "sibling");
  sha.siblingTree = git(origin, "rev-parse", "HEAD^{tree}");
  // A stacked PR's run tests the head merged into its base branch, which the
  // head does not contain.
  git(origin, "switch", "--quiet", "-c", "stack", sha.base);
  commitFile(origin, "s.ts", "s\n", "stack base");
  git(origin, "merge", "--quiet", "--no-ff", "-m", "merge", "feature");
  sha.stackTree = git(origin, "rev-parse", "HEAD^{tree}");
  git(origin, "switch", "--quiet", "feature");
  git(dir, "clone", "--quiet", origin, work);
  git(work, "fetch", "--quiet", "origin", "main");

  // gh api [--paginate] PATH [--jq Q]: answers from $FAKE/<kind>.json.
  writeFileSync(
    join(fake, "bin/gh"),
    `#!/usr/bin/env bash
shift
q=.
while [ $# -gt 0 ]; do
  case "$1" in --paginate) ;; --jq) q=$2; shift ;; -H) shift ;; *) path=$1 ;; esac
  shift
done
case "$path" in
  */pulls) f=pulls ;;
  */workflows/ci.yml/runs*) f=runs ;;
  */jobs*)
    f=jobs
    id=\${path#*/runs/}
    [ -e "$FAKE/jobs-\${id%%/*}.json" ] && f=jobs-\${id%%/*}
    ;;
  *) echo "unexpected $path" >&2; exit 1 ;;
esac
# An empty fail file fails every call; otherwise only the named lookup.
if [ -e "$FAKE/fail" ]; then
  want=$(cat "$FAKE/fail")
  [ -z "$want" ] || [ "$want" = "\${f%%-*}" ] && exit 1
fi
jq -r "$q" "$FAKE/$f.json"
`,
  );
  chmodSync(join(fake, "bin/gh"), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("ci-reuse.sh", () => {
  const hit = () =>
    answer({
      pulls: pr(),
      runs: runs(),
      jobs: { jobs: fullJobs() },
    });

  test("a squash with the tested head's tree reuses that run", () => {
    hit();
    const r = run();
    expect(r.code).toBe(0);
    expect(r.outputs).toEqual({
      reused: "https://github.invalid/runs/11",
      unit_parts: "",
      helm: "true",
      // The PR plan left k8s-smoke out; the push still runs it.
      k8s: "false",
      sdk_pack: "false",
      ui_pack: "true",
    });
  });

  test("the PR run's k8s-smoke is reused when it ran", () => {
    answer({
      pulls: pr(),
      runs: runs(),
      jobs: {
        jobs: [...fullJobs(), job("k8s-smoke", "deploy/kind/smoke.sh")],
      },
    });
    expect(run().outputs.k8s).toBe("true");
  });

  test("a ui-pack the PR plan left out still runs on the push, alone", () => {
    answer({
      pulls: pr(),
      runs: runs(),
      jobs: { jobs: fullJobs().filter((j) => j.name !== "ui-pack") },
    });
    const r = run();
    expect(r.outputs.reused).toBe("https://github.invalid/runs/11");
    expect(r.outputs.ui_pack).toBe("false");
  });

  test("a ui-pack whose own step did not pass is no evidence", () => {
    answer({
      pulls: pr(),
      runs: runs(),
      jobs: {
        jobs: fullJobs().map((j) =>
          j.name === "ui-pack"
            ? job(
                "ui-pack",
                "Install, type-check, build and render in an empty app",
                "skipped",
              )
            : j,
        ),
      },
    });
    const r = run();
    expect(r.outputs.reused).toBe("https://github.invalid/runs/11");
    expect(r.outputs.ui_pack).toBe("false");
  });

  test("a push that plans no ui-pack does not claim it", () => {
    hit();
    const r = run({ UI_PACK: "false" });
    expect(r.outputs.reused).toBe("https://github.invalid/runs/11");
    expect(r.outputs.ui_pack).toBe("false");
  });

  const refused = (r: ReturnType<typeof run>, why: string) => {
    expect(r.code).toBe(0);
    expect(r.outputs).toEqual({
      reused: "",
      unit_parts: "",
      helm: "false",
      k8s: "false",
      sdk_pack: "false",
      ui_pack: "false",
    });
    expect(r.why).toContain(why);
  };

  // A full run with these in place of its changes job.
  const recorded = (changes: Job[]) => [
    ...fullJobs().filter((j) => j.name !== "changes"),
    ...changes,
  ];
  const tested = (tree?: string, conclusion = "success") => {
    const changes = job("changes", `Tested tree ${tree}`, conclusion);
    return { ...changes, steps: [...changes.steps, allFiles] };
  };

  // The head forked before main moved: it does not contain main's tip.
  const behind = () => {
    expect(sha.behindTree).not.toBe(sha.tree);
    answer({ pulls: pr(sha.head, sha.mergeBehind), runs: runs() });
    return (jobs: Job[]) => {
      answer({ jobs: { jobs } });
      return run({ BEFORE_SHA: sha.moved ?? "" }, sha.mergeBehind);
    };
  };

  test("the squash tree is the tree the run tested: reused, whatever the head's place", () => {
    // The head already holds main's tip: its tree is the squash tree.
    hit();
    const ahead = run();
    expect(ahead.outputs.reused).toBe("https://github.invalid/runs/11");
    // The run merged a head behind main onto main's very tip: the head's own
    // tree is not the squash tree, the run's merge is.
    const on = behind();
    const behindRun = on(recorded([tested(sha.behindTree)]));
    expect(behindRun.outputs.reused).toBe("https://github.invalid/runs/11");
    // One line of what the decision rests on, for each.
    expect(ahead.why).toContain(
      `[pr=7 run=11 head=${sha.head} pushed_tree=${sha.tree} tested_tree=${sha.tree}]`,
    );
    expect(behindRun.why).toContain(
      `[pr=7 run=11 head=${sha.head} pushed_tree=${sha.behindTree} tested_tree=${sha.behindTree}]`,
    );
  });

  test("the squash tree is not the tree the run tested: runs everything", () => {
    // Main moved after the run, so the squash holds what no run merged.
    const on = behind();
    const r = on(recorded([tested(sha.tree)]));
    refused(r, `tested tree ${sha.tree?.slice(0, 12)}`);
    expect(r.why).toContain(
      `[pr=7 run=11 head=${sha.head} pushed_tree=${sha.behindTree} tested_tree=${sha.tree}]`,
    );
  });

  test("a run that tested another tree is not reused", () => {
    hit();
    expect(sha.tree).not.toBe(sha.siblingTree);
    answer({ jobs: { jobs: recorded([tested(sha.siblingTree)]) } });
    refused(run(), `tested tree ${sha.siblingTree?.slice(0, 12)}`);
  });

  test("a stacked PR's run tested the merge into its base, not this tree", () => {
    hit();
    expect(sha.stackTree).not.toBe(sha.tree);
    answer({ jobs: { jobs: recorded([tested(sha.stackTree)]) } });
    refused(run(), `tested tree ${sha.stackTree?.slice(0, 12)}`);
  });

  test("a run with no record of its tested tree is not reused", () => {
    for (const changes of [
      [],
      [job("changes")],
      [tested(sha.tree, "skipped")],
      [{ ...tested(sha.tree), conclusion: "failure" }],
      [job("changes", "Tested tree")],
      [job("changes", `Tested tree ${sha.tree?.slice(0, 12)}`)],
      [tested(sha.tree), tested(sha.tree)],
      [job("static", `Tested tree ${sha.tree}`)],
    ]) {
      hit();
      answer({ jobs: { jobs: recorded(changes) } });
      refused(run(), "no record of the tree it tested");
    }
  });

  test("a run whose domains ran only some of their test files is not reused", () => {
    // Main runs every file, the net for what a pull request's selection missed.
    const files = (step?: { name: string; conclusion: string }) => ({
      name: "changes",
      conclusion: "success",
      steps: [
        { name: `Tested tree ${sha.tree}`, conclusion: "success" },
        ...(step ? [step] : []),
      ],
    });
    for (const changes of [
      files({
        name: "Test files of the planned domains only some",
        conclusion: "success",
      }),
      files({ ...allFiles, conclusion: "skipped" }),
      files(),
    ]) {
      hit();
      answer({ jobs: { jobs: recorded([changes]) } });
      refused(run(), "ran only some test files of its domains");
    }
    hit();
    answer({ jobs: { jobs: recorded([files(allFiles)]) } });
    expect(run().outputs.reused).toBe("https://github.invalid/runs/11");
  });

  describe("a PR plan that narrowed the domains", () => {
    // The PR run of ["api","db"]: its changes job records the choice, and it
    // has only those domains' jobs.
    const narrowedJobs = (
      tree = sha.tree,
      planned: string | null = '["db","api"]',
    ) => [
      {
        name: "changes",
        conclusion: "success",
        steps: [
          { name: `Tested tree ${tree}`, conclusion: "success" },
          ...(planned === null
            ? []
            : [{ name: `Planned domains ${planned}`, conclusion: "success" }]),
          allFiles,
        ],
      },
      ...fullJobs().filter(
        (j) =>
          j.name !== "changes" &&
          (!j.name.startsWith("integration (") ||
            ["integration (db)", "integration (api)"].includes(j.name)),
      ),
    ];
    const narrowed = (jobs: Job[]) =>
      answer({ pulls: pr(), runs: runs(), jobs: { jobs } });

    test("same tree, same choice: reused on the chosen domains", () => {
      narrowed(narrowedJobs());
      const r = run({ SELECTED_DOMAINS: '["api","db"]' });
      expect(r.code).toBe(0);
      expect(r.outputs.reused).toBe("https://github.invalid/runs/11");
      expect(r.why).toContain('domains=["api","db"]');
    });

    test("same tree, another choice: runs everything", () => {
      narrowed(narrowedJobs());
      refused(
        run({ SELECTED_DOMAINS: '["db","api","worker"]' }),
        "did not run and pass: integration (sessions)",
      );
      // A chosen domain that did not pass is no evidence either.
      narrowed(
        narrowedJobs().map((j) =>
          j.name === "integration (api)"
            ? job(j.name, "Tests of this domain", "skipped")
            : j,
        ),
      );
      refused(
        run({ SELECTED_DOMAINS: '["api","db"]' }),
        "did not run and pass: integration (api)",
      );
    });

    test("another tree: runs everything", () => {
      narrowed(narrowedJobs(sha.siblingTree));
      refused(
        run({ SELECTED_DOMAINS: '["api","db"]' }),
        `tested tree ${sha.siblingTree?.slice(0, 12)}`,
      );
    });

    test("no record of the choice, or none from this push: runs everything", () => {
      for (const [planned, selected] of [
        [null, '["api","db"]'],
        ["", '["api","db"]'],
        ["db,api", '["api","db"]'],
        // A release or changelog commit, or a push whose diff chose nothing.
        ['["db","api"]', ""],
      ] as const) {
        narrowed(narrowedJobs(sha.tree, planned));
        refused(
          run({ SELECTED_DOMAINS: selected }),
          "did not run and pass: integration (sessions)",
        );
      }
    });

    test("a web-only choice keeps every planned domain", () => {
      narrowed(narrowedJobs(sha.tree, '["surface"]'));
      refused(
        run({ SELECTED_DOMAINS: '["surface"]' }),
        "did not run and pass: integration (sessions)",
      );
    });

    test("a malformed choice is an error", () => {
      hit();
      for (const selected of ["[]", "{}", "db", "[1]"]) {
        const r = run({ SELECTED_DOMAINS: selected });
        expect(r.code).toBe(2);
        expect(r.why).toContain("SELECTED_DOMAINS is not a JSON array");
      }
    });
  });

  test("a push of more than one commit runs everything", () => {
    hit();
    refused(run({ BEFORE_SHA: `${"0".repeat(39)}1` }), "more than one commit");
  });

  test("no PR, no successful run, or a failed lookup falls back", () => {
    hit();
    answer({ pulls: [] });
    refused(run(), "no pull request");
    hit();
    answer({ runs: runs(sha.head, "failure") });
    refused(run(), "no successful CI run");
    hit();
    answer({
      runs: {
        workflow_runs: [{ ...runs().workflow_runs[0], head_branch: "other" }],
      },
    });
    refused(run(), "no successful CI run");
    hit();
    answer({ fail: true });
    refused(run(), "could not look up");
    answer({ fail: false });
  });

  test.each([
    ["pulls", "could not look up the pull request"],
    ["runs", "could not list the PR's CI runs"],
    ["jobs", "could not read the jobs of run 11"],
  ] as const)("a failed %s lookup alone runs everything", (lookup, why) => {
    // Every other lookup answers: only this one fails.
    hit();
    answer({ fail: lookup });
    refused(run(), why);
    answer({ fail: false });
  });

  describe("two PR runs of the same head", () => {
    const at = (id: number) => ({
      ...runs().workflow_runs[0],
      id,
      html_url: `https://github.invalid/runs/${id}`,
    });
    const both = (older: string | undefined, newer: string | undefined) => {
      answer({
        pulls: pr(),
        runs: {
          // Out of order on purpose: the latest is picked by id, not by place.
          workflow_runs: [at(12), at(11)],
        },
        "jobs-11": { jobs: recorded([tested(older)]) },
        "jobs-12": { jobs: recorded([tested(newer)]) },
      });
    };
    afterEach(() => {
      for (const id of [11, 12])
        rmSync(join(fake, `jobs-${id}.json`), { force: true });
    });

    test("the latest run is the one judged: reused when it tested this tree", () => {
      both(sha.siblingTree, sha.tree);
      const r = run();
      expect(r.outputs.reused).toBe("https://github.invalid/runs/12");
      expect(r.why).toContain(`run=12 head=${sha.head}`);
    });

    test("the latest run is the one judged: not reused when only the older one tested this tree", () => {
      both(sha.tree, sha.siblingTree);
      refused(run(), `run 12 tested tree ${sha.siblingTree?.slice(0, 12)}`);
    });
  });

  test("a sharded domain is evidence only as its complete set of passed shards", () => {
    const sharded = (shards: Job[]) => [
      ...fullJobs().filter((j) => j.name !== "integration (db)"),
      ...shards,
    ];
    const shard = (name: string, conclusion = "success") =>
      job(`integration (db ${name})`, "Tests of this domain", conclusion);
    const all = [shard("1/3"), shard("2/3"), shard("3/3")];
    // This tree declares db as three shards.
    const env = {
      INTEGRATION_MATRIX: JSON.stringify(
        domains.flatMap((domain) =>
          domain === "db"
            ? ["1/3", "2/3", "3/3"].map((n) => ({ domain, name: `db ${n}` }))
            : [{ domain, name: domain }],
        ),
      ),
    };
    answer({
      pulls: pr(),
      runs: runs(),
      jobs: { jobs: sharded(all) },
    });
    expect(run(env).outputs.reused).toBe("https://github.invalid/runs/11");

    for (const jobs of [
      [shard("1/3"), shard("3/3")],
      [shard("1/3"), shard("2/3", "skipped"), shard("3/3")],
      [...all, shard("4/3")],
      [shard("1/2"), shard("2/3"), shard("3/3")],
      [...all, job("integration (db)", "Tests of this domain")],
      // Complete, but not the set this tree declares.
      [shard("1/2"), shard("2/2")],
      [job("integration (db)", "Tests of this domain")],
    ]) {
      answer({ jobs: { jobs: sharded(jobs) } });
      refused(run(env), "did not run and pass: integration (db)");
    }
    // And the other way: shards where this tree declares one job.
    answer({ jobs: { jobs: sharded(all) } });
    refused(run(), "did not run and pass: integration (db)");
  });

  test("a plan with tests and no integration matrix is malformed", () => {
    hit();
    for (const matrix of ["", "[]", "{}", '[{"domain":"db"}]', "nope"]) {
      const r = run({ INTEGRATION_MATRIX: matrix });
      expect(r.code).toBe(2);
      expect(r.why).toContain("INTEGRATION_MATRIX is not the planned matrix");
    }
    // Without tests there is no integration matrix to hold a run to.
    expect(run({ TESTS: "false", INTEGRATION_MATRIX: "" }).code).toBe(0);
  });

  test("a job that passed without running its suite is no evidence", () => {
    const jobs = fullJobs().map((j) =>
      j.name === "integration (api)"
        ? job("integration (api)", "Tests of this domain", "skipped")
        : j,
    );
    answer({
      pulls: pr(),
      runs: runs(),
      jobs: { jobs },
    });
    refused(run(), "integration (api)");
    const missing = fullJobs().filter((j) => j.name !== "integration (egress)");
    answer({ jobs: { jobs: missing } });
    refused(run(), "integration (egress)");
    // The push skips its own static job, so the PR's must have passed.
    for (const statics of [
      [],
      [{ ...job("check (static)"), conclusion: "failure" }],
    ]) {
      const jobs = [
        ...fullJobs().filter((j) => j.name !== "check (static)"),
        ...statics,
      ];
      answer({ jobs: { jobs } });
      refused(run(), "check (static)");
    }
  });

  describe("a web-only plan and the PR's unit parts", () => {
    const surface = JSON.stringify(["surface"]);
    const labels = ["packages", "unit: db", "unit: worker, web", "unit: other"];
    // What a main push plans: every part but the surface files.
    const planned = JSON.stringify(
      labels.map((part) => ({ part, unit: part })),
    );
    const web = (parts: string[]) => [
      ...fullJobs(),
      ...parts.map((part) => job(`check (${part})`, "Tests of this part")),
    ];

    test("needs at least one part that passed", () => {
      hit();
      refused(run({ DOMAINS: surface, UNIT_PARTS: planned }), "check (<part>)");
      answer({
        jobs: {
          jobs: [
            ...fullJobs(),
            job("check (packages)", "Tests of this part", "failure"),
          ],
        },
      });
      refused(
        run({ DOMAINS: surface, UNIT_PARTS: planned }),
        "check (packages) Tests of this part",
      );
    });

    test("reuses the parts the PR run had and runs the ones it lacked", () => {
      hit();
      answer({
        jobs: { jobs: web(["packages", "unit: worker, web", "unit: other"]) },
      });
      const r = run({ DOMAINS: surface, UNIT_PARTS: planned });
      expect(r.outputs.reused).toBe("https://github.invalid/runs/11");
      expect(JSON.parse(r.outputs.unit_parts ?? "null")).toEqual([
        { part: "unit: db", unit: "unit: db" },
      ]);
    });

    test("runs no part when the PR run had them all", () => {
      hit();
      answer({ jobs: { jobs: web(labels) } });
      const r = run({ DOMAINS: surface, UNIT_PARTS: planned });
      expect(r.outputs.reused).toBe("https://github.invalid/runs/11");
      expect(r.outputs.unit_parts).toBe("[]");
    });

    test("a plan that is not web-only plans no part", () => {
      hit();
      expect(run().outputs.unit_parts).toBe("");
    });

    test("a web-only plan without the unit matrix is malformed", () => {
      hit();
      for (const matrix of ["", "[]", "{}", '[{"unit":"x"}]', "nope"]) {
        const r = run({ DOMAINS: surface, UNIT_PARTS: matrix });
        expect(r.code).toBe(2);
        expect(r.why).toContain("UNIT_PARTS is not the planned unit matrix");
      }
    });
  });

  test("a documentation-only push has nothing to reuse", () => {
    hit();
    refused(run({ DOCS_ONLY: "true" }), "documentation-only");
  });

  test("a malformed plan is an error, not a fallback", () => {
    expect(run({ TESTS: "yes" }).code).toBe(2);
    expect(run({ DOMAINS: "db" }).code).toBe(2);
  });
});
