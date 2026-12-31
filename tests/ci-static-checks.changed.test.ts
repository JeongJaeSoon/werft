import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover } from "../.github/scripts/test-files.ts";
import {
  changedFiles,
  directImports,
  MAX_TEST_FILES,
  plan,
  pushTargets,
  runEach,
} from "../scripts/changed.ts";

const pkg = (dir: string, deps: string[] = []) => ({
  dir,
  name: dir,
  deps,
  scripts: {},
});
const packages = [
  pkg("packages/core"),
  pkg("packages/db", ["packages/core"]),
  pkg("apps/web", ["packages/db"]),
  pkg("apps/docs"),
];
const targets = [
  "packages/core",
  "packages/db",
  "apps/web",
  "apps/docs",
  "root",
  "tests",
].map((name) => ({ name, cwd: name, command: ["tsc"] }));
const suite = () => ["packages/core/a.test.ts", "tests/t.test.ts"];
const typecheck = (...files: string[]) =>
  plan("typecheck", files, packages, targets, suite);
const names = (made: ReturnType<typeof plan>) =>
  made.run === "typecheck" ? made.targets.map(({ name }) => name) : made.run;

describe("check (static) on a pull request", () => {
  test.each([
    "tsconfig.json",
    "tsconfig.base.json",
    "package.json",
    "bun.lock",
    "scripts/typecheck.ts",
    "scripts/changed.ts",
    ".github/workflows/ci.yml",
    "biome.json",
    "bunfig.toml",
    "tests/tsconfig.json",
    "patches/zod@4.1.0.patch",
  ])("%s typechecks every target", (file) => {
    const made = typecheck(file);
    expect(names(made)).toEqual(targets.map(({ name }) => name));
    expect(made.run === "typecheck" && made.label).toBe(
      "a root config changed, 6 typecheck targets: packages/core packages/db apps/web apps/docs root tests",
    );
  });

  test("a config file under a package or another workflow is no root config", () => {
    expect(names(typecheck("apps/docs/tsconfig.json"))).toEqual([
      "apps/docs",
      "root",
      "tests",
    ]);
    expect(names(typecheck(".github/workflows/images.yml"))).toBe("stop");
    expect(names(typecheck("packages/core/scripts/typecheck.ts"))).toEqual([
      "packages/core",
      "packages/db",
      "apps/web",
      "root",
      "tests",
    ]);
  });

  test("the label names the targets the log should show", () => {
    const made = typecheck("apps/web/src/a.tsx");
    expect(made.run === "typecheck" && made.label).toBe(
      "3 typecheck targets: apps/web root tests",
    );
  });

  test("documentation alone typechecks nothing and passes", () => {
    expect(typecheck("docs/a.md", "CHANGELOG.md")).toEqual({
      run: "stop",
      message: "no typecheck target changed",
    });
  });

  test("--base diffs against that commit, not the merge base with origin/main", () => {
    const calls: string[] = [];
    const files = changedFiles((...args) => {
      calls.push(args.join(" "));
      return args[0] === "diff" ? ["a.ts"] : [];
    }, "HEAD^1");
    expect(files).toEqual(["a.ts"]);
    expect(calls).toEqual([
      "diff --name-only --no-renames HEAD^1",
      "ls-files --others --exclude-standard",
    ]);
  });

  test("a file moved out of a package typechecks the package it left and its dependents", async () => {
    const dir = await mkdtemp(join(tmpdir(), "changed-move-"));
    try {
      // Rename detection on, whatever the machine's git config says.
      const run = (...args: string[]) => {
        const result = Bun.spawnSync(
          [
            "git",
            "-c",
            "diff.renames=true",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            ...args,
          ],
          { cwd: dir },
        );
        if (result.exitCode !== 0) throw new Error(result.stderr.toString());
        return result.stdout.toString().split("\n").filter(Boolean);
      };
      run("init", "-q");
      await mkdir(join(dir, "packages/core"), { recursive: true });
      await writeFile(
        join(dir, "packages/core/a.ts"),
        "export const a = 1;\n".repeat(20),
      );
      run("add", ".");
      run("commit", "-qm", "one");
      await mkdir(join(dir, "apps/docs"), { recursive: true });
      run("mv", "packages/core/a.ts", "apps/docs/a.ts");
      run("commit", "-qm", "move");

      const files = changedFiles(run, "HEAD^1");
      expect(files.sort()).toEqual(["apps/docs/a.ts", "packages/core/a.ts"]);
      expect(names(typecheck(...files))).toEqual([
        "packages/core",
        "packages/db",
        "apps/web",
        "apps/docs",
        "root",
        "tests",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

test("a push typechecks the changed packages and not the ones that depend on them", () => {
  const pushed = (...files: string[]) =>
    pushTargets(files, packages, targets).map(({ name }) => name);
  expect(pushed("packages/core/src/a.ts", "apps/docs/b.tsx")).toEqual([
    "packages/core",
    "apps/docs",
  ]);
  expect(pushed("scripts/a.ts")).toEqual(["root"]);
  expect(pushed("tests/a.test.ts")).toEqual(["tests"]);
  expect(
    pushed("tsconfig.json", "packages/db/migrations/a.sql", "scripts/a.sh"),
  ).toEqual([]);
});

describe("the tests that bun run test:changed picks", () => {
  const all = [
    "packages/core/a.test.ts",
    "packages/core/b.test.ts",
    "packages/db/c.integration.test.ts",
    "tests/t.test.ts",
  ];
  const imports = (file: string) =>
    file === "tests/t.test.ts" ? [] : ["packages/core/a.ts"];
  const picked = (files: string[], tests = all) =>
    plan("test", files, packages, targets, () => tests, imports);

  test("takes changed test files and those that import a changed file", () => {
    expect(picked(["packages/core/a.ts", "tests/t.test.ts"])).toEqual({
      run: "test",
      files: [
        "packages/core/a.test.ts",
        "packages/core/b.test.ts",
        "tests/t.test.ts",
      ],
    });
  });

  test("a changed source that no test imports itself is left to CI", () => {
    for (const file of [
      "packages/core/other.ts",
      "apps/web/src/a.tsx",
      "scripts/a.sh",
      "packages/db/migrations/0700_new.sql",
      "packages/db/c.integration.test.ts",
    ])
      expect(picked([file, "docs/a.md"], [])).toEqual({
        run: "defer",
        message:
          "not run, check in CI: no test file imports the changed source itself",
      });
    expect(picked(["docs/a.md", ".changeset/a.json"])).toEqual({
      run: "stop",
      message: "no source or test file changed",
    });
  });

  test("a root config is left to CI", () => {
    expect(picked(["bun.lock"])).toEqual({
      run: "defer",
      message: "not run, check in CI: a root config changed",
    });
  });

  test("more files than the cap are left to CI, with the count", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, n) => `packages/core/${n}.test.ts`);
    expect(picked(["packages/core/a.ts"], many(MAX_TEST_FILES)).run).toBe(
      "test",
    );
    expect(picked(["packages/core/a.ts"], many(MAX_TEST_FILES + 1))).toEqual({
      run: "defer",
      message: "not run, check in CI: 41 test files, more than the 40 run here",
    });
  });

  test("a contracts file picks the tests that import it, not the whole barrel's users", () => {
    const root = join(import.meta.dir, "..");
    const made = plan(
      "test",
      ["packages/contracts/src/shared/settings.ts"],
      packages,
      targets,
      () => discover(root, ["tests", "packages", "apps"]),
      (file) => directImports(root, file),
    );
    const files = made.run === "test" ? made.files : [];
    expect(files).toContain("packages/contracts/src/shared/settings.test.ts");
    // Imports it as @werft-ai/contracts/settings.
    expect(files).toContain("apps/worker/src/config.test.ts");
    // Imports @werft-ai/contracts, the barrel that re-exports it.
    expect(files).not.toContain("packages/contracts/src/index.test.ts");
  });

  test("directImports leaves out types, what a barrel re-exports and what does not resolve", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "direct-")));
    try {
      await writeFile(join(dir, "index.ts"), 'export * from "./deep.ts";\n');
      for (const name of ["deep", "value", "type", "later"])
        await writeFile(join(dir, `${name}.ts`), "export const a = 1;\n");
      await writeFile(
        join(dir, "a.test.ts"),
        [
          'import type { A } from "./type.ts";',
          'import "./index.ts";',
          'import { a } from "./value";',
          'import "./gone.ts";',
          'await import("./later.ts");',
        ].join("\n"),
      );
      expect(directImports(dir, "a.test.ts")).toEqual([
        "index.ts",
        "value.ts",
        "later.ts",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("each file is named before it runs, and a failure does not stop the rest", async () => {
    const log: string[] = [];
    const run = (codes: Record<string, number>) =>
      runEach(
        ["a.test.ts", "b.test.ts"],
        async (file) => {
          log.push(`ran ${file}`);
          return codes[file] ?? 0;
        },
        (line) => log.push(line),
      );

    expect(await run({ "a.test.ts": 1 })).toBe(1);
    expect(log).toEqual([
      "\n[1/2] a.test.ts",
      "ran a.test.ts",
      "\n[2/2] b.test.ts",
      "ran b.test.ts",
      "\nfailed:\na.test.ts",
    ]);
    expect(await run({})).toBe(0);
  });
});
