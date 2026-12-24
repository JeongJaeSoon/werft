import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "..", ".github", "workflows");

type Workflow = {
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

// Workflows that never run from a schedule or a path filter of their own and
// so have nothing to dispatch; each needs a reason.
const NO_DISPATCH: Record<string, string> = {
  "main-failure.yml": "workflow_run only: it reads another run's failure",
};

const files = readdirSync(dir).filter((f) => f.endsWith(".yml"));

describe("workflow_dispatch coverage", () => {
  for (const file of files) {
    const on = triggers(parse(file));
    const pr = on.pull_request as { paths?: unknown } | null | undefined;
    const needsDispatch = "schedule" in on || (pr != null && "paths" in pr);
    if (!needsDispatch) continue;
    test(`${file} can be started by hand`, () => {
      if (NO_DISPATCH[file]) return;
      expect(Object.keys(on)).toContain("workflow_dispatch");
    });
  }
});

// A pull request into a feature branch waits for no CI: the whole run comes
// once, on the pull request into main. These two run on every pull request.
const ANY_BASE = ["gitleaks.yml", "pr-ticket-ref.yml"];

test("only the secret scan and the ticket check run on a pull request into another branch", () => {
  const bases: Record<string, unknown> = {};
  for (const file of files) {
    const on = triggers(parse(file));
    if (!("pull_request" in on)) continue;
    const pr = on.pull_request as { branches?: string[]; types?: string[] };
    bases[file] = pr?.branches ?? "any";
    // `edited` would rerun everything for a changed title.
    if (!ANY_BASE.includes(file)) expect(pr?.types).toBeUndefined();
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
      /needs\.changes\.outputs\.(site|helm|k8s|ui_pack|sdk_pack)\b/.test(
        job.if ?? "",
      ),
    )
    .map(([name]) => name);

  test("the path-filtered jobs are found", () => {
    expect(filtered).toEqual(
      expect.arrayContaining([
        "docs",
        "helm-chart",
        "k8s-smoke",
        "sdk-pack-smoke",
        "ui-pack",
      ]),
    );
  });

  for (const job of new Set([...filtered, ...always])) {
    test(`${job} can be chosen`, () => {
      expect(options).toContain(job);
    });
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
  ]);
  for (const [name, steps] of picking) {
    expect([name, steps.some((run) => run?.includes("/Ruby/3.3."))]).toEqual([
      name,
      true,
    ]);
  }
});
