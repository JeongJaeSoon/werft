import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import {
  alwaysWith,
  assign,
  readJobs,
  selectDomains,
  WORKSPACE_QUOTA_SUITES,
} from "../.github/scripts/integration-jobs.ts";
import {
  filesUnder,
  ownPaths,
  reach,
  repoPaths,
  source,
  valueSpecs,
} from "../.github/scripts/reach.ts";
import { newList, selectByReach } from "../.github/scripts/select-observe.ts";
import { suiteFiles } from "../.github/scripts/test-files.ts";
import {
  partOf,
  reachedParts,
  withoutSurface,
} from "../.github/scripts/unit-part.ts";
import screenPrs from "./ci-plan.screen-prs.json";

const root = mkdtempSync(join(tmpdir(), "ci-plan-"));
const script = join(import.meta.dir, "../.github/scripts/ci-plan.sh");
afterAll(() => rmSync(root, { recursive: true, force: true }));

function git(repo: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: repo });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function put(repo: string, path: string, body: string) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), body);
}

function commit(repo: string) {
  git(repo, "add", ".");
  git(
    repo,
    "-c",
    "user.name=CI tests",
    "-c",
    "user.email=ci-tests@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
  return git(repo, "rev-parse", "HEAD");
}

function fixture(before: string[] = ["README.md"], after: string[] = []) {
  const repo = mkdtempSync(join(root, "repo-"));
  git(repo, "init", "--quiet", "--initial-branch=main");
  for (const path of before) put(repo, path, "before\n");
  const base = commit(repo);
  git(repo, "remote", "add", "origin", repo);
  for (const path of after) put(repo, path, "after\n");
  if (after.length > 0) commit(repo);
  const temporary = join(root, `temp-${repo.split("/").at(-1)}`);
  mkdirSync(temporary);
  return { repo, base, temporary, output: join(temporary, "output") };
}

/**
 * A `bun` that runs `selectObserve` (shell) for select-observe.ts and
 * `integrationJobs` for integration-jobs.ts, and is the real bun otherwise.
 */
function fakeBun(selectObserve: string, integrationJobs = "") {
  const directory = mkdtempSync(join(root, "bun-"));
  writeFileSync(
    join(directory, "bun"),
    [
      "#!/usr/bin/env bash",
      'case "$1" in',
      `  */select-observe.ts) ${selectObserve} ;;`,
      ...(integrationJobs
        ? [`  */integration-jobs.ts) ${integrationJobs} ;;`]
        : []),
      "esac",
      `exec ${JSON.stringify(process.execPath)} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return directory;
}

/** ci.yml's plan of a pull request (or `event`) with a `bun` from fakeBun. */
function planWith(
  bun: string,
  paths: string[],
  event = "pull_request",
  env: Record<string, string> = {},
) {
  return plan(
    fixture(undefined, paths),
    event,
    undefined,
    "main",
    "tagged",
    "",
    {
      PLAN_DOMAINS: "true",
      PATH: `${bun}:${Bun.env.PATH}`,
      ...env,
    },
  );
}

/** A `bun` on which select-observe.ts select fails. */
const SELECT_FAILS = "echo 'select-observe: no reach' >&2; exit 1";

/** A `gh` that answers every tag lookup the same way, or runs `script`. */
function fakeGh(answer: "tagged" | "untagged" | "down" | { script: string }) {
  const directory = mkdtempSync(join(root, "gh-"));
  const body =
    typeof answer === "object"
      ? answer.script
      : {
          // Every tag is on another commit than the one planned.
          tagged: `case "$*" in */git/ref/tags/*) echo "commit ${"e".repeat(40)}" ;; */releases*) echo v0.2.0 ;; esac`,
          // No tag (a confirmed 404) and no Release.
          untagged:
            'case "$*" in */git/ref/tags/*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;; esac',
          down: "echo 'gh: HTTP 502' >&2; exit 1",
        }[answer];
  writeFileSync(join(directory, "gh"), `#!/usr/bin/env bash\n${body}\n`, {
    mode: 0o755,
  });
  return directory;
}

function plan(
  f: ReturnType<typeof fixture>,
  event = "pull_request",
  base = f.base,
  baseRef = "main",
  gh: Parameters<typeof fakeGh>[0] = "tagged",
  head = "",
  env: Record<string, string> = {},
) {
  const result = Bun.spawnSync(["bash", script], {
    cwd: f.repo,
    env: {
      ...Bun.env,
      GITHUB_EVENT_NAME: event,
      BASE_SHA: base,
      BASE_REF: baseRef,
      BEFORE_SHA: base,
      GITHUB_REF: "refs/heads/main",
      RUNNER_TEMP: f.temporary,
      GITHUB_OUTPUT: f.output,
      GH_REPO: "owner/repo",
      HEAD_SHA: head,
      GITHUB_STEP_SUMMARY: join(f.temporary, "summary"),
      ...env,
      PATH: `${fakeGh(gh)}:${env.PATH ?? Bun.env.PATH}`,
    },
  });
  const written = existsSync(f.output) ? readFileSync(f.output, "utf8") : "";
  const {
    base: diffBase,
    dropped,
    selected,
    observed,
    compose_scenes: composeScenes,
    web_e2e: webE2e,
    test_ops: testOps,
    otel,
    k8s_levels: k8sLevels,
    planned_as: plannedAs,
    ...output
  } = Object.fromEntries(
    written
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")),
  );
  const summary = join(f.temporary, "summary");
  return {
    exitCode: result.exitCode,
    output,
    /** The base the plan diffed against; "" where it kept the full plan. */
    base: diffBase,
    /** Where the dropped push runs' changes were planned from (ci.yml only). */
    dropped,
    /** The domains a pull request with a main push's diff would run. */
    selected,
    /** What a pull request of CI files would select without them (shown only). */
    observed,
    summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
    /** Whether compose-scenes runs: tested on its own, below. */
    composeScenes,
    /** Whether web-e2e runs: tested on its own, below. */
    webE2e,
    /** Whether test-ops runs: tested on its own, below. */
    testOps,
    /** Whether otel-ingest runs: tested on its own, below. */
    otel,
    /** Whether k8s-smoke-levels runs: tested on its own, below. */
    k8sLevels,
    /** The event whose suites the run has: tested with manual runs, below. */
    plannedAs,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function mergePullRequest(f: ReturnType<typeof fixture>, base = f.base) {
  git(f.repo, "branch", "pull-request");
  git(f.repo, "switch", "--detach", base);
  git(
    f.repo,
    "-c",
    "user.name=CI tests",
    "-c",
    "user.email=ci-tests@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "merge",
    "--no-ff",
    "--no-edit",
    "pull-request",
  );
}

const allDomains = [
  "db",
  "sessions",
  "api",
  "surface",
  "storage",
  "docker",
  "egress",
  "worker",
  "policy",
];

const full = {
  tests: "true",
  product: "true",
  site: "true",
  quickstart: "true",
  docs_only: "false",
  docs_pages: "false",
  helm: "true",
  k8s: "true",
  domains: JSON.stringify(allDomains),
  ui_pack: "true",
};

/**
 * The full plan of a pull request that touches nothing k8s-smoke, the docs
 * site, the chart checks or the packed UI library build from.
 */
const shared = {
  ...full,
  k8s: "false",
  site: "false",
  helm: "false",
  ui_pack: "false",
};
/** A main push of such a path: it keeps every conditional job but the site. */
const pushShared = { ...full, k8s: "false", site: "false" };
/** Paths that keep k8s-smoke on a pull request (ci-plan.sh is_k8s_path). */
const K8S_PATHS = new Set([
  ".github/workflows/ci.yml",
  ".github/scripts/ci-plan.sh",
  ".github/actions/setup/README.md",
  "bun.lock",
  "deploy/helm/werft/values.yaml",
]);
/** Whether every conditional job runs for a path (ci-plan.sh is_ci_core_path). */
const isCore = (path: string) =>
  /^(\.github\/workflows\/ci\.yml$|\.github\/actions\/|\.github\/scripts\/ci-(plan|reuse)\.sh$|bun\.lock$)/.test(
    path,
  ) ||
  /(^|\/)package\.json$/.test(path) ||
  (!path.includes("/") && !path.endsWith(".md")) ||
  (path.includes("/") &&
    !/^changelog\.d\/[^/]+\.md$/.test(path) &&
    !/^(apps|packages|tests|docs|deploy|scripts|infra|\.github|\.claude)\//.test(
      path,
    ));
/** The plan of a pull request of one path, for the paths these tests use. */
function prPlan(path: string) {
  const on = (own: boolean) => (isCore(path) || own ? "true" : "false");
  return {
    ...full,
    k8s: K8S_PATHS.has(path) ? "true" : "false",
    docs_pages: path.startsWith("apps/docs/content/") ? "true" : "false",
    site: on(/^(apps\/docs|packages\/ui)\//.test(path)),
    helm: on(path.startsWith("deploy/helm/")),
    ui_pack: on(path.startsWith("packages/ui/")),
  };
}

test("prose-only PRs keep a small explicit plan", () => {
  const result = plan(fixture(undefined, ["docs/settings.md"]));
  expect(result.exitCode).toBe(0);
  expect(result.output).toEqual({
    tests: "false",
    product: "false",
    site: "false",
    quickstart: "false",
    docs_only: "true",
    docs_pages: "false",
    helm: "false",
    k8s: "false",
    domains: "[]",
    ui_pack: "false",
  });
});

describe("CHANGELOG.md", () => {
  const docsOnly = {
    tests: "false",
    product: "false",
    site: "false",
    quickstart: "false",
    docs_only: "true",
    docs_pages: "false",
    helm: "false",
    k8s: "false",
    domains: "[]",
    ui_pack: "false",
  };

  test("a pull request that only edits it takes the docs-only plan", () => {
    const result = plan(
      fixture(["README.md", "CHANGELOG.md"], ["CHANGELOG.md"]),
    );
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual(docsOnly);
  });

  test("a pull request that also edits code keeps the plan of the code", () => {
    const result = plan(
      fixture(["README.md", "CHANGELOG.md"], ["CHANGELOG.md", "packages/a.ts"]),
    );
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual({
      ...full,
      k8s: "false",
      site: "false",
      helm: "false",
      ui_pack: "false",
    });
  });

  test("only the root CHANGELOG.md counts", () => {
    const result = plan(fixture(undefined, ["packages/a/CHANGELOG.md"]));
    expect(result.exitCode).toBe(0);
    expect(result.output.docs_only).toBe("false");
  });

  test("a main push that adds a release heading keeps the full plan", () => {
    const f = fixture(["README.md"]);
    put(f.repo, "CHANGELOG.md", "# Changelog\n## v0.1.0\n");
    const base = commit(f.repo);
    put(f.repo, "CHANGELOG.md", "# Changelog\n## v0.2.0\n## v0.1.0\n");
    commit(f.repo);
    const result = plan(f, "push", base, "main", "untagged");
    expect(result.exitCode).toBe(0);
    expect(result.output.docs_only).toBe("false");
    expect(result.output.tests).toBe("true");
    expect(result.output.domains).toBe(JSON.stringify(allDomains));
  });
});

test("the full plan lists exactly the declared integration domains", () => {
  const matrix = readJobs(
    readFileSync(
      join(import.meta.dir, "../.github/integration-domains.yml"),
      "utf8",
    ),
  ).map((job) => job.domain);
  expect(JSON.parse(plan(fixture(), "push").output.domains ?? "null")).toEqual(
    matrix,
  );
});

describe("changelog fragments", () => {
  const fragment = "changelog.d/94S-1.md";
  const prose = {
    ...shared,
    tests: "false",
    product: "false",
    quickstart: "false",
    docs_only: "true",
    domains: "[]",
  };

  test("a pull request of fragments alone runs the documentation checks only", () => {
    for (const paths of [
      [fragment],
      [fragment, "changelog.d/94S-2.md", "docs/a.md"],
    ]) {
      const result = plan(fixture(undefined, paths));
      expect(result.exitCode).toBe(0);
      expect(result.output).toEqual(prose);
    }
  });

  test("a main push of a fragment alone plans no code job", () => {
    const result = plan(fixture(undefined, [fragment]), "push");
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual(prose);
  });

  test("a fragment next to code turns on no job its code does not", () => {
    for (const path of ["packages/db/src/a.ts", "apps/web/src/app.tsx"]) {
      expect(plan(fixture(undefined, [path, fragment])).output).toEqual(
        plan(fixture(undefined, [path])).output,
      );
    }
  });

  test("a push that deletes a fragment keeps the plan of an unknown path", () => {
    const f = fixture(["README.md", fragment]);
    rmSync(join(f.repo, fragment));
    commit(f.repo);
    const result = plan(f, "push");
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual(pushShared);
  });

  test("a release pull request that collects the fragments keeps the code jobs", () => {
    const f = fixture(["README.md", "CHANGELOG.md", fragment]);
    rmSync(join(f.repo, fragment));
    put(f.repo, "CHANGELOG.md", "# Changelog\n## v0.2.0\n");
    commit(f.repo);
    const result = plan(f);
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual({ ...full, k8s: "false" });
  });
});

test("a web-only PR drops the domains, chart jobs and guides no changed path reaches", () => {
  for (const path of ["apps/web/src/app.tsx"]) {
    const result = plan(fixture(undefined, [path, "docs/settings.md"]));
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual({
      tests: "true",
      product: "true",
      site: "false",
      quickstart: "false",
      docs_only: "false",
      docs_pages: "false",
      helm: "false",
      k8s: "false",
      domains: '["surface"]',
      ui_pack: "false",
    });
  }
});

test("a web-only PR still drops k8s-smoke for a path its list would match", () => {
  for (const path of ["apps/web/Dockerfile", "apps/web/package.json"]) {
    expect(plan(fixture(undefined, [path])).output.k8s).toBe("false");
  }
});

test("the egress proxy stays on the full plan: service-backed suites import it", () => {
  const result = plan(fixture(undefined, ["apps/egress-proxy/src/a.ts"]));
  expect(result.output).toEqual(shared);
});

test("any shared path next to a web change brings back everything", () => {
  for (const path of [
    "packages/core/src/a.ts",
    "apps/control-host/src/a.ts",
    "apps/worker/src/a.ts",
    "bun.lock",
    "package.json",
    "tests/a.test.ts",
    "deploy/helm/werft/values.yaml",
    "compose.yaml",
    "scripts/a.ts",
  ]) {
    expect(
      plan(fixture(undefined, ["apps/web/src/a.ts", path])).output,
    ).toEqual(prPlan(path));
  }
});

// Which paths each list holds: tests/ci-plan.paths.test.ts.
test("a pull request runs k8s-smoke for a path the kind install builds or runs, not for app code", () => {
  expect(plan(fixture(undefined, ["deploy/kind/up.sh"])).output).toEqual({
    ...shared,
    k8s: "true",
  });
  expect(plan(fixture(undefined, ["packages/db/src/a.ts"])).output).toEqual(
    shared,
  );
});

test("a main push runs the kind jobs for a k8s path and for a publish path, which a pull request leaves out", () => {
  // Alone: no other path may be what selects it.
  for (const path of ["deploy/kind/smoke.sh", "scripts/k8s-api.sh"]) {
    expect({
      path,
      k8s: plan(fixture(undefined, [path]), "push").output.k8s,
    }).toEqual({ path, k8s: "true" });
  }
  expect(plan(fixture(undefined, ["scripts/k8s-api.sh"])).output.k8s).toBe(
    "false",
  );
  const f = fixture(undefined, [
    "packages/db/src/a.ts",
    "apps/control-host/src/api/a.ts",
    // Generated from the API on most changes to it: image content, like source.
    "docs/api/index.html",
    "tests/a.test.ts",
  ]);
  expect(plan(f, "push").output).toEqual({
    ...full,
    site: "false",
    k8s: "false",
  });
});

describe("a main push after push runs ci.yml's main group cancelled", () => {
  const dropping: Record<string, string> = { PLAN_DROPPED: "true" };
  /** A docs-only push of main: what a push of docs/a.md plans by itself. */
  const docsPush = {
    tests: "false",
    product: "false",
    site: "false",
    quickstart: "false",
    docs_only: "true",
    docs_pages: "false",
    helm: "false",
    // Every main push of ci.yml runs the kind jobs.
    k8s: "true",
    domains: "[]",
    ui_pack: "false",
  };
  /**
   * What a dropped change outside the prose list adds to any push: its own PR
   * run may have left out domains, e2e and the guides by its paths.
   */
  const everySuite = {
    tests: "true",
    product: "true",
    quickstart: "true",
    docs_only: "false",
    domains:
      '["db","sessions","api","surface","storage","docker","egress","worker","policy"]',
  };
  /**
   * main: base, then one commit per entry of `chain` (oldest first, each
   * changing its path and with its push run as `run` says), then the pushed
   * head changing `head`. The push's before is the last chain commit.
   * `run` is what the script's --jq prints: "<status> <conclusion>".
   */
  function burst(
    chain: { path: string; run: string }[],
    env = dropping,
    head = "docs/a.md",
  ) {
    const f = fixture();
    const shas: string[] = [];
    for (const { path } of chain) {
      put(f.repo, path, "dropped\n");
      shas.push(commit(f.repo));
    }
    put(f.repo, head, "head\n");
    commit(f.repo);
    const lines = chain.flatMap(({ run }, i) => [
      `  *ci.yml/runs*head_sha=${shas[i]}*) echo '${run}' ;;`,
      `  *commits/${shas[i]}*) echo ${i === 0 ? f.base : shas[i - 1]} ;;`,
    ]);
    const script = [
      'case "$*" in',
      ...lines,
      `  *ci.yml/runs*head_sha=${f.base}*) echo 'completed success' ;;`,
      "  *) exit 0 ;;",
      "esac",
    ].join("\n");
    const before = shas.at(-1) ?? f.base;
    const result = plan(f, "push", before, "main", { script }, "", env);
    return { f, before, shas, result };
  }

  test("plans the jobs only a main push runs for the dropped commits' changes", () => {
    // A path only a main push runs k8s-smoke for, under a docs-only head.
    const { f, before, result } = burst([
      { path: "apps/worker/git-hooks/pre-push", run: "completed cancelled" },
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.base).toBe(before);
    expect(result.dropped).toBe(f.base);
    expect(result.output).toEqual({ ...docsPush, ...everySuite, k8s: "true" });
  });

  test("a dropped code change runs every suite under a docs-only or web-only head", () => {
    // Its PR run left out db, sessions and surface; the push that follows
    // would plan none or surface alone.
    for (const head of ["docs/a.md", "apps/web/src/a.tsx"]) {
      const { f, result } = burst(
        [{ path: "apps/worker/src/a.ts", run: "completed cancelled" }],
        dropping,
        head,
      );
      expect(result.exitCode).toBe(0);
      expect(result.dropped).toBe(f.base);
      expect(result.output).toMatchObject(everySuite);
      expect(result.stdout).toContain("A dropped change is not prose");
    }
  });

  test("a dropped code change names no pull request selection", () => {
    // The push carries what its PR run never saw: ci-reuse.sh must judge
    // every domain. The declared rules choose, which needs no reach.
    const env = {
      ...dropping,
      PLAN_DOMAINS: "true",
      PATH: `${fakeBun(SELECT_FAILS)}:${Bun.env.PATH}`,
    };
    const code = [{ path: "apps/worker/src/a.ts", run: "completed cancelled" }];
    const dropped = burst(code, env, "apps/worker/src/b.ts").result;
    expect(dropped.exitCode).toBe(0);
    expect(dropped.output).toMatchObject(everySuite);
    expect(dropped.selected).toBe("");
    const passed = burst(
      [{ path: "apps/worker/src/a.ts", run: "completed success" }],
      env,
      "apps/worker/src/b.ts",
    ).result;
    expect(passed.selected).toBe(
      '["api","storage","docker","egress","worker","policy"]',
    );
  });

  test("a dropped prose change leaves a docs-only push its own plan", () => {
    const { f, result } = burst([
      { path: "docs/b.md", run: "completed cancelled" },
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.dropped).toBe(f.base);
    expect(result.output).toEqual(docsPush);
  });

  test("walks past a commit with no run, an unfinished or a failed one, up to a passed run", () => {
    // A commit another push carried has no run; one per-commit run may still
    // be going when this one plans; a failed one may have run no job. None
    // proves its changes on main.
    const { f, result } = burst([
      { path: "deploy/helm/werft/values.yaml", run: "null null" },
      { path: "packages/ui/src/a.ts", run: "in_progress null" },
      { path: "apps/worker/git-hooks/pre-push", run: "completed failure" },
      { path: "docs/b.md", run: "completed startup_failure" },
      { path: "README.md", run: "completed cancelled" },
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.dropped).toBe(f.base);
    expect(result.output).toEqual({
      ...docsPush,
      ...everySuite,
      helm: "true",
      k8s: "true",
      ui_pack: "true",
    });
  });

  test("a push whose before's run passed keeps its own plan", () => {
    const { result } = burst([
      { path: "apps/worker/git-hooks/pre-push", run: "completed success" },
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.dropped).toBe("");
    expect(result.output).toEqual(docsPush);
  });

  test("a lookup that fails runs every job only a main push runs", () => {
    const f = fixture(["README.md"], ["docs/a.md"]);
    const result = plan(
      f,
      "push",
      f.base,
      "main",
      { script: 'case "$*" in *ci.yml/runs*) exit 1 ;; esac' },
      "",
      dropping,
    );
    expect(result.exitCode).toBe(0);
    expect(result.base).toBe(f.base);
    expect(result.dropped).toBe("unknown");
    expect(result.output).toEqual({
      ...docsPush,
      ...everySuite,
      helm: "true",
      k8s: "true",
      ui_pack: "true",
    });
    expect(result.stdout).toContain("lack a passed push run");
  });

  test("a walk out of time runs every job a main push plans by path", () => {
    const { result } = burst(
      [{ path: "README.md", run: "completed cancelled" }],
      { ...dropping, PLAN_DROPPED_SECONDS: "0" },
    );
    expect(result.exitCode).toBe(0);
    expect(result.dropped).toBe("unknown");
    expect(result.output).toEqual({
      ...docsPush,
      ...everySuite,
      helm: "true",
      k8s: "true",
      ui_pack: "true",
    });
  });

  test("a walk with one second left still looks up", () => {
    // The script counts whole seconds, so the only second can turn before the
    // lookup starts: one try of three has to get through.
    const tries = [1, 2, 3].map(
      () => burst([], { ...dropping, PLAN_DROPPED_SECONDS: "1" }).result,
    );
    expect(tries.some((result) => result.dropped !== "unknown")).toBe(true);
  });

  test("a lookup that stalls past the budget runs every job a main push plans by path", () => {
    const f = fixture(["README.md"], ["docs/a.md"]);
    const calls = join(f.temporary, "gh-calls");
    // A lookup that ignores TERM and answers late; a parent lookup would get
    // a commit to walk on to. The script counts whole seconds, so a budget of
    // one could already be spent before the first call on a slow runner; three
    // leaves that call two seconds however slow the start is.
    const script = [
      `echo "$*" >>${calls}`,
      'case "$*" in',
      "  *ci.yml/runs*) trap '' TERM; sleep 12; echo 'completed cancelled' ;;",
      `  *commits/*) echo ${f.base} ;;`,
      "esac",
    ].join("\n");
    const started = Date.now();
    const result = plan(f, "push", f.base, "main", { script }, "", {
      ...dropping,
      PLAN_DROPPED_SECONDS: "3",
    });
    expect(result.exitCode).toBe(0);
    expect(result.dropped).toBe("unknown");
    expect(result.output).toEqual({
      ...docsPush,
      ...everySuite,
      helm: "true",
      k8s: "true",
      ui_pack: "true",
    });
    // No call starts once the budget is spent.
    const made = readFileSync(calls, "utf8").trim().split("\n");
    expect(made.filter((call) => call.includes("ci.yml/runs"))).toHaveLength(1);
    expect(made.some((call) => call.includes("/commits/"))).toBe(false);
    // Where GNU timeout cuts the call itself (the runners): TERM, then KILL.
    // (3 s + 2 s here, well under the 12 s the stub sleeps.)
    if (Bun.which("timeout")) expect(Date.now() - started).toBeLessThan(10000);
  }, 30000);

  test("a lookup that answers within the budget keeps its own plan", () => {
    const f = fixture(["README.md"], ["docs/a.md"]);
    const script = [
      'case "$*" in',
      "  *ci.yml/runs*) sleep 1; echo 'completed success' ;;",
      "esac",
    ].join("\n");
    const result = plan(f, "push", f.base, "main", { script }, "", {
      ...dropping,
      PLAN_DROPPED_SECONDS: "3",
    });
    expect(result.exitCode).toBe(0);
    expect(result.dropped).toBe("");
    expect(result.output).toEqual(docsPush);
  });

  test("Images' plan (no PLAN_DROPPED) stays on the push's own range", () => {
    const { result } = burst(
      [{ path: "apps/worker/git-hooks/pre-push", run: "completed cancelled" }],
      {},
    );
    expect(result.exitCode).toBe(0);
    expect(result.dropped).toBe("");
    expect(result.output).toEqual({ ...docsPush, k8s: "false" });
  });

  test("only ci.yml's plan step sets PLAN_DROPPED", () => {
    const workflows = join(import.meta.dir, "../.github/workflows");
    const setting = readdirSync(workflows).filter((name) =>
      readFileSync(join(workflows, name), "utf8").includes("PLAN_DROPPED"),
    );
    expect(setting).toEqual(["ci.yml"]);
  });
});

describe("a main commit a release needs runs the kind jobs", () => {
  const changelog = (...versions: string[]) =>
    ["# Changelog", ...versions.map((v) => `## ${v}`), ""].join("\n");
  /** A push of `path` onto a main whose CHANGELOG already holds `before`. */
  function push(
    before: string[],
    gh: Parameters<typeof fakeGh>[0],
    path = "packages/db/src/a.ts",
    after = before,
  ) {
    const f = fixture();
    put(f.repo, "CHANGELOG.md", changelog(...before));
    const base = commit(f.repo);
    if (gh === "tagged") git(f.repo, "tag", before[0] ?? "");
    put(f.repo, "CHANGELOG.md", changelog(...after));
    put(f.repo, path, "after\n");
    commit(f.repo);
    const result = plan(f, "push", base, "main", gh);
    expect(result.exitCode).toBe(0);
    return result.output.k8s;
  }

  test("the push that adds the version heading", () => {
    expect(
      push(["v0.1.0"], "untagged", "docs/a.md", ["v0.2.0", "v0.1.0"]),
    ).toBe("true");
  });

  test("a heading added below the top one", () => {
    expect(
      push(["v0.2.0"], "untagged", "packages/a.ts", ["v0.2.0", "v0.1.1"]),
    ).toBe("true");
  });

  test("a later push while that version has no tag, a docs-only one too", () => {
    for (const path of [
      "packages/db/src/a.ts",
      "docs/a.md",
      "changelog.d/94S-1.md",
    ]) {
      expect(push(["v0.2.0"], "untagged", path)).toBe("true");
    }
  });

  test("a failed lookup, or a heading that is no version", () => {
    expect(push(["v0.2.0"], "down")).toBe("true");
    expect(push(["vNext"], "tagged")).toBe("true");
  });

  test("not an ordinary push after the release is tagged", () => {
    expect(push(["v0.2.0"], "tagged")).toBe("false");
    expect(push(["v0.2.0"], "tagged", "docs/a.md")).toBe("false");
    expect(push(["v0.2.0"], "tagged", "changelog.d/94S-1.md")).toBe("false");
  });
});

describe("compose-scenes", () => {
  test.each([
    ["apps/egress-proxy/src/a.ts", "true"],
    ["packages/system/src/ip-address.ts", "true"],
    ["apps/worker/src/session-checkpoints.ts", "true"],
    ["packages/storage/src/checkpoint-objects.ts", "true"],
    ["packages/db/src/sessions/pause-control.ts", "true"],
    ["packages/platform/src/checkpoints/checkpoint-restore.ts", "true"],
    ["infra/compose.core.yml", "true"],
    ["scripts/verify/down.sh", "true"],
    ["tests/compose-scenes/egress.scene.ts", "true"],
    ["apps/worker/src/session-checkpoints.test.ts", "false"],
    ["apps/worker/src/conversation/turn-runner.ts", "false"],
    ["packages/adapters/execution/kubernetes/src/backend.ts", "false"],
    [".github/workflows/ci.yml", "false"],
    ["packages/db/package.json", "false"],
    ["apps/web/src/a.tsx", "false"],
    ["packages/db/src/a.ts", "false"],
    ["docs/a.md", "false"],
  ])("a pull request of %s plans it: %s", (path, planned) => {
    expect(plan(fixture(undefined, [path])).composeScenes).toBe(planned);
  });
});

describe("k8s-smoke-levels", () => {
  test.each([
    // The check's own command starts no other kind job.
    ["apps/control-host/src/cli/isolation-check-vm.ts", "true", "false"],
    ["packages/platform/src/agents/security-level.ts", "true", "false"],
    ["packages/adapters/execution/kubernetes/src/specs.ts", "true", "true"],
    ["packages/platform/src/scheduler/docker-gate.ts", "true", "true"],
    ["deploy/helm/werft/templates/isolation-check-vm.yaml", "true", "true"],
    ["deploy/kind/smoke.sh", "true", "true"],
    ["deploy/kind/upgrade.sh", "false", "true"],
    ["deploy/helm/render-check.ts", "false", "true"],
    [
      "packages/adapters/execution/kubernetes/src/specs.test.ts",
      "false",
      "true",
    ],
    ["apps/control-host/Dockerfile", "false", "true"],
    [".github/workflows/ci.yml", "false", "true"],
    ["packages/db/src/a.ts", "false", "false"],
    ["docs/a.md", "false", "false"],
  ])(
    "a pull request of %s plans it: %s, and k8s-smoke: %s",
    (path, levels, core) => {
      const result = plan(fixture(undefined, [path]));
      expect([result.k8sLevels, result.output.k8s]).toEqual([levels, core]);
    },
  );
});

describe("the heavy jobs of a main push and a manual run", () => {
  const heavy = (result: ReturnType<typeof plan>) => ({
    k8s: result.output.k8s,
    k8sLevels: result.k8sLevels,
    composeScenes: result.composeScenes,
    webE2e: result.webE2e,
    testOps: result.testOps,
    otel: result.otel,
  });
  const every = {
    k8s: "true",
    k8sLevels: "true",
    composeScenes: "true",
    webE2e: "true",
    testOps: "true",
    otel: "true",
  };
  const none = {
    k8s: "false",
    k8sLevels: "false",
    composeScenes: "false",
    webE2e: "false",
    testOps: "false",
    otel: "false",
  };

  test("a push plans k8s-smoke alone, and all of them when a release needs the commit", () => {
    const push = (
      gh: Parameters<typeof fakeGh>[0],
      path: string,
      env: Record<string, string> = { PLAN_DROPPED: "true" },
    ) => {
      const f = fixture();
      put(f.repo, "CHANGELOG.md", "# Changelog\n## v0.2.0\n");
      const base = commit(f.repo);
      if (gh === "tagged") git(f.repo, "tag", "v0.2.0");
      put(f.repo, path, "after\n");
      commit(f.repo);
      const result = plan(f, "push", base, "main", gh, "", env);
      expect(result.exitCode).toBe(0);
      return heavy(result);
    };
    for (const path of [
      "apps/web/src/app.tsx",
      "apps/worker/src/a.ts",
      "apps/control-host/src/ingest/listener.ts",
      "deploy/helm/werft/values.yaml",
      "docs/a.md",
    ]) {
      expect(push("tagged", path)).toEqual({ ...none, k8s: "true" });
      expect(push("untagged", path)).toEqual(every);
      // A lookup that fails counts as a release.
      expect(push("down", path)).toEqual(every);
    }
    // images.yml plans the chart publish from k8s, so it stays by path there.
    expect(push("tagged", "docs/a.md", {})).toEqual(none);
    // Sixteen plans, each a chain of git processes.
  }, 30_000);

  test("a manual run plans all of them", () => {
    expect(
      heavy(plan(fixture(undefined, ["docs/a.md"]), "workflow_dispatch")),
    ).toEqual(every);
  });
});

describe("web-e2e", () => {
  test.each([
    ["apps/web/src/routes/members.tsx", "true"],
    ["packages/ui/src/a.tsx", "true"],
    ["packages/react/src/components/a.tsx", "true"],
    ["apps/web/package.json", "true"],
    ["tests/web-e2e/console.web.ts", "true"],
    ["tests/web-snapshots/baseline/en-US/1440/home.png", "true"],
    ["packages/client/src/a.ts", "false"],
    ["packages/contracts/src/a.ts", "false"],
    ["packages/core/src/a.ts", "false"],
    [".github/workflows/ci.yml", "false"],
    ["bun.lock", "false"],
    ["apps/worker/src/a.ts", "false"],
    ["packages/db/src/a.ts", "false"],
    ["docs/a.md", "false"],
  ])("a pull request of %s plans it: %s", (path, planned) => {
    expect(plan(fixture(undefined, [path])).webE2e).toBe(planned);
  });

  test("of six merged pull requests, only the one that changed the session blocks plans it", () => {
    const planned = Object.entries(screenPrs).map(([number, files]) => {
      const f = fixture(["README.md", ...files.removed], files.changed);
      if (files.removed.length > 0) {
        // One commit on the base: the plan diffs only against a parent.
        for (const path of files.removed) rmSync(join(f.repo, path));
        git(f.repo, "reset", "--soft", f.base);
        commit(f.repo);
      }
      const result = plan(f);
      expect(result.exitCode).toBe(0);
      return [number, result.webE2e];
    });
    expect(Object.fromEntries(planned)).toEqual({
      "4194": "true",
      "4195": "false",
      "4196": "false",
      "4199": "false",
      "4210": "false",
      "4212": "false",
    });
  });
});

describe("test-ops", () => {
  test.each([
    ["scripts/test-ops.sh", "true"],
    ["scripts/verify-restore.sh", "true"],
    ["scripts/lib/checkpoint-pins-cli.ts", "true"],
    ["scripts/lib/upgrade-migrations.ts", "true"],
    ["infra/compose.test-ops.s3.yml", "true"],
    ["infra/test-ops.env.example", "true"],
    ["tests/test-ops.test.ts", "true"],
    ["apps/web/src/a.tsx", "false"],
    ["packages/storage/src/checkpoint-objects.ts", "false"],
    ["packages/db/src/a.ts", "false"],
    ["tests/test-ops-bundle.test.ts", "false"],
    [".github/workflows/ci.yml", "false"],
    ["bun.lock", "false"],
    ["docs/a.md", "false"],
  ])("a pull request of %s plans it: %s", (path, planned) => {
    expect(plan(fixture(undefined, [path])).testOps).toBe(planned);
  });
});

test.each([
  "apps/control-host/src/ingest/listener.ts",
  "tests/otel-ingest/ingest.scene.ts",
  ".github/workflows/ci.yml",
])("no pull request plans otel-ingest, one of %s neither", (path) => {
  expect(plan(fixture(undefined, [path])).otel).toBe("false");
});

test("both workflows give the plan what the release lookup needs", () => {
  for (const [file, job] of [
    ["ci.yml", "changes"],
    ["images.yml", "plan"],
  ] as const) {
    const workflow = Bun.YAML.parse(
      readFileSync(join(import.meta.dir, "../.github/workflows", file), "utf8"),
    ) as {
      jobs: Record<
        string,
        { steps: { id?: string; env?: Record<string, string> }[] }
      >;
    };
    expect(
      workflow.jobs[job]?.steps.find((step) => step.id === "plan")?.env,
    ).toMatchObject({
      GH_REPO: "$" + "{{ github.repository }}",
      GH_TOKEN: "$" + "{{ github.token }}",
      HEAD_SHA: "$" + "{{ github.event.pull_request.head.sha }}",
    });
  }
});

test("site content keeps the current docs and assembly chain", () => {
  const result = plan(fixture(undefined, ["apps/docs/content/docs/intro.mdx"]));
  expect(result.exitCode).toBe(0);
  expect(result.output.site).toBe("true");
  expect(result.output.product).toBe("false");
});

describe("the docs page tests", () => {
  const page = "apps/docs/content/docs/intro.mdx";

  test("a docs-only PR runs them through docs-checks as before", () => {
    const result = plan(fixture(undefined, [page]));
    expect(result.output.docs_only).toBe("true");
    expect(result.output.docs_pages).toBe("false");
  });

  test("a PR of code and docs pages runs them too", () => {
    for (const code of ["apps/web/src/app.tsx", "packages/db/src/query.ts"]) {
      const result = plan(fixture(undefined, [code, page]));
      expect(result.exitCode).toBe(0);
      expect(result.output.docs_only).toBe("false");
      expect(result.output.tests).toBe("true");
      expect(result.output.docs_pages).toBe("true");
    }
  });

  test("a PR of code alone, or of code and other prose, does not", () => {
    for (const paths of [
      ["apps/web/src/app.tsx"],
      ["apps/web/src/app.tsx", "docs/settings.md", "changelog.d/94S-1.md"],
    ]) {
      const result = plan(fixture(undefined, paths));
      expect(result.output.docs_only).toBe("false");
      expect(result.output.docs_pages).toBe("false");
    }
  });

  test("a main push runs every domain, so it plans no extra docs job", () => {
    const result = plan(
      fixture(undefined, ["apps/web/src/app.tsx", page]),
      "push",
    );
    expect(result.output.docs_pages).toBe("false");
  });
});

test("executable guides keep quickstart even in a docs-only PR", () => {
  for (const path of [
    "docs/quickstart.md",
    "apps/docs/content/docs/getting-started/quickstart.mdx",
    "apps/docs/content/docs/reference/api-guide.mdx",
  ]) {
    const result = plan(fixture(undefined, [path]));
    expect(result.exitCode).toBe(0);
    expect(result.output.quickstart).toBe("true");
    expect(result.output.docs_only).toBe("true");
  }
});

test("mixed, unknown, workflow and dependency changes always use the full plan", () => {
  // Which paths are prose: tests/ci-plan.paths.test.ts.
  for (const path of [
    "packages/db/src/query.ts",
    ".github/workflows/ci.yml",
    "apps/docs/next.config.ts",
  ]) {
    const result = plan(fixture(undefined, ["docs/settings.md", path]));
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual(prPlan(path));
  }
});

test("manual and empty PR diffs use the full plan; main delegates the site", () => {
  for (const event of ["push", "workflow_dispatch", "pull_request"]) {
    const result = plan(fixture(), event);
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual(
      event === "push" ? { ...full, site: "false" } : full,
    );
  }
});

describe("a manual run of a branch", () => {
  const manual = (f: ReturnType<typeof fixture>, compare: string) =>
    plan(f, "workflow_dispatch", "", "", { script: compare }, "", {
      PLAN_BRANCH: "true",
    });

  test("is planned as its pull request, from where it left main", () => {
    for (const path of ["docs/settings.md", "packages/db/src/query.ts"]) {
      const f = fixture(undefined, [path]);
      const own = plan(f);
      // A second commit: the first parent is not where the branch left main.
      put(f.repo, path, "again\n");
      commit(f.repo);
      const result = manual(
        f,
        `[ "$2" = "repos/owner/repo/compare/main...${git(f.repo, "rev-parse", "HEAD")}" ] && echo ${f.base}`,
      );
      expect(result.output).toEqual(own.output);
      expect(result.base).toBe(f.base);
      expect(result.plannedAs).toBe("pull_request");
    }
  });

  test("runs everything when where it left main cannot be read", () => {
    for (const compare of [
      "exit 1",
      "echo null",
      "exit 0",
      `echo ${"a".repeat(40)}`,
    ]) {
      const result = manual(fixture(undefined, ["docs/a.md"]), compare);
      expect(result.exitCode).toBe(0);
      expect(result.output).toEqual(full);
      expect(result.plannedAs).toBe("workflow_dispatch");
    }
  });
});

test("planning in a full clone leaves it full", () => {
  const f = fixture(undefined, ["docs/a.md"]);
  put(f.repo, "docs/b.md", "after\n");
  commit(f.repo);
  expect(plan(f, "push").exitCode).toBe(0);
  expect(git(f.repo, "rev-parse", "--is-shallow-repository")).toBe("false");
});

test("stacked or unknown PR bases keep full validation before retargeting", () => {
  for (const baseRef of ["feature/code", ""]) {
    const f = fixture(undefined, ["docs/prose.md"]);
    expect(plan(f, "pull_request", f.base, baseRef).output).toEqual(full);
  }
});

test("an empty diff with a matching checkout parent keeps full validation", () => {
  const f = fixture(undefined, ["docs/prose.md"]);
  git(f.repo, "revert", "--no-commit", "HEAD");
  commit(f.repo);
  mergePullRequest(f);
  expect(git(f.repo, "diff", "--name-only", f.base, "HEAD")).toBe("");
  expect(plan(f).output).toEqual(full);
});

test("a later prose commit cannot hide code already in the PR", () => {
  const f = fixture(undefined, ["packages/a.ts"]);
  put(f.repo, "docs/settings.md", "prose\n");
  commit(f.repo);
  mergePullRequest(f);
  expect(plan(f).output).toEqual(shared);
});

test("a merge checkout keeps multi-commit prose PRs eligible", () => {
  const f = fixture(undefined, ["docs/first.md"]);
  put(f.repo, "docs/second.md", "prose\n");
  commit(f.repo);
  mergePullRequest(f);
  expect(plan(f).output.docs_only).toBe("true");
});

/**
 * A PR opened on f.base whose later push GitHub merged onto a newer main
 * (actualBase) that changed packages/a.ts, which the PR changes back: the
 * stale event base sees only docs/prose.md.
 */
function staleBaseMerge() {
  const path = "packages/a.ts";
  const f = fixture(["README.md", path], [path]);
  const actualBase = git(f.repo, "rev-parse", "HEAD");
  put(f.repo, path, "before\n");
  put(f.repo, "docs/prose.md", "prose\n");
  const head = commit(f.repo);
  mergePullRequest(f, actualBase);
  expect(git(f.repo, "diff", "--name-only", f.base, "HEAD")).toBe(
    "docs/prose.md",
  );
  return { f, actualBase, head };
}

test("an event base that differs from the checkout parent uses full validation", () => {
  const { f, actualBase, head } = staleBaseMerge();
  for (const other of ["", f.base, actualBase]) {
    const result = plan(f, "pull_request", f.base, "main", "tagged", other);
    expect(result.output).toEqual(full);
    expect(result.base).toBe("");
    expect(result.stdout).toContain("keeping full validation");
  }
  // The PR head itself as the checkout: no merge to read a parent from.
  git(f.repo, "switch", "--quiet", "--detach", head);
  expect(
    plan(f, "pull_request", f.base, "main", "tagged", head).output,
  ).toEqual(full);
});

test("GitHub's merge of the event head diffs against its first parent", () => {
  const { f, actualBase, head } = staleBaseMerge();
  const result = plan(f, "pull_request", f.base, "main", "tagged", head);
  expect(result.exitCode).toBe(0);
  expect(result.output).toEqual(shared);
  expect(result.base).toBe(actualBase);
  expect(result.stdout).toContain(
    `Merge parents: HEAD^1=${actualBase} HEAD^2=${head} head=${head} event base=${f.base}`,
  );
  const prose = fixture(undefined, ["docs/first.md"]);
  const mainAhead = git(prose.repo, "rev-parse", "HEAD");
  git(prose.repo, "switch", "--quiet", "--detach", prose.base);
  put(prose.repo, "docs/second.md", "prose\n");
  const proseHead = commit(prose.repo);
  mergePullRequest(prose, mainAhead);
  const docs = plan(
    prose,
    "pull_request",
    prose.base,
    "main",
    "tagged",
    proseHead,
  );
  expect(docs.output.docs_only).toBe("true");
  expect(docs.base).toBe(mainAhead);
});

test("a main push diffs its before whatever the checkout's parents are", () => {
  const { f, head } = staleBaseMerge();
  const result = plan(f, "push", f.base, "main", "tagged", head);
  expect(result.base).toBe(f.base);
  expect(result.output.docs_only).toBe("true");
  expect(result.stdout).not.toContain("Merge parents");
});

test("renames and deletions classify the old path as well as the new one", () => {
  const f = fixture(["packages/a.ts"]);
  mkdirSync(join(f.repo, "docs"));
  git(f.repo, "mv", "packages/a.ts", "docs/renamed.md");
  commit(f.repo);
  expect(plan(f).output).toEqual(shared);
  const deleted = fixture(["README.md", "docs/settings.md"]);
  git(deleted.repo, "rm", "docs/settings.md");
  commit(deleted.repo);
  expect(plan(deleted).output.docs_only).toBe("true");
});

test("spaces, quotes and newlines in paths stay data", () => {
  const f = fixture(undefined, ["docs/space ' quote\nname.md"]);
  const result = plan(f);
  expect(result.exitCode).toBe(0);
  expect(result.output.docs_only).toBe("true");
});

test("invalid bases and failed fetches fail before publishing any plan", () => {
  const invalid = fixture(undefined, ["docs/intro.md"]);
  const result = plan(invalid, "pull_request", "--upload-pack=unexpected");
  expect(result.exitCode).not.toBe(0);
  expect(result.output).toEqual({});
  const missing = fixture(undefined, ["docs/intro.md"]);
  git(missing.repo, "remote", "set-url", "origin", join(root, "missing"));
  const failed = plan(missing, "pull_request", "1".repeat(40));
  expect(failed.exitCode).not.toBe(0);
  expect(failed.output).toEqual({});
});

test("a main push whose before cannot be read keeps the full plan", () => {
  const f = fixture(undefined, ["docs/intro.md"]);
  for (const base of ["not-a-sha", "1".repeat(40)]) {
    const result = plan(f, "push", base);
    expect(result.exitCode).toBe(0);
    expect(result.output).toEqual({ ...full, site: "false" });
  }
});

test("main push plans the entire before-to-head range, including multiple commits", () => {
  const docs = fixture(undefined, ["docs/first.md"]);
  put(docs.repo, "docs/second.md", "prose\n");
  commit(docs.repo);
  expect(plan(docs, "push").output.docs_only).toBe("true");
  const mixed = fixture(undefined, ["packages/core/src/a.ts"]);
  put(mixed.repo, "docs/second.md", "prose\n");
  commit(mixed.repo);
  expect(plan(mixed, "push").output).toEqual(pushShared);
});

test("new main branch and manual runs retain full validation", () => {
  const f = fixture(undefined, ["docs/intro.md"]);
  expect(plan(f, "push", "0".repeat(40)).output).toEqual({
    ...full,
    site: "false",
  });
  expect(plan(f, "workflow_dispatch").output).toEqual(full);
  expect(plan(f, "schedule").output).toEqual(full);
});

test("main site content stays delegated while PR and manual site validation remain planned", () => {
  const paths = ["apps/docs/content/docs/intro.mdx"];
  expect(plan(fixture(undefined, paths), "push").output.site).toBe("false");
  expect(plan(fixture(undefined, paths)).output.site).toBe("true");
  expect(plan(fixture(undefined, paths), "workflow_dispatch").output.site).toBe(
    "true",
  );
});

/** The is_*_path functions of ci-plan.sh, run on each path: the paths it accepts. */
function accepted(fn: string, paths: string[]) {
  const body = readFileSync(script, "utf8");
  const defs = [...body.matchAll(/^is_[a-z0-9_]+\(\) \{\n[\s\S]*?^\}$/gm)]
    .map(([def]) => def)
    .join("\n");
  const out = Bun.spawnSync(
    [
      "bash",
      "-c",
      `${defs}\nwhile IFS= read -r p; do ${fn} "$p" && printf '%s\\n' "$p"; done`,
    ],
    { stdin: new TextEncoder().encode(`${paths.join("\n")}\n`) },
  );
  return new Set(out.stdout.toString().split("\n").filter(Boolean));
}

/** What the steps of these ci.yml jobs name: scripts they run, cache keys, -f values. */
function stepPaths(...jobs: string[]) {
  const workflow = Bun.YAML.parse(
    readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8"),
  ) as { jobs: Record<string, { steps: unknown[] }> };
  return jobs.flatMap((id) =>
    repoPaths(JSON.stringify(workflow.jobs[id]?.steps ?? [])),
  );
}

test.each([
  // The job's own files, and what its steps name (ci.yml).
  ["is_site_path", ["docs"], () => source("apps/docs")],
  ["is_helm_path", ["helm-chart"], () => filesUnder("deploy/helm")],
  ["is_ui_pack_path", ["ui-pack"], () => source("packages/ui")],
] as const)("%s names every path its job's files reach", (fn, jobs, own) => {
  const named = stepPaths(...jobs);
  // A directory a step names counts whole: its files are what the job reads.
  const entries = [
    ...own(),
    ...named.flatMap((path) =>
      path.endsWith("/") ? source(path.slice(0, -1)) : [path],
    ),
  ];
  const reached = reach(entries);
  const ok = accepted(fn, reached);
  expect(reached.filter((path) => !ok.has(path))).toEqual([]);
});

// A new package the console imports has to be sorted here: into is_web_path, or
// into the ones only the daily run and the release's push cover.
test("is_web_path leaves out only the core paths and what the console does not draw with", () => {
  const reached = reach([
    ...source("apps/web"),
    ...source("tests/web-e2e"),
    ...source("tests/web-snapshots"),
    ...stepPaths("web-e2e", "web-snapshots").filter((p) => !p.endsWith("/")),
  ]);
  const own = accepted("is_web_path", reached);
  const core = accepted("is_ci_core_path", reached);
  expect(
    reached.filter(
      (path) =>
        !own.has(path) &&
        !core.has(path) &&
        !/^packages\/(client|contracts|core|system)\//.test(path),
    ),
  ).toEqual([]);
});

// What the proxy and the saving of a workspace load has to be sorted: into
// is_compose_scenes_path, or here, as nothing its scenes guard.
test("is_compose_scenes_path leaves out of the proxy and the workspace's saving only what its scenes do not guard", () => {
  const reached = reach(
    [
      "apps/egress-proxy/src/main.ts",
      "apps/worker/src/session-checkpoints.ts",
      "apps/worker/src/worker-host-capture.ts",
    ],
    { precision: "file" },
  ).filter((path) => /\/src\/.*\.ts$/.test(path));
  const own = accepted("is_compose_scenes_path", reached);
  expect(
    reached
      .filter(
        (path) => !own.has(path) && !path.startsWith("packages/contracts/"),
      )
      .map((path) => path.replace("packages/", "").replace("/src/", " "))
      .sort(),
  ).toEqual([
    "runtime-core agent-run.ts",
    "runtime-core app-error.ts",
    "runtime-core approval.ts",
    "runtime-core commit-attribution.ts",
    "runtime-core egress-trace.ts",
    "runtime-core events.ts",
    "runtime-core extension-bundle-archive.ts",
    "runtime-core features.ts",
    "runtime-core image-runtime.ts",
    "runtime-core index.ts",
    "runtime-core instruction-files.ts",
    "runtime-core message-of.ts",
    "runtime-core module.ts",
    "runtime-core platform-mcp.ts",
    "runtime-core sha256.ts",
    "system approval-input-hash.ts",
    "system aside-thread.ts",
    "system breathe.ts",
    "system canonical-json.ts",
    "system company-rules.ts",
    "system file-scan.ts",
    "system fresh-lookup.ts",
    "system git-runner.ts",
    "system index.ts",
    "system log-forward.ts",
    "system log-record.ts",
    "system mcp-confirm.ts",
    "system package-advisories.ts",
    "system redaction.ts",
    "system secret-filter.ts",
    "system secret-lines.ts",
    "system secret-mask-aside.ts",
    "system secret-mask-thread.ts",
    "system secret-mask.ts",
    "system secret-rules.ts",
    "system secret-scrubber.ts",
    "system storable-json.ts",
    "system text-language.ts",
    "system trace-id.ts",
    "system unseen-text.ts",
    "system values-after-names.ts",
    "system web-addresses.ts",
    "system wire-values.ts",
    "system workspace-check.ts",
  ]);
});

// Named in the scripts, and not what they run from the checkout.
const NOT_RUN_BY_TEST_OPS = [
  // Run inside the release's image, which has its own copy.
  "apps/control-host/src/main.ts",
  "apps/worker/src/image-runtime.ts",
  // Only in what verify-restore.sh prints.
  "tests/e2e/restore-resume.sh",
];

/**
 * The files scripts/test-ops.sh names, and those the scripts and compose files
 * among them name in turn: a script from the repository root or its own
 * directory, a compose file from its own (what it names from the root runs in
 * an image). A name put together from a variable other than the store's is not
 * read.
 */
function namedByTestOps() {
  const named = new Set(["scripts/test-ops.sh"]);
  // A Set hands out what is added to it while it is walked.
  for (const path of named) {
    if (!/\.(sh|ya?ml)$/.test(path)) continue;
    const here = dirname(path);
    const text = readFileSync(
      join(import.meta.dir, "..", path),
      "utf8",
    ).replace(/^\s*#.*$/gm, "");
    const names = path.endsWith(".sh")
      ? ["localstack", "s3"].map((store) =>
          text
            .replaceAll('$(dirname "${BASH_SOURCE[0]}")/', ` ${here}/`)
            .replaceAll("${STORE}", store)
            .replace(/\$\{?\w+\}?\//g, " "),
        )
      : [...text.matchAll(/(?<![\w./-])[\w./-]+\.\w+/g)].map(([spec]) =>
          join(here, spec),
        );
    for (const found of repoPaths(names.join("\n")))
      if (!found.endsWith("/") && !NOT_RUN_BY_TEST_OPS.includes(found))
        named.add(found);
  }
  return [...named].filter((path) => !path.startsWith("packages/"));
}

// What the installation scripts start to run or read, and what those and the
// suite start to import, has to be put into is_test_ops_path; only the
// packages are the daily run's.
test("is_test_ops_path leaves out only the packages of what its suite and scripts name and load", () => {
  const shell = namedByTestOps();
  // One each way a path is written: from the root, beside the script, through
  // another script, by the store's name, and in a compose file.
  expect(shell).toEqual(
    expect.arrayContaining([
      "scripts/lib/upgrade-migrations.ts",
      "scripts/lib/backup-lib.sh",
      "scripts/lib/verify-rows.ts",
      "infra/compose.test-ops.s3.yml",
      "infra/localstack/init/10-create-resources.sh",
    ]),
  );
  const loaded = reach(
    ["tests/test-ops.test.ts", ...shell.filter((path) => path.endsWith(".ts"))],
    { precision: "file" },
  ).filter((path) => !path.startsWith("packages/") && !path.endsWith("/"));
  const all = [...new Set([...shell, ...loaded])];
  const own = accepted("is_test_ops_path", all);
  expect(all.filter((path) => !own.has(path))).toEqual([]);
});

describe("another workflow's file", () => {
  test("a pull request of one runs no conditional job and every domain; a main push runs them", () => {
    const paths = [".github/workflows/k8s-upgrade.yml"];
    const result = plan(fixture(undefined, paths));
    expect(result.output).toEqual(shared);
    const { composeScenes, otel, webE2e } = result;
    expect([composeScenes, otel, webE2e]).toEqual(["false", "false", "false"]);

    const push = plan(
      fixture(undefined, paths),
      "push",
      undefined,
      "main",
      "tagged",
      "",
      { PLAN_DROPPED: "true" },
    );
    expect(push.output).toEqual({ ...pushShared, k8s: "true" });
  });

  test.each([
    ".github/workflows/ci.yml",
    ".github/actions/image-cache/action.yml",
    ".github/scripts/ci-plan.sh",
    ".github/scripts/ci-reuse.sh",
  ])(
    "beside %s, the docs site, the chart, the packed UI library and every domain run",
    (core) => {
      const result = plan(
        fixture(undefined, [".github/workflows/k8s-upgrade.yml", core]),
      );
      expect(result.output).toMatchObject({
        site: "true",
        helm: "true",
        ui_pack: "true",
        domains: full.domains,
      });
    },
  );

  test("beside integration-domains.yml, every domain runs", () => {
    const paths = [
      ".github/workflows/k8s-upgrade.yml",
      ".github/integration-domains.yml",
    ];
    expect(plan(fixture(undefined, paths)).output).toEqual(shared);
  });

  test("is no job of ci.yml: it calls no reusable workflow", () => {
    const { jobs } = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "../.github/workflows/ci.yml"),
        "utf8",
      ),
    ) as { jobs: Record<string, { uses?: string }> };
    expect(Object.values(jobs).flatMap(({ uses }) => uses ?? [])).toEqual([]);
  });

  test("is read by nothing a conditional job runs", () => {
    const { jobs } = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "../.github/workflows/ci.yml"),
        "utf8",
      ),
    ) as { jobs: Record<string, { if?: string }> };
    // The jobs a pull request plans by path (docs, helm-chart, k8s-smoke, …).
    const planned = Object.keys(jobs).filter((id) =>
      /needs\.changes\.outputs\.(site|helm|ui_pack|k8s|compose_scenes|otel|web_e2e|test_ops) == 'true'/.test(
        jobs[id]?.if ?? "",
      ),
    );
    expect(planned.sort()).toEqual([
      "compose-scenes",
      "docs",
      "helm-chart",
      "k8s-smoke",
      "otel-ingest",
      "test-ops",
      "ui-pack",
      "web-e2e",
      "web-snapshots",
    ]);
    // Shell scripts call one another by paths built from pieces, so the
    // directories the jobs run from count whole.
    const own = [
      "deploy/helm",
      "deploy/kind",
      "scripts/verify",
      "tests/compose-scenes",
      "tests/e2e",
      "tests/otel-ingest",
      "tests/web-e2e",
      "tests/web-snapshots",
    ].flatMap(source);
    const named = stepPaths(...planned).filter((path) => !path.endsWith("/"));
    const files = new Set([...own, ...reach([...named, ...own])]);
    const others = filesUnder(".github/workflows").filter(
      (path) => !path.endsWith("/ci.yml"),
    );
    expect(others).toContain(".github/workflows/k8s-upgrade.yml");
    const reading = [...files].filter((path) => {
      if (path.endsWith("/")) return false;
      const code = readFileSync(join(import.meta.dir, "..", path), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(#|\/\/|\*)/.test(line))
        .join("\n");
      return others.some((workflow) => code.includes(workflow));
    });
    expect(reading).toEqual([]);
    // Nor do the images the compose and kind stacks build hold one.
    expect(
      readFileSync(join(import.meta.dir, "../.dockerignore"), "utf8").split(
        "\n",
      ),
    ).toContain(".github");
  });
});

test("a pull request of a path no list sorts runs every conditional job", () => {
  expect(
    plan(fixture(undefined, ["new-directory/notes.md"])).output,
  ).toMatchObject({
    site: "true",
    helm: "true",
    ui_pack: "true",
  });
});

test("a web change with its package.json runs docs, helm-chart and ui-pack", () => {
  // Every package.json is a core path of each conditional job.
  expect(
    plan(fixture(undefined, ["apps/web/src/a.ts", "apps/web/package.json"]))
      .output,
  ).toMatchObject({
    site: "true",
    helm: "true",
    ui_pack: "true",
    domains: '["surface"]',
  });
});

test("a pull request of a path no conditional job builds from leaves them all out", () => {
  const repo = fixture(undefined, ["packages/db/src/a.ts"]);
  expect(plan(repo).output).toMatchObject({
    site: "false",
    helm: "false",
    ui_pack: "false",
  });
  // A main push of it keeps them for ci-reuse.sh to take from the PR run.
  expect(plan(repo, "push").output).toMatchObject({
    helm: "true",
    ui_pack: "true",
  });
});

describe("a pull request runs the integration domains that hold a test file its changed paths reach", () => {
  const ALL = JSON.stringify(allDomains);

  // The selection answers only for the call ci-plan.sh must make: `select`
  // and one file of the changed paths, NUL-separated. tests/select-observe.test.ts
  // runs the real `select` on such a file and holds it to these plan lines;
  // a real reach here would take half a minute for nothing more.
  const selectFor = (path: string, domains: string, product: string) =>
    fakeBun(
      [
        `[ "$2" = select ] && [ "$#" = 3 ] || exit 9`,
        `[ "$(tr '\\0' '\\n' <"$3")" = ${JSON.stringify(path)} ] || exit 9`,
        "echo 'domains: what the changed paths reach' >&2",
        `printf 'domains=%s\\nproduct=%s\\n' '${domains}' ${product}`,
        "exit 0",
      ].join("; "),
    );

  test("a pull request plans what select-observe.ts select gives it, and a main push of the same diff names that as `selected` and runs every domain", () => {
    const path = "packages/storage/src/index.ts";
    const bun = selectFor(path, '["storage","policy"]', "false");
    const pr = planWith(bun, [path]);
    expect(pr.exitCode).toBe(0);
    expect(pr.stdout).not.toContain("::warning::");
    expect(pr.stderr).toContain("domains: what the changed paths reach");
    expect(pr.output).toMatchObject({
      tests: "true",
      domains: '["storage","policy"]',
      product: "false",
      quickstart: "false",
    });
    expect(pr.selected).toBe("");
    const push = planWith(bun, [path], "push");
    expect(push.exitCode).toBe(0);
    expect(push.output).toMatchObject({ tests: "true", domains: ALL });
    expect(push.selected).toBe('["storage","policy"]');
    // Another path than the one changed is no call ci-plan.sh makes.
    const other = planWith(selectFor("x", "[]", "true"), [path]);
    expect(other.stdout).toContain(
      "::warning::select-observe.ts select failed",
    );
  });

  test("the files the selection names to run reach the plan of a pull request only", () => {
    const path = "scripts/local.sh";
    const files = '["tests/a.test.ts"]';
    const bun = fakeBun(
      `printf 'domains=["policy"]\\nproduct=true\\nfiles=%s\\n' '${files}'; exit 0`,
    );
    expect(planWith(bun, [path]).output.files).toBe(files);
    expect(planWith(bun, [path], "push").output.files).toBeUndefined();
    const whole = selectFor(path, '["policy"]', "true");
    expect(planWith(whole, [path]).output.files).toBeUndefined();
  });

  describe("a pull request of CI files shows what the rest of its changes would select", () => {
    // The plan's own call holds the CI file and selects everything; the
    // observation's call holds the rest. `observe` answers the second.
    const selection = (observe: string) =>
      fakeBun(
        [
          `if tr '\\0' '\\n' <"$3" | grep -qE '^(\\.github/|bun\\.lock$)'; then printf 'domains=%s\\nproduct=true\\n' '${JSON.stringify(allDomains)}'; exit 0; fi`,
          observe,
        ].join("; "),
      );
    const paths = [".github/scripts/unit-part.ts", "packages/storage/src/a.ts"];

    test("names the domains in `observed` and the step summary, and plans every domain", () => {
      const result = planWith(
        selection(`printf 'domains=["storage"]\\nproduct=false\\n'; exit 0`),
        paths,
      );
      expect(result.exitCode).toBe(0);
      expect(result.output).toMatchObject({
        domains: JSON.stringify(allDomains),
        product: "true",
      });
      expect(result.observed).toBe('["storage"]');
      expect(result.summary).toContain(
        '| Without the CI and root files (select-observe.ts select) | `["storage"]` |',
      );
    });

    test("a failed observation leaves the plan as it was and says unknown", () => {
      const seen = planWith(
        selection(`printf 'domains=["storage"]\\nproduct=false\\n'; exit 0`),
        paths,
      );
      const failed = planWith(selection("exit 1"), paths);
      expect(failed.exitCode).toBe(0);
      expect(failed.output).toEqual(seen.output);
      expect(failed.observed).toBe("unknown");
      expect(failed.summary).toContain("`unknown`");
    });

    test("CI files alone observe no domain; a pull request of no CI file observes nothing", () => {
      const only = planWith(selection("exit 9"), ["bun.lock"]);
      expect(only.observed).toBe("[]");
      const none = planWith(
        selectFor("packages/storage/src/a.ts", '["storage"]', "false"),
        ["packages/storage/src/a.ts"],
      );
      expect(none.observed).toBe("");
      expect(none.summary).toBe("");
      // A main push runs every domain anyway, and observes nothing.
      expect(planWith(selection("exit 9"), paths, "push").observed).toBe("");
    });
  });

  test("no domain holding such a file plans none on a pull request; a main push still runs every domain and names none", () => {
    const none = fakeBun("printf 'domains=[]\\nproduct=false\\n'; exit 0");
    const pr = planWith(none, ["apps/worker/src/a.ts"]);
    expect(pr.exitCode).toBe(0);
    expect(pr.output).toMatchObject({
      tests: "true",
      docs_only: "false",
      domains: "[]",
      product: "false",
      quickstart: "false",
    });
    const push = planWith(none, ["apps/worker/src/a.ts"], "push");
    expect(push.exitCode).toBe(0);
    expect(push.output).toMatchObject({ tests: "true", domains: ALL });
    // ci-reuse.sh then judges every domain.
    expect(push.selected).toBe("");
  });

  test("a failed selection falls back to the declared rules with a warning; both failing fails a pull request and names none on a push", () => {
    const declaration = readFileSync(
      join(import.meta.dir, "../.github/integration-domains.yml"),
      "utf8",
    );
    const paths = ["apps/worker/src/a.ts"];
    const fallback = planWith(fakeBun(SELECT_FAILS), paths);
    expect(fallback.exitCode).toBe(0);
    expect(fallback.stdout).toContain(
      "::warning::select-observe.ts select failed",
    );
    expect(fallback.output.domains).toBe(
      JSON.stringify(selectDomains(declaration, paths).domains),
    );
    const neither = fakeBun(SELECT_FAILS, "exit 1");
    expect(planWith(neither, paths).exitCode).not.toBe(0);
    const push = planWith(neither, paths, "push");
    expect(push.exitCode).toBe(0);
    expect(push.output.domains).toBe(ALL);
    expect(push.selected).toBe("");
    // Garbage from the selection is no plan either.
    const garbage = fakeBun("echo 'domains=[\"db\"]'; exit 0");
    expect(planWith(garbage, paths).exitCode).not.toBe(0);
  });
});

describe("the declared rules choose a pull request's integration domains when the selection by reach fails", () => {
  const declaration = readFileSync(
    join(import.meta.dir, "../.github/integration-domains.yml"),
    "utf8",
  );
  // ci.yml's plan: PLAN_DOMAINS selects the domains of a pull request. Here
  // select-observe.ts select fails, so integration-jobs.ts select chooses.
  const selected = (paths: string[], event = "pull_request", asked = true) => {
    const result = planWith(fakeBun(SELECT_FAILS), paths, event);
    const warning =
      "::warning::select-observe.ts select failed; the declared rules choose the integration domains (integration-jobs.ts select)";
    if (asked) expect(result.stdout).toContain(warning);
    else expect(result.stdout).not.toContain(warning);
    return result;
  };
  const ALL = JSON.stringify(allDomains);

  // [changed paths, domains, e2e and the guides run, why everything runs]
  test.each([
    [
      ["apps/worker/src/a.ts"],
      '["api","storage","docker","egress","worker","policy"]',
      "true",
      "",
    ],
    [
      ["apps/control-host/src/a.ts"],
      '["db","sessions","api","surface","storage","docker","egress","worker","policy"]',
      "true",
      "",
    ],
    [
      ["packages/storage/src/a.ts"],
      '["api","surface","storage","docker","egress","worker","policy"]',
      "true",
      "",
    ],
    [
      ["packages/client/src/a.ts"],
      '["api","surface","worker","policy"]',
      "true",
      "",
    ],
    // egress's container imports /app/tests/object-route-fixture.ts, which
    // reaches the codecs.
    [
      ["tests/object-route-fixture.ts"],
      '["storage","egress","worker","policy"]',
      "false",
      "",
    ],
    [
      ["packages/adapters/runtimes/codecs/src/index.ts"],
      '["api","surface","storage","docker","egress","worker","policy"]',
      "true",
      "",
    ],
    // Only the workspace-quota job runs their quota branch.
    [
      [
        "packages/adapters/execution/local-docker/src/workspace.integration.test.ts",
      ],
      '["docker","egress","worker","policy"]',
      "true",
      "",
    ],
    [
      [
        "packages/adapters/execution/local-docker/src/workspace-migration.integration.test.ts",
      ],
      '["docker","egress","worker","policy"]',
      "true",
      "",
    ],
    [
      ["packages/adapters/execution/kubernetes/src/a.ts"],
      '["docker","worker","policy"]',
      "true",
      "",
    ],
    [
      ["deploy/helm/werft/values.yaml"],
      '["docker","worker","policy"]',
      "true",
      "",
    ],
    // Another suite's test file and tests/ outside the stacks' own
    // files reach neither the images nor the guides.
    [["tests/architecture.test.ts"], '["worker","policy"]', "false", ""],
    [
      ["tests/checkpoint-flow.test.ts"],
      '["storage","worker","policy"]',
      "false",
      "",
    ],
    [
      ["apps/worker/src/a.test.ts"],
      '["api","storage","docker","egress","worker","policy"]',
      "false",
      "",
    ],
    [["tests/e2e/client.ts"], '["worker","policy"]', "true", ""],
    [
      ["tests/architecture.test.ts", "apps/worker/src/a.ts"],
      '["api","storage","docker","egress","worker","policy"]',
      "true",
      "",
    ],
    // What every domain's test files reach.
    [
      ["packages/db/src/a.ts"],
      ALL,
      "true",
      "packages/db/src/a.ts: every domain reaches it",
    ],
    [["packages/db/src/a.test.ts"], ALL, "false", "every domain reaches it"],
    [["packages/testkit/src/a.ts"], ALL, "true", "every domain reaches it"],
    // bunfig.toml preloads @werft-ai/ui into every test process.
    [
      ["packages/ui/src/test-support/preload-dom-libraries.ts"],
      ALL,
      "true",
      "every domain reaches it",
    ],
    [["packages/ui/src/a.tsx"], ALL, "true", "every domain reaches it"],
    // Run everything, e2e and the guides too.
    [
      ["packages/contracts/src/a.ts"],
      ALL,
      "true",
      "packages/contracts/src/a.ts: contracts",
    ],
    [["packages/db/migrations/0999_a.sql"], ALL, "true", ": migrations"],
    [
      ["apps/worker/src/a.test.ts", "packages/db/migrations/0999_a.sql"],
      ALL,
      "true",
      ": migrations",
    ],
    [
      [".github/workflows/ci.yml"],
      ALL,
      "true",
      ": CI workflows, scripts and actions",
    ],
    [
      [".github/scripts/unit-part.ts"],
      ALL,
      "true",
      ": CI workflows, scripts and actions",
    ],
    [["bun.lock"], ALL, "true", ": dependencies"],
    [["scripts/bun-install.sh"], ALL, "true", ": dependencies"],
    [["apps/worker/package.json"], ALL, "true", ": dependencies"],
    [["tsconfig.base.json"], ALL, "true", ": a root file"],
    [["new-directory/a.ts"], ALL, "true", ": a directory no list sorts"],
  ] as const)("%j runs %s, e2e %s", (paths, domains, product, why) => {
    const result = selected([...paths]);
    expect(result.exitCode).toBe(0);
    expect(result.output).toMatchObject({
      tests: "true",
      domains,
      product,
      // Neither executable guide changed: they follow e2e.
      quickstart: product,
    });
    if (why) expect(result.stderr).toContain(why);
    else expect(result.stderr).toContain("the domains the changed paths reach");
  });

  test("prose, the web console alone, a main push and images.yml keep their plans", () => {
    expect(
      selected(["docs/guide.md"], "pull_request", false).output,
    ).toMatchObject({
      domains: "[]",
      product: "false",
    });
    expect(
      selected(["apps/web/src/a.tsx"], "pull_request", false).output,
    ).toMatchObject({
      domains: '["surface"]',
      product: "true",
    });
    const push = selected(["apps/worker/src/a.ts"], "push");
    expect(push.output).toMatchObject({
      domains: ALL,
      product: "true",
      quickstart: "true",
    });
    // It only names what a pull request with its diff would run (ci-reuse.sh).
    expect(push.selected).toBe(
      '["api","storage","docker","egress","worker","policy"]',
    );
    expect(selected(["apps/worker/src/a.ts"]).selected).toBe("");
    // images.yml: no PLAN_DOMAINS, no bun needed.
    expect(
      plan(fixture(undefined, ["apps/worker/src/a.ts"])).output,
    ).toMatchObject({
      domains: ALL,
      product: "true",
    });
  });

  test("a guide changed next to a test file still runs the guides", () => {
    expect(
      selected(["tests/architecture.test.ts", "docs/quickstart.md"]).output,
    ).toMatchObject({
      domains: '["worker","policy"]',
      product: "false",
      quickstart: "true",
    });
  });

  // The guards of each domain's declaration against the real reach of its
  // files are in ci-plan.declaration.test.ts.

  // A module loaded inside a function, which no process that only imports
  // the file loads (tests/module-load.test.ts), still decides what a test runs.
  test("the file graph follows what a module loads, not what only types it", () => {
    // Bare names no workspace has, so this file's own reach takes none.
    const text = [
      'import type { A } from "fixture-a";',
      'import { type B } from "fixture-b";',
      'import { c } from "fixture-c";',
      'export type { D } from "fixture-d";',
      'export * from "fixture-e";',
      'export { f } from "fixture-f";',
      'export async function g() { return import("fixture-g"); }',
      'const h = require("fixture-h");',
      'const code = `import { i } from "fixture-i"`;',
      'import "fixture-x";',
    ].join("\n");
    expect(valueSpecs("fixture/value-specs.ts", text).sort()).toEqual([
      "fixture-c",
      "fixture-e",
      "fixture-f",
      "fixture-g",
      "fixture-h",
      "fixture-i",
      "fixture-x",
    ]);
  });

  // #3642 B1: a fixture a test reads by its own place selected no domain.
  test("the paths a module names from its own place, and the ones it builds from pieces no string gives", () => {
    // A module of its own name next to the sessions fixtures: ownPaths keeps
    // what it read by name, and no real module has this one.
    const text = [
      'const fixtures = join(import.meta.dir, "__fixtures__");',
      'read(join(fixtures, "proc-net", name));',
      'read(resolve(import.meta.dir, "../scheduler"));',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the module's own template
      "read(`${import.meta.dir}/../../migrations/${name}`);",
      'read(new URL("../schema.ts?raw=1", import.meta.url));',
      'read(fileURLToPath(new URL("./emergency-stop.ts", import.meta.url)));',
      'read(import.meta.dir + "/emergency-stop.ts");',
      'for (const part of ["package.json", "tsconfig.json"]) read(join(import.meta.dir, "../..", part));',
      'function other(fixtures) { return join(fixtures, "scheduler"); }',
      'Bun.resolveSync("typescript", import.meta.dir);',
      'const root = join(import.meta.dir, "../../../..");',
      "read(join(root, path));",
      "read(join(import.meta.dir, name));",
      "read(new URL(path, import.meta.url));",
    ].join("\n");
    const own = ownPaths("packages/db/src/sessions/own-paths-probe.ts", text);
    expect(own.paths.sort()).toEqual([
      "packages/db/migrations/",
      "packages/db/package.json",
      "packages/db/src/scheduler/",
      "packages/db/src/schema.ts",
      "packages/db/src/sessions/__fixtures__/proc-net/",
      "packages/db/src/sessions/emergency-stop.ts",
      "packages/db/tsconfig.json",
    ]);
    expect(own.computed).toEqual([
      "13: join(import.meta.dir, name)",
      "14: new URL(path, import.meta.url)",
    ]);
    // Its own directory handed on as it is is read whole.
    expect(
      ownPaths(
        "packages/db/src/sessions/own-paths-listing.ts",
        "readdirSync(import.meta.dir);",
      ).paths,
    ).toEqual(["packages/db/src/sessions/"]);
  });

  describe("the file graph of a workspace package import", () => {
    // reach() reads the repository, so the entry is a file of the temp dir
    // named relative to it, with a name of its own: reads are cached by path.
    let entries = 0;
    const reachOf = (text: string) => {
      const name = `reach-entry-${entries++}.ts`;
      put(root, name, text);
      return reach([relative(join(import.meta.dir, ".."), join(root, name))], {
        precision: "file",
      });
    };
    const contracts = source("packages/contracts/src");

    test("reaches the whole package when its exports do not name the subpath", () => {
      expect(contracts.length).toBeGreaterThan(0);
      expect(reachOf('import "@werft-ai/contracts/not-exported";')).toEqual(
        expect.arrayContaining(contracts),
      );
      // A subpath it does name reaches that file and what it loads, not all.
      const named = reachOf('import "@werft-ai/contracts/settings";');
      expect(named).toContain("packages/contracts/src/shared/settings.ts");
      expect(contracts.filter((file) => !named.includes(file))).not.toEqual([]);
    });

    test("reaches the package.json of the package it imports", () => {
      expect(reachOf('import "@werft-ai/contracts/settings";')).toContain(
        "packages/contracts/package.json",
      );
    });
  });

  test("a pull request that changes one test file runs the domains whose paths hold it", () => {
    const jobs = readJobs(declaration);
    const files = suiteFiles(join(import.meta.dir, ".."));
    expect(files.length).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const file of files) {
      const owners = jobs
        .filter(({ paths }) => paths.some((prefix) => file.startsWith(prefix)))
        .map(({ domain }) => domain);
      const { domains, reason } = selectDomains(declaration, [file]);
      // A path no domain lists runs everything, which hides a missing owner.
      if (
        owners.length === 0 ||
        reason.includes("no domain lists it") ||
        !owners.every((domain) => domains.includes(domain))
      ) {
        wrong.push(
          `${file}: owners [${owners}], selected [${domains}], ${reason}`,
        );
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a malformed or empty selection fails instead of running less", () => {
    expect(() => selectDomains(declaration, [])).toThrow("no changed paths");
    expect(() =>
      selectDomains(declaration.replace(/^shared:/m, "unshared:"), ["a/b"]),
    ).toThrow("shared");
    expect(() =>
      selectDomains(
        declaration.replace("      - tests/flow-harness.\n", "      - 7\n"),
        ["apps/worker/src/a.ts"],
      ),
    ).toThrow("api: inputs");
  });

  test("select fails without printing a selection when it cannot judge", () => {
    const script = join(
      import.meta.dir,
      "../.github/scripts/integration-jobs.ts",
    );
    const dir = mkdtempSync(join(tmpdir(), "ci-select-"));
    try {
      const empty = join(dir, "paths");
      writeFileSync(empty, "");
      for (const file of [empty, join(dir, "missing")]) {
        const out = Bun.spawnSync(["bun", script, "select", file]);
        expect(out.exitCode).not.toBe(0);
        expect(out.stdout.toString()).toBe("");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("the pg concurrency group", () => {
    const repo = join(import.meta.dir, "..");
    const domains = assign(suiteFiles(repo), readJobs(declaration));
    const [group] = alwaysWith(declaration);
    const ownerOf = (file: string) =>
      [...domains].find(([, files]) => files.includes(file))?.[0];
    const listFor = (changed: string[]) =>
      newList({
        domains,
        changed,
        exists: () => true,
        reachOf: () => [],
        preload: [],
        treeReaders: [],
        declaration,
        alwaysWith: alwaysWith(declaration),
      }).files;

    test("names suite files that some domain runs", () => {
      expect(group?.name).toBe("pg concurrency");
      expect(group!.files.filter((file) => !ownerOf(file))).toEqual([]);
    });

    test.each(["packages/db/src/foo.ts", "apps/control-host/src/foo.ts"])(
      "a change to %s alone runs every file of it, whatever it reaches",
      (path) => {
        expect(listFor([path])).toEqual(expect.arrayContaining(group!.files));
        // The declared rules, the fallback, plan their domains too.
        const owners = [...new Set(group!.files.map(ownerOf))];
        expect(selectDomains(declaration, [path]).domains).toEqual(
          expect.arrayContaining(owners),
        );
      },
    );

    test("a change to apps/web alone runs none of it", () => {
      const files = listFor(["apps/web/src/foo.tsx"]);
      expect(group!.files.filter((file) => files.includes(file))).toEqual([]);
    });

    test("a real control-host change plans the domains that hold it", () => {
      const path = "apps/control-host/src/cli/settings.ts";
      expect(existsSync(join(repo, path))).toBe(true);
      // Only the group's files: the real reach of every suite file took 24 s
      // in CI, and the group comes in whatever those files reach.
      const groupOnly = new Map(
        [...domains].map(([domain, files]) => [
          domain,
          files.filter((file) => group!.files.includes(file)),
        ]),
      );
      const { domains: planned } = selectByReach({
        cwd: repo,
        declaration,
        domains: groupOnly,
        changed: [path],
      });
      expect(planned).toEqual(
        expect.arrayContaining([...new Set(group!.files.map(ownerOf))]),
      );
    }, 120_000);

    test("a migration change runs the release-data test in the db domain", () => {
      const file =
        "packages/db/src/migrations-on-release-data.integration.test.ts";
      expect(ownerOf(file)).toBe("db");
      const files = newList({
        domains,
        changed: ["packages/db/migrations/9999_next.sql"],
        exists: () => true,
        reachOf: () => [],
        preload: [],
        treeReaders: [],
        declaration,
      }).files;
      expect(files).toContain(file);
    });

    test("a malformed group fails", () => {
      expect(() =>
        alwaysWith(declaration.replace("    when:\n", "    whenever:\n")),
      ).toThrow("pg concurrency: when and files");
    });

    test("a list over part of the suite adds only the group files it holds", () => {
      const [held] = group!.files;
      const files = newList({
        domains: new Map([["any", [held!]]]),
        changed: ["packages/db/src/foo.ts"],
        exists: () => true,
        reachOf: () => [],
        preload: [],
        treeReaders: [],
        declaration,
        alwaysWith: alwaysWith(declaration),
      }).files;
      expect(files).toEqual([held!]);
    });
  });

  describe("the policy domain", () => {
    const repo = join(import.meta.dir, "..");
    const suite = suiteFiles(repo);
    const policy = assign(suite, readJobs(declaration)).get("policy") ?? [];

    test.each([
      "apps/worker/src/a.ts",
      "apps/web/src/a.tsx",
      "packages/storage/src/a.ts",
      "tests/a.test.ts",
      "scripts/a.sh",
      "docs/a.json",
      "deploy/a.yaml",
      "infra/a.yml",
    ])("runs for a change to %s", (path) => {
      expect(selectDomains(declaration, [path]).domains).toContain("policy");
    });

    test("owns the generated-file and bundle budget checks", () => {
      expect(policy).toEqual(
        expect.arrayContaining([
          "apps/control-host/src/api/openapi.test.ts",
          "packages/client/src/schema.gen.test.ts",
          "packages/core/src/bundle-budget.test.ts",
          "tests/architecture.test.ts",
        ]),
      );
    });

    // A web-only plan runs no policy job: the unit parts outside surface
    // carry its files instead.
    test("a web-only pull request runs its files in the unit parts", () => {
      const parts = reachedParts(suite, declaration, ["apps/web/src/a.tsx"]);
      const outsideSurface = new Set(withoutSurface(suite, declaration));
      const missing = policy.filter(
        (file) => !outsideSurface.has(file) || !parts.has(partOf(file)),
      );
      expect(policy.length).toBeGreaterThan(0);
      expect(missing).toEqual([]);
    });
  });

  test("the quota suites are the files the workspace-quota job runs", () => {
    const workflow = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "../.github/workflows/ci.yml"),
        "utf8",
      ),
    ) as { jobs: Record<string, { if: string; steps: { run?: string }[] }> };
    const job = workflow.jobs["workspace-quota"];
    const run = job?.steps.find((step) => step.run?.includes("bun test"))?.run;
    expect(run?.split(/\s+/).filter((word) => word.endsWith(".ts"))).toEqual(
      WORKSPACE_QUOTA_SUITES,
    );
    expect(job?.if).toContain("needs.changes.outputs.product == 'true'");
    for (const path of WORKSPACE_QUOTA_SUITES) {
      const { domains, product } = selectDomains(declaration, [path]);
      expect(product).toBe(true);
      expect(domains).toContain("docker");
    }
  });
});
