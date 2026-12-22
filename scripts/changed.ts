// `bun scripts/changed.ts typecheck|test`: checks only the workspace packages
// that differ from the merge base with origin/main (commits, staged, unstaged
// and untracked files). Locally it is the shortcut for the whole run; a pull
// request's `check (static)` runs `typecheck --base HEAD^1` (the merge's first
// parent), and a main push still typechecks everything.
//
// typecheck also takes the packages that depend on a changed one, because a
// broken type surfaces where it is used. The tests take only the changed
// packages: a dependent's tests cannot fail on a type, and the rest is CI's.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { discover } from "../.github/scripts/test-files.ts";
import {
  defaultJobs,
  runAll,
  type Target,
  typecheckTargets,
  type Workspace,
  workspaces,
} from "./typecheck.ts";

const ROOT_CONFIG = /^(tsconfig[^/]*\.json|package\.json|bun\.lock)$/;
// What decides how the typecheck runs, or which targets it takes; a change to
// one of them typechecks everything, but tests only what changed. A patch
// rewrites a dependency's types; tests/tsconfig.json is no package's.
const TYPECHECK_CONFIG =
  /^(scripts\/typecheck\.ts|scripts\/changed\.ts|\.github\/workflows\/ci\.yml|biome\.json|bunfig\.toml|tests\/tsconfig\.json|patches\/[^/]+\.patch)$/;
// Test directories outside the workspaces, run by `bun run test` as well.
const TEST_ROOTS = ["tests", "examples"];

// Integration files are CI's: their domains need a real database.
const IGNORE_INTEGRATION = "--path-ignore-patterns=**/*.integration.test.ts";

const root = join(import.meta.dir, "..");

function git(...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: root });
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().split("\n").filter(Boolean);
}

export type Selection = {
  all: boolean;
  changed: Set<string>;
  affected: Set<string>;
  // A TypeScript file outside every workspace changed.
  loose: boolean;
};

export function select(files: string[], packages: Workspace[]): Selection {
  const changed = new Set(
    packages
      .filter(({ dir }) => files.some((file) => file.startsWith(`${dir}/`)))
      .map(({ dir }) => dir),
  );
  const names = new Set(
    packages.filter(({ dir }) => changed.has(dir)).map(({ name }) => name),
  );
  const affected = new Set(changed);
  // Grows until no package depends on one it already holds.
  for (let grew = true; grew; ) {
    grew = false;
    for (const { dir, name, deps } of packages) {
      if (!affected.has(dir) && deps.some((dep) => names.has(dep))) {
        affected.add(dir);
        names.add(name);
        grew = true;
      }
    }
  }
  return {
    all: files.some((file) => ROOT_CONFIG.test(file)),
    changed,
    affected,
    loose: files.some(
      (file) =>
        /\.tsx?$/.test(file) &&
        !packages.some(({ dir }) => file.startsWith(`${dir}/`)),
    ),
  };
}

// Committed, staged and unstaged changes since `base` (the merge base with
// origin/main when none is given), plus new files. A moved file names its old
// path too: the package it left changed as well.
export function changedFiles(
  run: (...args: string[]) => string[],
  base?: string,
): string[] {
  return [
    ...run(
      "diff",
      "--name-only",
      "--no-renames",
      ...(base ? [base] : run("merge-base", "origin/main", "HEAD")),
    ),
    ...run("ls-files", "--others", "--exclude-standard"),
  ];
}

export type Plan =
  | { run: "stop"; message: string }
  | { run: "typecheck"; targets: Target[]; label: string }
  | { run: "test"; filters: string[] };

// What to run for the changed files; `suite` lists every test file in the repo
// and is only called when tests are picked. The conditions are tested without
// git or bun.
export function plan(
  mode: "typecheck" | "test",
  files: string[],
  packages: Workspace[],
  targets: Target[],
  suite: () => string[],
): Plan {
  const selection = select(files, packages);

  if (mode === "typecheck") {
    const all =
      selection.all || files.some((file) => TYPECHECK_CONFIG.test(file));
    // root and tests import the packages, so any change reaches them.
    const rest = selection.changed.size > 0 || selection.loose;
    const picked = targets.filter(
      ({ name }) =>
        all ||
        selection.affected.has(name) ||
        ((name === "root" || name === "tests") && rest),
    );
    if (picked.length === 0)
      return { run: "stop", message: "no typecheck target changed" };
    return {
      run: "typecheck",
      targets: picked,
      label: `${all ? "a root config changed, " : ""}${picked.length} typecheck targets: ${picked.map(({ name }) => name).join(" ")}`,
    };
  }

  const filters = selection.all
    ? ["tests", "packages", "apps", "examples"]
    : [
        ...[...selection.changed].map((dir) => `${dir}/`),
        ...TEST_ROOTS.filter((dir) =>
          files.some((file) => file.startsWith(`${dir}/`)),
        ).map((dir) => `${dir}/`),
      ];
  // No filter would make `bun test` run everything, and only integration files
  // behind the filters leave it nothing to run (it exits 1 then).
  const runnable = suite().filter(
    (file) =>
      !file.endsWith(".integration.test.ts") &&
      filters.some((filter) => file.includes(filter)),
  );
  if (runnable.length === 0)
    return { run: "stop", message: "no test file in the changed packages" };
  return { run: "test", filters };
}

export function testRun(
  filters: string[],
  env: Record<string, string | undefined>,
) {
  return {
    argv: ["bun", "test", ...filters, IGNORE_INTEGRATION],
    // The empty URL keeps the tests on PGlite instead of a real database.
    env: { ...env, QUEUE_DATABASE_URL: "" },
  };
}

async function main(args: string[]) {
  const usage =
    "usage: bun scripts/changed.ts typecheck|test [--base <commit>]";
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args,
      options: { base: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
  } catch {
    console.error(usage);
    return 2;
  }
  const [mode, ...extra] = parsed.positionals;
  const base = parsed.values.base;
  if ((mode !== "typecheck" && mode !== "test") || extra.length > 0) {
    console.error(usage);
    return 2;
  }
  if (base !== undefined && (typeof base !== "string" || base === "")) {
    console.error("--base needs a commit");
    return 2;
  }
  let files: string[];
  try {
    files = changedFiles(git, base);
  } catch (error) {
    console.error(
      base
        ? `cannot compare with ${base}: ${error}`
        : `cannot compare with origin/main (run \`git fetch origin main\`): ${error}`,
    );
    return 2;
  }
  const picked = plan(
    mode,
    files,
    workspaces(root),
    typecheckTargets(root),
    () => discover(root, ["tests", "packages", "apps", "examples"]),
  );
  if (picked.run === "stop") {
    console.log(picked.message);
    return 0;
  }
  if (picked.run === "typecheck") {
    console.log(picked.label);
    return runAll(picked.targets, defaultJobs());
  }
  const { argv, env } = testRun(picked.filters, process.env);
  const child = Bun.spawn(argv, {
    cwd: root,
    env,
    stdio: ["inherit", "inherit", "inherit"],
  });
  return child.exited;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
