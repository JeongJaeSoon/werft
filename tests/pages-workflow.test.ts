import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
    expect(steps[onMain]?.env).toEqual({
      TARGET_SHA: "${{ needs.target.outputs.sha }}",
    });
    expect(steps[onMain]?.run).toContain(
      'git merge-base --is-ancestor "$TARGET_SHA" origin/main',
    );
    const firstUpload = steps.findIndex((s) =>
      s.uses?.startsWith("actions/upload-pages-artifact@"),
    );
    expect(onMain).toBeGreaterThan(-1);
    expect(onMain).toBeLessThan(firstUpload);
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
      const served = readFileSync(join(site, "api", url ?? ""));
      expect(served.equals(readFileSync(join(root, "docs/openapi.json")))).toBe(
        true,
      );
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("ci.yml and the Pages deploy", () => {
  test("the check verdict consumes planned PR site proofs; main builds stay delegated", () => {
    expect(ci.jobs.check?.needs).toEqual(
      expect.arrayContaining(["docs", "pages"]),
    );
    for (const name of ["integration", "e2e", "quickstart"]) {
      const needs = [ci.jobs[name]?.needs ?? []].flat();
      for (const site of ["docs", "pages"]) expect(needs).not.toContain(site);
    }
  });
});
