import { describe, expect, test } from "bun:test";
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

const root = join(import.meta.dir, "..");
const parse = (file: string) =>
  Bun.YAML.parse(readFileSync(join(root, file), "utf8")) as {
    on: Record<
      string,
      { branches?: string[]; tags?: string[]; paths?: string[] } | null
    >;
    concurrency?: { group: string; "cancel-in-progress": boolean };
    permissions?: Record<string, string>;
    jobs: Record<
      string,
      {
        if?: string;
        needs?: string | string[];
        permissions?: Record<string, string>;
        environment?: { name: string };
        outputs?: Record<string, string>;
        steps?: {
          name?: string;
          run?: string;
          uses?: string;
          id?: string;
          if?: string;
          env?: Record<string, string>;
          with?: Record<string, string | number>;
          "continue-on-error"?: boolean;
        }[];
        "timeout-minutes"?: number;
      }
    >;
  };

const pages = parse(".github/workflows/pages.yml");
const ci = parse(".github/workflows/ci.yml");

describe("pages.yml", () => {
  test("picks what the site should be before anything is built", () => {
    const target = pages.jobs.target;
    expect(target?.needs).toBeUndefined();
    // The run list holds the manual runs on main.
    expect(target?.permissions).toEqual({ contents: "read", actions: "read" });
    expect(target?.outputs).toEqual({ sha: "${{ steps.target.outputs.sha }}" });
    const steps = target?.steps ?? [];
    // Ancestry on main needs the whole history and every tag.
    expect(steps[0]?.with).toEqual({ "fetch-depth": 0 });
    const pick = steps.find((s) => s.id === "target");
    expect(pick?.run).toBe(".github/scripts/pages-target.sh");
    expect(Object.keys(pick?.env ?? {}).sort()).toEqual([
      "GH_REPO",
      "GH_TOKEN",
    ]);
    expect(pages.jobs.docs?.needs).toEqual(["target"]);
  });

  test("only the deploy job can write to Pages, and only from a release tag or main with Pages enabled", () => {
    expect(pages.permissions).toEqual({ contents: "read" });
    const writers = Object.entries(pages.jobs)
      .filter(([, job]) => job.permissions?.pages === "write")
      .map(([name]) => name);
    expect(writers).toEqual(["deploy"]);
    const deploy = pages.jobs.deploy;
    expect(deploy?.needs).toEqual(["target", "docs"]);
    expect(deploy?.if).toBe(
      "(startsWith(github.ref, 'refs/tags/v') || github.ref == 'refs/heads/main') && vars.PAGES_ENABLED == 'true'",
    );
    expect(deploy?.environment?.name).toBe("github-pages");
    // A tag can point anywhere; deploy only reviewed commits, before upload.
    const steps = deploy?.steps ?? [];
    const onMain = steps.findIndex((s) => s.name === "Commit must be on main");
    expect(steps[onMain]?.env?.TARGET_SHA).toBe(
      "${{ needs.target.outputs.sha }}",
    );
    // A release's commit is off main: main's script makes it again.
    expect(steps[onMain]?.run).toMatch(
      /git merge-base --is-ancestor "\$TARGET_SHA" origin\/main[\s\S]*worktree add .* origin\/main\n[\s\S]*release-pr\.ts made "\$TARGET_SHA"[\s\S]*exit 1/,
    );
    const firstUpload = steps.findIndex((s) =>
      s.uses?.startsWith("actions/upload-pages-artifact@"),
    );
    expect(onMain).toBeGreaterThan(-1);
    expect(onMain).toBeLessThan(firstUpload);
  });

  test("a stalled Pages deployment is abandoned early and tried once more inside the job limit", () => {
    const deploy = pages.jobs.deploy;
    const steps = deploy?.steps ?? [];
    const attempts = steps.filter((s) =>
      s.uses?.startsWith("actions/deploy-pages@"),
    );
    expect(attempts.map((s) => s.id)).toEqual(["deploy", "retry"]);
    expect(attempts[0]?.["continue-on-error"]).toBe(true);
    expect(attempts[1]?.if).toBe("steps.deploy.outcome == 'failure'");
    const waitMs = attempts.map((s) => Number(s.with?.timeout));
    // Healthy deploys take under 30s; both attempts plus the ~2 min of
    // assembly before them must fit the job limit.
    // The action replaces a zero or negative value with its 10 minute default.
    for (const ms of waitMs) expect(ms).toBe(180_000);
    // The last attempt must fail the job when it fails.
    expect(attempts[1]?.["continue-on-error"]).toBeUndefined();
    const total = waitMs.reduce((a, b) => a + b, 0) / 60_000 + 3;
    expect(total).toBeLessThan(deploy?.["timeout-minutes"] ?? 0);
  });

  test("assembles the site with the script ci.yml uses", () => {
    const runs = (jobs: typeof pages.jobs, name: string) =>
      (jobs[name]?.steps ?? []).map((step) => step.run ?? "").join("\n");
    for (const { jobs } of [pages, ci])
      expect(runs(jobs, "docs")).toMatch(
        /bun(-install\.sh| install) --frozen-lockfile[\s\S]*scripts\/pages-site\.sh apps\/docs\/out _site/,
      );
  });

  test("deploys the site the docs job assembled", () => {
    const artifact = (job: string, action: string) =>
      pages.jobs[job]?.steps?.find((s) => s.uses?.startsWith(action))?.with;
    const up = artifact("docs", "actions/upload-artifact@");
    expect(up).toMatchObject({ path: "_site", "if-no-files-found": "error" });
    expect(artifact("deploy", "actions/download-artifact@")).toEqual({
      name: up?.name ?? "",
      path: "_site",
    });
    const site = artifact("deploy", "actions/upload-pages-artifact@");
    expect(site?.path).toBe("_site");
    // A re-run keeps the earlier attempt's artifact, and deploy-pages refuses
    // a name that is there twice.
    expect(site?.name).toContain("github.run_attempt");
    for (const step of pages.jobs.deploy?.steps ?? []) {
      if (!step.uses?.startsWith("actions/deploy-pages@")) continue;
      expect(step.with?.artifact_name).toBe(site?.name);
    }
  });

  test.each([
    ["missing", undefined],
    ["empty", ""],
    ["without an API", '{"openapi":"3.1.0","paths":{}}'],
  ])("no site is assembled from a specification that is %s", (_, spec) => {
    const work = mkdtempSync(join(tmpdir(), "pages-site-"));
    try {
      cpSync(join(root, "docs/api"), join(work, "docs/api"), {
        recursive: true,
      });
      mkdirSync(join(work, "docs-out"));
      if (spec !== undefined)
        writeFileSync(join(work, "docs/openapi.json"), spec);
      const run = Bun.spawnSync(
        ["bash", join(root, "scripts/pages-site.sh"), "docs-out", "_site"],
        { cwd: work },
      );
      expect(run.exitCode).toBe(1);
      expect(run.stderr.toString()).toContain("::error::docs/openapi.json");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("the assembled site holds the specification the API reference reads", () => {
    const work = mkdtempSync(join(tmpdir(), "pages-site-"));
    try {
      const docs = join(work, "docs-out");
      const site = join(work, "site");
      mkdirSync(docs);
      const run = Bun.spawnSync(["bash", "scripts/pages-site.sh", docs, site], {
        cwd: root,
      });
      expect(run.exitCode).toBe(0);
      const page = readFileSync(join(site, "api/index.html"), "utf8");
      const url = page.match(/data-url="([^"]+)"/)?.[1];
      expect(url).toBeDefined();
      const spec = (file: string) => JSON.parse(readFileSync(file, "utf8"));
      expect(spec(join(site, "api", url ?? ""))).toEqual(
        spec(join(root, "docs/openapi.json")),
      );
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("ci.yml and the Pages deploy", () => {
  test("the deploy and its upload are gone from ci.yml", () => {
    const text = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
    expect(text).not.toContain("deploy-pages");
    expect(text).not.toContain("name: pages-site");
    expect(text).not.toContain("PAGES_ENABLED");
  });

  test("a main push builds no site job; a pull request still does", () => {
    expect(ci.jobs.docs?.if).toContain("github.event_name != 'push'");
    // The Pages layout and size checks are steps of `docs`, skipped with it.
    expect(ci.jobs.pages).toBeUndefined();
  });

  test("the check verdict consumes planned PR site proofs; main builds stay delegated", () => {
    expect(ci.jobs.check?.needs).toEqual(expect.arrayContaining(["docs"]));
    for (const name of ["integration", "e2e", "quickstart"]) {
      const needs = [ci.jobs[name]?.needs ?? []].flat();
      expect(needs).not.toContain("docs");
    }
  });
});

// A main writer would build the site on every push that changes it to save
// the 26 s a warm Next cache takes off a 74 s build (2026-11-28), and the
// restore alone never hit: no step keeps a Next cache.
test("the docs builds keep no Next cache", () => {
  for (const steps of [ci.jobs.docs?.steps ?? [], pages.jobs.docs?.steps ?? []])
    expect(steps.filter((s) => s.uses?.startsWith("actions/cache"))).toEqual(
      [],
    );
});
