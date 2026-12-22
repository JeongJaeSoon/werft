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
import { dirname, join, normalize, relative } from "node:path";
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
          tagged: "exit 0",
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
      ...env,
      PATH: `${fakeGh(gh)}:${env.PATH ?? Bun.env.PATH}`,
    },
  });
  const written = existsSync(f.output) ? readFileSync(f.output, "utf8") : "";
  const {
    base: diffBase,
    dropped,
    selected,
    compose_scenes: composeScenes,
    web_e2e: webE2e,
    otel,
    ...output
  } = Object.fromEntries(
    written
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")),
  );
  return {
    exitCode: result.exitCode,
    output,
    /** The base the plan diffed against; "" where it kept the full plan. */
    base: diffBase,
    /** Where the dropped push runs' changes were planned from (ci.yml only). */
    dropped,
    /** The domains a pull request with a main push's diff would run. */
    selected,
    /** Whether compose-scenes runs: tested on its own, below. */
    composeScenes,
    /** Whether web-e2e runs: tested on its own, below. */
    webE2e,
    /** Whether otel-ingest runs: tested on its own, below. */
    otel,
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
  /^(\.github\/(workflows|actions)\/|\.github\/scripts\/ci-(plan|reuse)\.sh$|bun\.lock$)/.test(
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

test("repository metadata and agent notes count as prose", () => {
  for (const path of [
    "AGENTS.md",
    "CONTRIBUTING.md",
    ".claude/skills/verify/SKILL.md",
    ".claude/skills/verify/run.sh",
    ".claude/skills/verify/scripts/shot.mjs",
    ".github/ISSUE_TEMPLATE/bug.yml",
    ".github/pull_request_template.md",
  ]) {
    const result = plan(fixture(undefined, [path]));
    expect(result.exitCode).toBe(0);
    expect(result.output.docs_only).toBe("true");
    expect(result.output.domains).toBe("[]");
  }
});

test("generated, executable and workflow files next to prose are not prose", () => {
  for (const path of [
    "THIRD_PARTY_NOTICES.md",
    "scripts/verify/github-sandbox/settings.json",
    "scripts/verify/up.sh",
    ".github/workflows/ci.yml",
    ".github/actions/setup/README.md",
    ".github/scripts/ci-plan.sh",
  ]) {
    expect(plan(fixture(undefined, [path])).output).toEqual(prPlan(path));
  }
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

  // Only a .md file directly in changelog.d/ is a fragment; the release
  // tests refuse anything else there, so it keeps the plan of an unknown path.
  test("anything else under changelog.d/ is not prose", () => {
    for (const path of [
      "changelog.d/94S-1.txt",
      "changelog.d/a/94S-1.md",
      "changelog.d/.md",
    ]) {
      expect(plan(fixture(undefined, [path])).output).toEqual(prPlan(path));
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

test("a pull request runs k8s-smoke only for what the kind install builds or runs", () => {
  for (const path of [
    "deploy/kind/up.sh",
    "deploy/helm/werft/templates/api.yaml",
    "packages/adapters/execution/kubernetes/src/backend.ts",
    "apps/control-host/src/scheduler/launch.ts",
    "packages/platform/src/scheduler/index.ts",
    "packages/testkit/src/fakes/github-main.ts",
    "packages/testkit/src/fakes/anthropic-main.ts",
    "infra/localstack/init/10-create-resources.sh",
    "apps/worker/Dockerfile",
    "bun.lock",
    ".github/actions/image-cache/action.yml",
  ]) {
    expect({ path, k8s: plan(fixture(undefined, [path])).output.k8s }).toEqual({
      path,
      k8s: "true",
    });
  }
  for (const path of [
    "packages/db/src/a.ts",
    "apps/control-host/src/api/a.ts",
    "apps/worker/src/a.ts",
  ]) {
    expect({ path, plan: plan(fixture(undefined, [path])).output }).toEqual({
      path,
      plan: shared,
    });
  }
});

/** Paths only a main push runs the kind jobs for (ci-plan.sh is_publish_path). */
const PUBLISH_PATHS = [
  ".github/workflows/images.yml",
  ".github/scripts/chart-package.ts",
  ".github/scripts/chart-push.sh",
  ".github/scripts/image-promote.sh",
  ".github/scripts/release-auto.sh",
  "scripts/k8s-api.sh",
  "scripts/lib/seed-credentials.sh",
  "scripts/image-prune.sh",
  "scripts/fetch-pinned.ts",
  "package.json",
  "apps/worker/package.json",
  "bunfig.toml",
  "tsconfig.base.json",
  "packages/adapters/runtimes/registry/src/index.ts",
  "packages/runtime-core/src/image-runtime.ts",
  "apps/worker/src/image-runtime.ts",
  "apps/worker/git-hooks/pre-push",
  "apps/worker/managed-settings.json",
  "packages/testkit/src/seed-credentials-main.ts",
  "packages/testkit/src/fakes/github.ts",
  "packages/testkit/src/git-http.ts",
  "apps/control-host/src/cli/settings.ts",
  "apps/web/package.json",
  "THIRD_PARTY_NOTICES.md",
  "scripts/third-party-notices.ts",
  "scripts/image-packages.ts",
  "tests/e2e/owner-cookie.ts",
  "tests/e2e/client.ts",
  "tests/fixtures/settings/fake-model.json",
];

test("a main push runs the kind jobs only for chart, image and deploy paths", () => {
  for (const path of [
    "deploy/helm/werft/values.yaml",
    "deploy/kind/smoke.sh",
    "apps/worker/Dockerfile",
    ".dockerignore",
    "bun.lock",
    ".github/workflows/ci.yml",
    ...PUBLISH_PATHS,
  ]) {
    // Alone: no other path may be what selects it.
    const f = fixture(undefined, [path]);
    expect({ path, k8s: plan(f, "push").output.k8s }).toEqual({
      path,
      k8s: "true",
    });
  }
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

test("the paths a main push adds leave a pull request's selection alone", () => {
  for (const path of PUBLISH_PATHS) {
    expect({ path, k8s: plan(fixture(undefined, [path])).output.k8s }).toEqual({
      path,
      k8s: "false",
    });
  }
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
    k8s: "false",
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
    expect(result.output).toEqual(docsPush);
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
    ["apps/worker/src/a.ts", "true"],
    ["apps/egress-proxy/src/a.ts", "true"],
    ["infra/compose.core.yml", "true"],
    ["scripts/verify/down.sh", "true"],
    ["tests/compose-scenes/egress.scene.ts", "true"],
    [".github/workflows/ci.yml", "true"],
    ["apps/web/src/a.tsx", "false"],
    ["packages/db/src/a.ts", "false"],
    ["docs/a.md", "false"],
  ])("a pull request of %s plans it: %s", (path, planned) => {
    expect(plan(fixture(undefined, [path])).composeScenes).toBe(planned);
  });

  test("a main push plans it only where a release needs the commit", () => {
    const changelog = (...versions: string[]) =>
      ["# Changelog", ...versions.map((v) => `## ${v}`), ""].join("\n");
    const push = (gh: Parameters<typeof fakeGh>[0]) => {
      const f = fixture();
      put(f.repo, "CHANGELOG.md", changelog("v0.2.0"));
      const base = commit(f.repo);
      put(f.repo, "apps/worker/src/a.ts", "after\n");
      commit(f.repo);
      return plan(f, "push", base, "main", gh).composeScenes;
    };
    expect(push("untagged")).toBe("true");
    expect(push("tagged")).toBe("false");
  });

  test("a manual run plans it", () => {
    expect(
      plan(fixture(undefined, ["docs/a.md"]), "workflow_dispatch")
        .composeScenes,
    ).toBe("true");
  });
});

describe("web-e2e", () => {
  test.each([
    ["apps/web/src/routes/members.tsx", "true"],
    ["packages/ui/src/a.tsx", "true"],
    ["packages/react/src/components/a.tsx", "true"],
    // The console's client, contracts and core decide the 401, 500, dropped
    // connection and 409 the scenes hold.
    ["packages/client/src/a.ts", "true"],
    ["packages/contracts/src/a.ts", "true"],
    ["packages/core/src/a.ts", "true"],
    ["tests/web-e2e/console.web.ts", "true"],
    ["tests/web-snapshots/baseline/en-US/1440/home.png", "true"],
    [".github/workflows/ci.yml", "true"],
    ["apps/worker/src/a.ts", "false"],
    ["packages/db/src/a.ts", "false"],
    ["docs/a.md", "false"],
  ])("a pull request of %s plans it: %s", (path, planned) => {
    expect(plan(fixture(undefined, [path])).webE2e).toBe(planned);
  });

  test("a main push plans it only where a release needs the commit", () => {
    const push = (gh: Parameters<typeof fakeGh>[0]) => {
      const f = fixture();
      put(f.repo, "CHANGELOG.md", "# Changelog\n## v0.2.0\n");
      const base = commit(f.repo);
      put(f.repo, "apps/web/src/a.ts", "after\n");
      commit(f.repo);
      return plan(f, "push", base, "main", gh).webE2e;
    };
    expect(push("untagged")).toBe("true");
    expect(push("tagged")).toBe("false");
  });

  test("a manual run plans it", () => {
    expect(
      plan(fixture(undefined, ["docs/a.md"]), "workflow_dispatch").webE2e,
    ).toBe("true");
  });
});

describe("otel-ingest", () => {
  test.each([
    ["apps/control-host/src/ingest/listener.ts", "true"],
    ["packages/observability/src/tracing/otel-tracer.ts", "true"],
    ["packages/platform/src/workers/worker-gateway.ts", "true"],
    ["apps/worker/src/telemetry/session.ts", "true"],
    ["packages/db/migrations/0400_turn_trace_context.sql", "true"],
    ["packages/db/src/conversations/runtime-tokens.ts", "true"],
    ["packages/db/src/conversations/schema-runtime-tokens.ts", "true"],
    ["packages/db/src/conversations/turn-telemetry.ts", "true"],
    ["packages/db/src/conversations/conversation-turn-queue.ts", "true"],
    ["infra/compose.conversation-runtime.yml", "true"],
    ["tests/otel-ingest/ingest.scene.ts", "true"],
    ["tests/e2e/run.sh", "true"],
    ["tests/e2e/client.ts", "true"],
    [".github/workflows/ci.yml", "true"],
    ["packages/db/src/conversations/follow-ups.ts", "false"],
    ["packages/db/src/sessions/a.ts", "false"],
    ["apps/worker/src/a.ts", "false"],
    ["apps/web/src/a.tsx", "false"],
    ["docs/a.md", "false"],
  ])("a pull request of %s plans it: %s", (path, planned) => {
    expect(plan(fixture(undefined, [path])).otel).toBe(planned);
  });

  test("a main push plans it only where a release needs the commit", () => {
    const changelog = (...versions: string[]) =>
      ["# Changelog", ...versions.map((v) => `## ${v}`), ""].join("\n");
    const push = (gh: Parameters<typeof fakeGh>[0]) => {
      const f = fixture();
      put(f.repo, "CHANGELOG.md", changelog("v0.2.0"));
      const base = commit(f.repo);
      put(f.repo, "apps/control-host/src/ingest/listener.ts", "after\n");
      commit(f.repo);
      return plan(f, "push", base, "main", gh).otel;
    };
    expect(push("untagged")).toBe("true");
    expect(push("tagged")).toBe("false");
  });

  test("a manual run plans it", () => {
    expect(
      plan(fixture(undefined, ["docs/a.md"]), "workflow_dispatch").otel,
    ).toBe("true");
  });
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

test("both executable guides keep quickstart even in a docs-only PR", () => {
  for (const path of [
    "docs/quickstart.md",
    "apps/docs/content/docs/reference/api-guide.mdx",
  ]) {
    const result = plan(fixture(undefined, [path]));
    expect(result.exitCode).toBe(0);
    expect(result.output.quickstart).toBe("true");
    expect(result.output.docs_only).toBe("true");
  }
});

test("mixed, unknown, workflow and dependency changes always use the full plan", () => {
  for (const path of [
    "packages/db/src/query.ts",
    ".github/workflows/ci.yml",
    "bun.lock",
    "apps/docs/next.config.ts",
    "new-directory/file.md",
    "packages/x/README.md",
    "docs/page.MD",
    "apps/docs/content/docs/meta.json",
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
function staleBaseMerge(path = "packages/a.ts") {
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

test("the SDK consumer check reads the plan's base, not the event's", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: {
      changes: {
        steps: { id?: string; env?: Record<string, string>; run?: string }[];
      };
    };
  };
  const sdk = workflow.jobs.changes.steps.find((step) => step.id === "sdk");
  expect(sdk?.env?.BASE_SHA).toBe("$" + "{{ steps.plan.outputs.base }}");
  const sdkRun = (f: ReturnType<typeof fixture>, base: string) => {
    const output = join(f.temporary, "sdk-output");
    rmSync(output, { force: true });
    const result = Bun.spawnSync(["bash", "-e", "-c", sdk?.run ?? "exit 1"], {
      cwd: f.repo,
      env: {
        ...Bun.env,
        BASE_SHA: base,
        GITHUB_EVENT_NAME: "pull_request",
        RUNNER_TEMP: f.temporary,
        GITHUB_OUTPUT: output,
      },
    });
    expect(result.exitCode).toBe(0);
    return readFileSync(output, "utf8").trim();
  };
  const { f, head } = staleBaseMerge("packages/sdk/src/a.ts");
  // The event base hides the SDK path main changed and the PR changed back.
  expect(sdkRun(f, f.base)).toBe("run=false");
  expect(
    sdkRun(f, plan(f, "pull_request", f.base, "main", "tagged", head).base),
  ).toBe("run=true");
  // Where the plan kept full validation it gives no base, and the check runs.
  expect(sdkRun(f, plan(f).base)).toBe("run=true");
});

test("the SDK consumer check also reads the changes of cancelled push runs", () => {
  const workflow = Bun.YAML.parse(
    readFileSync(join(import.meta.dir, "../.github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: {
      changes: {
        steps: { id?: string; env?: Record<string, string>; run?: string }[];
      };
    };
  };
  const sdk = workflow.jobs.changes.steps.find((step) => step.id === "sdk");
  expect(sdk?.env?.DROPPED).toBe("$" + "{{ steps.plan.outputs.dropped }}");
  const sdkRun = (
    f: ReturnType<typeof fixture>,
    base: string,
    dropped: string,
  ) => {
    const output = join(f.temporary, "sdk-output");
    rmSync(output, { force: true });
    const result = Bun.spawnSync(["bash", "-e", "-c", sdk?.run ?? "exit 1"], {
      cwd: f.repo,
      env: {
        ...Bun.env,
        BASE_SHA: base,
        DROPPED: dropped,
        GITHUB_EVENT_NAME: "push",
        RUNNER_TEMP: f.temporary,
        GITHUB_OUTPUT: output,
      },
    });
    expect(result.exitCode).toBe(0);
    return readFileSync(output, "utf8").trim();
  };
  /** main: base, a commit changing `dropped`, a head changing `head`. */
  const main = (dropped: [string, string], head: [string, string]) => {
    const f = fixture(["README.md", "packages/sdk/src/a.ts"]);
    put(f.repo, ...dropped);
    const before = commit(f.repo);
    put(f.repo, ...head);
    commit(f.repo);
    return { f, before };
  };

  // An SDK change whose push run was cancelled, under a docs-only head.
  const sdkChange = main(
    ["packages/sdk/src/a.ts", "dropped\n"],
    ["docs/a.md", "head\n"],
  );
  expect(sdkRun(sdkChange.f, sdkChange.before, "")).toBe("run=false");
  expect(sdkRun(sdkChange.f, sdkChange.before, sdkChange.f.base)).toBe(
    "run=true",
  );
  expect(sdkRun(sdkChange.f, sdkChange.before, "unknown")).toBe("run=true");
  // A head that changes the SDK back: one diff from base would see nothing.
  const changedBack = main(
    ["packages/sdk/src/a.ts", "dropped\n"],
    ["packages/sdk/src/a.ts", "before\n"],
  );
  expect(sdkRun(changedBack.f, changedBack.before, changedBack.f.base)).toBe(
    "run=true",
  );
  // Cancelled runs whose changes the check does not build from.
  const elsewhere = main(
    ["apps/web/src/a.ts", "dropped\n"],
    ["docs/a.md", "head\n"],
  );
  expect(sdkRun(elsewhere.f, elsewhere.before, elsewhere.f.base)).toBe(
    "run=false",
  );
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
  const failed = plan(missing);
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
  const defs = [...body.matchAll(/^is_[a-z_]+\(\) \{\n[\s\S]*?^\}$/gm)]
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
  ["is_site_path", ["docs", "pages"], () => source("apps/docs")],
  ["is_helm_path", ["helm-chart"], () => filesUnder("deploy/helm")],
  ["is_ui_pack_path", ["ui-pack"], () => source("packages/ui")],
  [
    "is_web_path",
    ["web-e2e"],
    () => [...source("apps/web"), ...source("tests/web-e2e")],
  ],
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

test.each([
  "new-directory/notes.md",
  "biome.json",
  ".github/workflows/pages.yml",
  "packages/db/package.json",
  "apps/worker/package.json",
])(
  "a pull request of %s, which no list sorts, runs every conditional job",
  (path) => {
    expect(plan(fixture(undefined, [path])).output).toMatchObject({
      site: "true",
      helm: "true",
      ui_pack: "true",
    });
  },
);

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

  test("a pull request plans what select-observe.ts select gives it, and a main push of the same diff names that as `selected` and runs every domain", () => {
    const repo = join(import.meta.dir, "..");
    const declaration = readFileSync(
      join(repo, ".github/integration-domains.yml"),
      "utf8",
    );
    // A path the tree has, so reach follows it.
    const path = "packages/storage/src/index.ts";
    expect(existsSync(join(repo, path))).toBe(true);
    const expected = selectByReach({
      cwd: repo,
      declaration,
      domains: assign(suiteFiles(repo), readJobs(declaration)),
      changed: [path],
    });
    // Narrower than every domain, so the plan does not merely run them all.
    expect(expected.domains.length).toBeGreaterThan(0);
    expect(expected.domains.length).toBeLessThan(allDomains.length);
    const real = process.execPath.replace(/\/[^/]+$/, "");
    const pr = planWith(real, [path]);
    expect(pr.exitCode).toBe(0);
    expect(pr.stdout).not.toContain("::warning::");
    expect(pr.stderr).toContain(`domains: ${expected.reason}`);
    expect(pr.output).toMatchObject({
      tests: "true",
      domains: JSON.stringify(expected.domains),
      product: String(expected.product),
    });
    expect(pr.selected).toBe("");
    const push = planWith(real, [path], "push");
    expect(push.exitCode).toBe(0);
    expect(push.output).toMatchObject({ tests: "true", domains: ALL });
    expect(push.selected).toBe(JSON.stringify(expected.domains));
  }, 120_000);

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
      '["api","storage","docker","egress","worker","policy"]',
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
    // Another suite's test file, examples/ and tests/ outside the stacks'
    // own files reach neither the images nor the guides.
    [["tests/architecture.test.ts"], '["worker","policy"]', "false", ""],
    [
      ["tests/checkpoint-flow.test.ts"],
      '["storage","worker","policy"]',
      "false",
      "",
    ],
    [["examples/sdk-push/a.ts"], '["surface","worker","policy"]', "false", ""],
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

  /** What a domain's job loads: the bunfig preload, then its test files. */
  function jobEntries(domain: string) {
    const repo = join(import.meta.dir, "..");
    const owned = assign(suiteFiles(repo), readJobs(declaration)).get(domain);
    expect(owned?.length).toBeGreaterThan(0);
    // bun test loads the root bunfig's preload before every file of a job.
    const { preload } = (
      Bun.TOML.parse(readFileSync(join(repo, "bunfig.toml"), "utf8")) as {
        test: { preload: string[] };
      }
    ).test;
    expect(preload.length).toBeGreaterThan(0);
    return [...preload.map((p) => normalize(p)), ...(owned ?? [])];
  }

  test.each(readJobs(declaration).map(({ domain }) => domain))(
    "every path the %s domain's test files reach selects it",
    (domain) => {
      const entries = jobEntries(domain);
      // Not reads: a whole top-level directory is a root a test joins paths
      // onto ("../.."), and sessions.test.ts sends "../docs" as an escape.
      const missing = reach(entries, { rootStrings: true }).filter(
        (path) =>
          !/^[^/]+\/$/.test(path) &&
          path !== "apps/docs/" &&
          !selectDomains(declaration, [path]).domains.includes(domain),
      );
      expect(missing).toEqual([]);
    },
  );

  // The guard above holds the declaration to the package rule, so a file
  // graph that only narrows it cannot select less than the declaration does.
  test.each(readJobs(declaration).map(({ domain }) => domain))(
    "the file graph of the %s domain's test files reaches only paths the package rule reaches",
    (domain) => {
      const entries = jobEntries(domain);
      const byPackage = new Set(reach(entries, { rootStrings: true }));
      const byFile = reach(entries, { rootStrings: true, precision: "file" });
      expect(byFile.length).toBeGreaterThan(0);
      expect(byFile.filter((path) => !byPackage.has(path))).toEqual([]);
    },
  );

  // A module loaded inside a function, which no process that only imports
  // the file loads (tests/module-load.ts), still decides what a test runs.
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
      'for (const part of ["package.json", "drizzle.config.ts"]) read(join(import.meta.dir, "../..", part));',
      'function other(fixtures) { return join(fixtures, "scheduler"); }',
      'Bun.resolveSync("typescript", import.meta.dir);',
      'const root = join(import.meta.dir, "../../../..");',
      "read(join(root, path));",
      "read(join(import.meta.dir, name));",
      "read(new URL(path, import.meta.url));",
    ].join("\n");
    const own = ownPaths("packages/db/src/sessions/own-paths-probe.ts", text);
    expect(own.paths.sort()).toEqual([
      "packages/db/drizzle.config.ts",
      "packages/db/migrations/",
      "packages/db/package.json",
      "packages/db/src/scheduler/",
      "packages/db/src/schema.ts",
      "packages/db/src/sessions/__fixtures__/proc-net/",
      "packages/db/src/sessions/emergency-stop.ts",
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
      const path = "apps/control-host/src/cli/keys.ts";
      expect(existsSync(join(repo, path))).toBe(true);
      const { domains: planned } = selectByReach({
        cwd: repo,
        declaration,
        domains,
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
      "examples/a/a.ts",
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
