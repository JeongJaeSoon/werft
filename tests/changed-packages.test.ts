import { describe, expect, test } from "bun:test";
import { changedFiles, plan } from "../scripts/changed.ts";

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
  ])("%s typechecks every target", (file) => {
    const made = typecheck(file);
    expect(names(made)).toEqual(targets.map(({ name }) => name));
    expect(made.run === "typecheck" && made.label).toBe(
      "a root config changed, 6 typecheck targets: packages/core packages/db apps/web apps/docs root tests",
    );
  });

  test("a typecheck config file tests only what changed, unlike a root config", () => {
    for (const file of [".github/workflows/ci.yml", "biome.json"])
      expect(plan("test", [file], packages, targets, suite)).toEqual({
        run: "stop",
        message: "no test file in the changed packages",
      });
    expect(plan("test", ["bun.lock"], packages, targets, suite).run).toBe(
      "test",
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
      "diff --name-only HEAD^1",
      "ls-files --others --exclude-standard",
    ]);
  });
});
