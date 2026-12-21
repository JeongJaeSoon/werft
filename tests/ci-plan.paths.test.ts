import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The path lists of .github/scripts/ci-plan.sh, one row per path: which of
// its is_*_path functions accept it (the `is_` and `_path` left off). The
// plan's combinations of these answers stay in tests/ci-plan.test.ts, which
// runs the whole script on a git repository; here only the functions run, all
// rows in one bash process.
// site, helm and ui_pack take every ci_core path as well.
const ROWS: [path: string, accepted: string][] = [
  // Prose and repository metadata: a pull request of these alone is docs-only.
  ["README.md", "doc"],
  ["AGENTS.md", "doc"],
  ["CONTRIBUTING.md", "doc"],
  ["docs/settings.md", "doc"],
  ["docs/space ' quote name.md", "doc"],
  [".claude/skills/verify/SKILL.md", "doc"],
  [".claude/skills/verify/run.sh", "doc"],
  [".claude/skills/verify/scripts/shot.mjs", "doc"],
  [".github/ISSUE_TEMPLATE/bug.yml", "doc"],
  [".github/pull_request_template.md", "doc"],
  // The docs site's pages are prose its own job also builds.
  ["apps/docs/content/docs/intro.mdx", "doc site"],
  // Generated, executable and workflow files next to prose are not prose, nor
  // is a README inside a package, an upper-case extension or site data.
  ["CHANGELOG.md", ""],
  ["packages/x/README.md", ""],
  ["docs/page.MD", ""],
  ["apps/docs/content/docs/meta.json", "site"],
  ["apps/docs/next.config.ts", "site"],
  ["packages/db/src/query.ts", ""],
  ["THIRD_PARTY_NOTICES.md", "publish"],
  ["scripts/verify/github-sandbox/settings.json", ""],
  ["scripts/verify/up.sh", ""],
  [".github/workflows/ci.yml", "k8s ci_core site helm ui_pack"],
  [".github/actions/setup/README.md", "k8s ci_core site helm ui_pack"],
  [".github/scripts/ci-plan.sh", "k8s ci_core site helm ui_pack"],
  [".github/scripts/ci-reuse.sh", "ci_core site helm ui_pack"],
  // Only an existing .md file directly in changelog.d/ is a fragment; anything
  // else there is a path no list sorts.
  ["changelog.d/94S-1.md", "doc fragment"],
  ["changelog.d/94S-2.md", "ci_core site helm ui_pack"],
  ["changelog.d/94S-1.txt", "ci_core site helm ui_pack"],
  ["changelog.d/a/94S-1.md", "ci_core site helm ui_pack"],
  ["changelog.d/.md", "ci_core site helm ui_pack"],
  // What the kind install builds or runs: a pull request runs k8s-smoke.
  ["deploy/kind/up.sh", "k8s"],
  ["deploy/kind/smoke.sh", "k8s"],
  ["deploy/helm/werft/templates/api.yaml", "k8s helm"],
  ["deploy/helm/werft/values.yaml", "k8s helm"],
  ["packages/adapters/execution/kubernetes/src/backend.ts", "k8s"],
  ["apps/control-host/src/scheduler/launch.ts", "k8s"],
  ["packages/platform/src/scheduler/index.ts", "k8s"],
  ["packages/testkit/src/fakes/github-main.ts", "k8s"],
  ["packages/testkit/src/fakes/anthropic-main.ts", "k8s"],
  ["infra/localstack/init/10-create-resources.sh", "k8s helm"],
  ["apps/worker/Dockerfile", "k8s"],
  ["apps/web/Dockerfile", "k8s"],
  [".dockerignore", "k8s ci_core site helm ui_pack"],
  ["bun.lock", "k8s ci_core site helm ui_pack"],
  ["scripts/bun-install.sh", "k8s ci_core site helm ui_pack"],
  [".github/actions/image-cache/action.yml", "k8s ci_core site helm ui_pack"],
  // App code, tests and generated API docs: no conditional job's own path.
  ["packages/db/src/a.ts", ""],
  ["apps/control-host/src/api/a.ts", ""],
  ["apps/worker/src/a.ts", ""],
  ["apps/web/src/app.tsx", ""],
  ["apps/egress-proxy/src/a.ts", ""],
  ["tests/a.test.ts", ""],
  [".github/scripts/unit-part.ts", ""],
  ["docs/api/index.html", "site"],
  // What a main push also runs the kind jobs for; a pull request does not.
  [".github/workflows/images.yml", "ci_core site helm ui_pack publish"],
  [".github/scripts/chart-package.ts", "helm publish"],
  [".github/scripts/chart-push.sh", "helm publish"],
  [".github/scripts/image-promote.sh", "publish"],
  [".github/scripts/release-auto.sh", "publish"],
  ["scripts/k8s-api.sh", "publish"],
  ["scripts/lib/seed-credentials.sh", "publish"],
  ["scripts/image-prune.sh", "publish"],
  ["scripts/fetch-pinned.ts", "helm publish"],
  ["package.json", "ci_core site helm ui_pack publish"],
  ["apps/worker/package.json", "ci_core site helm ui_pack publish"],
  ["apps/web/package.json", "ci_core site helm ui_pack publish"],
  ["packages/db/package.json", "ci_core site helm ui_pack publish"],
  ["bunfig.toml", "ci_core site helm ui_pack publish"],
  ["tsconfig.base.json", "ci_core site helm ui_pack publish"],
  ["packages/adapters/runtimes/registry/src/index.ts", "publish"],
  ["packages/runtime-core/src/image-runtime.ts", "helm publish"],
  ["apps/worker/src/image-runtime.ts", "publish"],
  ["apps/worker/git-hooks/pre-push", "publish"],
  ["apps/worker/managed-settings.json", "publish"],
  ["packages/testkit/src/seed-credentials-main.ts", "publish"],
  ["packages/testkit/src/fakes/github.ts", "publish"],
  ["packages/testkit/src/git-http.ts", "publish"],
  ["apps/control-host/src/cli/settings.ts", "publish"],
  ["scripts/third-party-notices.ts", "publish"],
  ["scripts/image-packages.ts", "publish"],
  ["tests/e2e/owner-cookie.ts", "publish"],
  ["tests/e2e/client.ts", "publish"],
  ["tests/fixtures/settings/fake-model.json", "publish"],
  // Root files other than prose and directories no list knows: everything.
  [".github/workflows/pages.yml", "ci_core site helm ui_pack"],
  ["biome.json", "ci_core site helm ui_pack"],
  ["compose.yaml", "ci_core site helm ui_pack"],
  ["LICENSE", "ci_core site helm ui_pack"],
  ["new-directory/notes.md", "ci_core site helm ui_pack"],
  ["new-directory/file.md", "ci_core site helm ui_pack"],
  // Each conditional job's own paths.
  ["apps/docs/app/page.tsx", "site"],
  ["docs/openapi.json", "site"],
  ["packages/ui/src/button.tsx", "site ui_pack"],
  ["scripts/ui-pack-smoke.ts", "ui_pack"],
];

const FUNCTIONS = [
  "doc",
  "fragment",
  "k8s",
  "ci_core",
  "site",
  "helm",
  "ui_pack",
  "publish",
];

const cwd = mkdtempSync(join(tmpdir(), "ci-plan-paths-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

/** Each path with the functions that accept it, in FUNCTIONS order. */
function classify(paths: string[]) {
  const body = readFileSync(
    join(import.meta.dir, "../.github/scripts/ci-plan.sh"),
    "utf8",
  );
  const defs = [...body.matchAll(/^is_[a-z0-9_]+\(\) \{\n[\s\S]*?^\}$/gm)]
    .map(([def]) => def)
    .join("\n");
  // A fragment must exist on disk; the rest of changelog.d/ only as named.
  mkdirSync(join(cwd, "changelog.d/a"), { recursive: true });
  for (const file of ["94S-1.md", "94S-1.txt", "a/94S-1.md", ".md"])
    writeFileSync(join(cwd, "changelog.d", file), "");
  const loop = FUNCTIONS.map(
    (name) => `is_${name}_path "$p" && printf ' %s' ${name};`,
  ).join(" ");
  const result = Bun.spawnSync(
    [
      "bash",
      "-c",
      `${defs}\nwhile IFS= read -r -d '' p; do printf '%s\\t' "$p"; ${loop} printf '\\0'; done`,
    ],
    {
      cwd,
      stdin: new TextEncoder().encode(paths.map((p) => `${p}\0`).join("")),
    },
  );
  expect(result.stderr.toString()).toBe("");
  return new Map(
    result.stdout
      .toString()
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [path = "", names = ""] = line.split("\t");
        return [path, names.trim()];
      }),
  );
}

test("every function of ci-plan.sh is in the table, and no other", () => {
  const body = readFileSync(
    join(import.meta.dir, "../.github/scripts/ci-plan.sh"),
    "utf8",
  );
  const defined = [...body.matchAll(/^is_([a-z0-9_]+)_path\(\) \{$/gm)].map(
    ([, name]) => name,
  );
  expect(defined.sort()).toEqual([...FUNCTIONS].sort());
});

test("each path is accepted by exactly the functions its row names", () => {
  const got = classify(ROWS.map(([path]) => path));
  expect(ROWS.map(([path]) => [path, got.get(path)])).toEqual(ROWS);
});

test("a path with a newline stays one path", () => {
  const path = "docs/space ' quote\nname.md";
  expect(classify([path]).get(path)).toBe("doc");
});
