import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "..", ".github", "workflows");

type Workflow = {
  name?: string;
  on?: Record<string, unknown> | string | string[];
  jobs?: Record<
    string,
    { if?: string; with?: unknown; steps?: unknown[]; needs?: unknown }
  >;
};

const parse = (file: string): Workflow =>
  Bun.YAML.parse(readFileSync(join(dir, file), "utf8")) as Workflow;

const triggers = (w: Workflow): Record<string, unknown> =>
  w.on && typeof w.on === "object" && !Array.isArray(w.on) ? w.on : {};

const files = readdirSync(dir).filter((f) => f.endsWith(".yml"));

describe("workflow_dispatch coverage", () => {
  for (const file of files) {
    const on = triggers(parse(file));
    const pr = on.pull_request as { paths?: unknown } | null | undefined;
    const needsDispatch = "schedule" in on || (pr != null && "paths" in pr);
    if (!needsDispatch) continue;
    test(`${file} can be started by hand`, () => {
      expect(Object.keys(on)).toContain("workflow_dispatch");
    });
  }
});

// A pull request into a feature branch waits for no CI: the whole run comes
// once, on the pull request into main. This one runs on every pull request.
const ANY_BASE = ["gitleaks.yml"];

test("only the secret scan runs on a pull request into another branch", () => {
  const bases: Record<string, unknown> = {};
  for (const file of files) {
    const on = triggers(parse(file));
    if (!("pull_request" in on)) continue;
    const pr = on.pull_request as { branches?: string[]; types?: string[] };
    bases[file] = pr?.branches ?? "any";
    // `edited` would rerun everything for a changed title. Only the release
    // pull request's text is a setting (release-pr.yml).
    if (![...ANY_BASE, "release-pr.yml"].includes(file)) {
      expect(pr?.types ?? []).not.toContain("edited");
    }
  }
  expect(bases).toEqual(
    Object.fromEntries(
      Object.keys(bases).map((file) => [
        file,
        ANY_BASE.includes(file) ? "any" : ["main"],
      ]),
    ),
  );
  expect(Object.keys(bases)).toEqual(
    expect.arrayContaining(["ci.yml", "images.yml", ...ANY_BASE]),
  );
});

// The release pull request is pushed with a GITHUB_TOKEN, which starts no
// check: a person's "Enable auto-merge" does. A workflow left out of it would
// leave its required check waiting for good.
test("turning on auto-merge starts every workflow with a required check", () => {
  for (const file of ["ci.yml", "images.yml", ...ANY_BASE]) {
    const pr = triggers(parse(file)).pull_request as { types?: string[] };
    expect([file, pr.types]).toEqual([
      file,
      expect.arrayContaining([
        "opened",
        "synchronize",
        "reopened",
        "auto_merge_enabled",
      ]),
    ]);
  }
});

describe("release-pr.yml", () => {
  const workflow = parse("release-pr.yml");
  const { jobs = {} } = workflow as {
    jobs?: Record<
      string,
      {
        if?: string;
        permissions?: Record<string, string>;
        steps: {
          uses?: string;
          run?: string;
          with?: Record<string, unknown>;
        }[];
      }
    >;
  };

  test("only the job that installs nothing may write", () => {
    expect(jobs.sizes?.permissions).toEqual({ contents: "read" });
    expect(jobs.refresh?.permissions).toEqual({
      actions: "read",
      contents: "write",
      "pull-requests": "write",
    });
    expect(jobs.refresh?.steps.flatMap((step) => step.run ?? [])).toEqual([
      'bun .github/scripts/release-pr.ts refresh "$RUNNER_TEMP/sizes"',
    ]);
  });

  test("a rehearsal or release that starts gets its branch, and one that ended the next pull request", () => {
    expect(triggers(workflow).push).toBeUndefined();
    expect(parse("main-rehearsal.yml").name).toBe("Main rehearsal");
    expect(triggers(workflow).workflow_run).toEqual({
      workflows: ["Images", "Main rehearsal"],
      types: ["requested", "completed"],
      branches: ["main"],
    });
  });

  test("it runs main's code alone, and for no pull request but this repository's own release/next", () => {
    for (const { steps } of Object.values(jobs)) {
      const checkouts = steps.filter((step) =>
        step.uses?.startsWith("actions/checkout@"),
      );
      expect(checkouts.map((step) => step.with?.ref)).toEqual(["main"]);
    }
    const condition = (jobs.sizes?.if ?? "").replace(/\s+/g, " ");
    expect(condition).toContain(
      "|| github.event_name == 'pull_request' && github.head_ref == 'release/next' && github.event.pull_request.head.repo.full_name == github.repository ||",
    );
    // Skipped with the job before it.
    expect(jobs.refresh?.if).toBe(
      "!cancelled() && needs.sizes.result != 'skipped'",
    );
  });
});

describe("ci.yml `only` choices", () => {
  const ci = parse("ci.yml");
  const dispatch = triggers(ci).workflow_dispatch as {
    inputs: { only: { options: string[] } };
  };
  const options = dispatch.inputs.only.options;

  // Jobs that run on a path filter of `changes`, plus the ones that run only
  // on releases or by hand.
  const always = ["conformance", "e2e", "quickstart", "workspace-quota"];
  const filtered = Object.entries(ci.jobs ?? {})
    .filter(([, job]) =>
      /needs\.changes\.outputs\.(site|helm|k8s|ui_pack)\b/.test(job.if ?? ""),
    )
    .map(([name]) => name);

  test("the path-filtered jobs are found", () => {
    expect(filtered).toEqual(
      expect.arrayContaining(["docs", "helm-chart", "k8s-smoke", "ui-pack"]),
    );
  });

  for (const job of new Set([...filtered, ...always])) {
    test(`${job} can be chosen`, () => {
      expect(options).toContain(job);
    });
  }
});

test("main's full manual run, and no pull request, tests the docs as the release pull request will hold them", () => {
  const { jobs = {} } = parse("ci.yml");
  const job = jobs["release-docs"];
  expect(job?.if).toBe(
    "inputs.only == 'release-docs' || github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.only == 'all'",
  );
  const runs = ((job?.steps ?? []) as { run?: string }[]).flatMap(
    (step) => step.run ?? [],
  );
  // The release pull request's own collecting, then the docs tests.
  const collect = runs.findIndex((run) =>
    run.includes("release-pr.ts prepare"),
  );
  const tests = runs.findIndex((run) => run.includes("unit-part.ts docs"));
  expect(collect).toBeGreaterThan(-1);
  expect(tests).toBeGreaterThan(collect);
  // No job waits for it, so no required check does.
  for (const other of Object.values(jobs)) {
    expect([other.needs ?? []].flat()).not.toContain("release-docs");
  }
});

// tests/package-routes.test.ts fails in CI without `bundle`, which the runner
// image ships off PATH.
test("every ci.yml job that can pick tests/package-routes puts Ruby on PATH", () => {
  const runs = Object.entries(parse("ci.yml").jobs ?? {}).map(
    ([name, job]) =>
      [
        name,
        ((job.steps ?? []) as { run?: string }[]).map((s) => s.run),
      ] as const,
  );
  const picking = runs.filter(([, steps]) =>
    steps.some((run) =>
      /unit-part\.ts (docs|"\$UNIT")|PLAN_FILES/.test(run ?? ""),
    ),
  );
  expect(picking.map(([name]) => name).sort()).toEqual([
    "check-part",
    "docs-checks",
    "integration-domain",
    "release-docs",
  ]);
  for (const [name, steps] of picking) {
    expect([name, steps.some((run) => run?.includes("/Ruby/3.3."))]).toEqual([
      name,
      true,
    ]);
  }
});
