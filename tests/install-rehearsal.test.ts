import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const text = readFileSync(
  join(root, ".github/workflows/install-rehearsal.yml"),
  "utf8",
);

type Step = {
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
};
type Job = { if?: string; needs?: string | string[]; steps: Step[] };
const workflow = Bun.YAML.parse(text) as {
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};

describe("install rehearsal workflow", () => {
  test("reads with contents: read only and never needs a credential", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toMatch(/packages:/);
    expect(text).not.toMatch(
      /docker\/login-action|docker login|helm registry login/,
    );
  });

  test("pins every action by a full commit sha", () => {
    const uses = Object.values(workflow.jobs)
      .flatMap((job) => job.steps)
      .map((step) => step.uses)
      .filter((use): use is string => use !== undefined)
      .filter((use) => !use.startsWith("./"));
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) expect(use).toMatch(/@[0-9a-f]{40}$/);
  });

  test("installs only what the release publishes, or, told so, what the checkout builds", () => {
    // No image is built and no chart is packaged from this checkout.
    expect(text).not.toMatch(
      /docker (buildx )?build|chart-package|deploy\/helm/,
    );
    expect(text).not.toMatch(/local\.sh/);
    // The bundle alone is run, never the checkout's own scripts/test-ops.sh.
    const compose = workflow.jobs.compose?.steps ?? [];
    for (const { run } of compose) {
      expect(run ?? "").not.toMatch(/(^|[\s"])scripts\/test-ops\.sh/m);
    }
    expect(text).toContain(
      "TEST_OPS_SCRIPT=$RUNNER_TEMP/bundle/werft-test-ops-$TAG/scripts/test-ops.sh",
    );
    expect(workflow.jobs.release?.if).toBe(
      "github.event_name != 'pull_request' && github.event.inputs.from_source != 'true'",
    );
    const built = compose.filter(
      ({ run }) => run?.includes("test-ops-runtime/bundle.sh") ?? false,
    );
    expect(built.map((step) => step.if)).toEqual([
      "needs.release.result == 'skipped'",
    ]);
    const kind = workflow.jobs.kind?.steps.map((step) => step.run ?? "") ?? [];
    expect(kind.some((run) => run.includes("helm pull"))).toBe(true);
    expect(kind.some((run) => run.includes("CHART_PACKAGE="))).toBe(true);
  });

  test("the pull steps run with a Docker and Helm config that holds no login", () => {
    const runs = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.map((step) => step.run ?? ""),
    );
    const pulls = runs.filter(
      (run) => run.includes("docker pull") || run.includes("helm pull"),
    );
    expect(pulls).toHaveLength(2);
    for (const run of pulls)
      expect(run).toContain('DOCKER_CONFIG="$RUNNER_TEMP/no-login"');
  });

  test("pulls no image of the Codex engine, which no control host runs beside", () => {
    expect(text).not.toContain("worker-codex");
  });

  test("passes the dispatch inputs through env, not into the script text", () => {
    expect(text).not.toMatch(/run:[^\n]*\$\{\{ *github\.event\.inputs/);
    const read = workflow.jobs.release?.steps.find((step) => step.run);
    expect(read?.run).not.toContain("${{");
  });

  test("the compose job's readiness check requires a 200", () => {
    expect(text).toContain("/readyz");
    expect(text).toContain('[ "$code" = 200 ]');
  });

  test("both installs are given no option about the conversation runtime and need it up", () => {
    const runs = (job: string) =>
      workflow.jobs[job]?.steps.map((step) => step.run ?? "") ?? [];
    const compose = runs("compose");
    const deploy = compose.findIndex((run) =>
      run.includes('"$TEST_OPS_SCRIPT" deploy "$RUNNER_TEMP/release.json"\n'),
    );
    // While it is still up, the first account logs in through a browser.
    const login = compose.findIndex((run) =>
      run.includes("first-owner.scene.ts"),
    );
    expect(login).toBeGreaterThan(deploy);
    const seen = compose.findIndex((run) => run.includes("(healthy)"));
    expect(deploy).toBeGreaterThan(-1);
    expect(seen).toBeGreaterThan(deploy);
    expect(compose[seen]).toContain("start --no-conversation-runtime");
    expect(compose[seen]).toContain('[ -z "$off" ]');
    expect(runs("kind").join("\n")).toContain(
      "rollout status deploy/werft-conversation-runtime",
    );
  });
});

describe("rehearsal-release.sh", () => {
  const script = join(root, ".github/scripts/rehearsal-release.sh");
  const run = (...args: string[]) =>
    Bun.spawnSync(["bash", script, ...args], {
      env: { PATH: process.env.PATH ?? "", REHEARSAL_REPOSITORY: "o/r" },
    });

  test("refuses a tag that is not a release tag before any request", () => {
    const result = run("main", "/nonexistent-out");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("not a release tag");
  });

  test("refuses an override that is not a sha256 digest", () => {
    const result = run("v1.2.3", "/nonexistent-out", "latest");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("not a digest");
  });
});
