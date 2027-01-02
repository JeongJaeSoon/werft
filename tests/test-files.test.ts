import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  discover,
  suiteFiles,
  testFilters,
} from "../.github/scripts/test-files.ts";

const repo = join(import.meta.dir, "..");

describe("test-files.ts", () => {
  test("reads the filters from the test script it stands in for", async () => {
    const pkg = await Bun.file(join(repo, "package.json")).json();

    expect(testFilters(pkg.scripts.test)).toEqual([
      "tests",
      "packages",
      "apps",
    ]);
    expect(() => testFilters("bun test --timeout 5000 tests")).toThrow(
      /no longer `bun test <dirs>`/,
    );
  });

  test("discovers what bun test would: a filter matches anywhere in the path, hidden directories and node_modules are skipped", async () => {
    const root = await mkdtemp(join(tmpdir(), "test-files-"));
    try {
      for (const path of [
        "alpha/one.test.ts",
        "alpha/two_test.tsx",
        "alpha/three.spec.js",
        "alpha/four_spec.mts",
        "alpha/nested/five.test.cjs",
        "alpha/helper.ts",
        "alpha/server.integration.ts",
        "alpha/node_modules/dep/x.test.ts",
        "alpha/.cache/y.test.ts",
        "hid/.hidden/alpha/z.test.ts",
        "beta/six.test.ts",
        "gamma/seven.test.ts",
        "xalpha-e2e/eight.test.ts",
        "gamma/beta-side/nine.test.ts",
      ]) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), "");
      }

      expect(discover(root, ["alpha", "beta"])).toEqual([
        "alpha/four_spec.mts",
        "alpha/nested/five.test.cjs",
        "alpha/one.test.ts",
        "alpha/three.spec.js",
        "alpha/two_test.tsx",
        "beta/six.test.ts",
        "gamma/beta-side/nine.test.ts",
        "xalpha-e2e/eight.test.ts",
      ]);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  test("the suite leaves out only the files a ci.yml job of their own runs", async () => {
    const suite = new Set(suiteFiles(repo));
    const { jobs } = Bun.YAML.parse(
      await Bun.file(join(repo, ".github/workflows/ci.yml")).text(),
    ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    const commands = Object.values(jobs).flatMap(
      ({ steps }) => steps?.flatMap(({ run }) => run ?? []) ?? [],
    );

    const left = discover(repo, ["tests", "packages", "apps"]).filter(
      (path) => !suite.has(path),
    );
    expect(left).toEqual(["tests/test-ops.test.ts"]);
    for (const path of left) {
      expect(commands.some((run) => run.includes(`bun test ./${path} `))).toBe(
        true,
      );
    }
  });

  test("a workflow runs every test file under .github, which the suite skips", async () => {
    const files = (pattern: string) =>
      Array.fromAsync(new Bun.Glob(pattern).scan({ cwd: repo, dot: true }));
    const commands: string[] = [];
    for (const path of await files(".github/workflows/*.yml")) {
      const { jobs } = Bun.YAML.parse(
        await Bun.file(join(repo, path)).text(),
      ) as { jobs: Record<string, { steps?: { run?: string }[] }> };
      for (const { steps } of Object.values(jobs))
        commands.push(
          ...(steps ?? []).flatMap(({ run }) => run?.split("\n") ?? []),
        );
    }

    const tests = await files(".github/**/*.test.{ts,tsx}");
    expect(tests).not.toEqual([]);
    expect(
      tests.filter(
        (path) =>
          !commands.some((run) => {
            const command = run.trim();
            return (
              command.startsWith("bun test ") &&
              command.split(" ").includes(`./${path}`)
            );
          }),
      ),
    ).toEqual([]);
  });
});
