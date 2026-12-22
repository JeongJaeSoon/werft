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
