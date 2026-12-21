// `bun scripts/changed.ts typecheck|test`: checks only the workspace packages
// that differ from the merge base with origin/main (commits, staged, unstaged
// and untracked files). CI runs everything, so this is the local shortcut.
//
// typecheck also takes the packages that depend on a changed one, because a
// broken type surfaces where it is used. The tests take only the changed
// packages: a dependent's tests cannot fail on a type, and the rest is CI's.
import { join } from "node:path";
import { discover } from "../.github/scripts/test-files.ts";
import {
  LOCAL_JOBS,
  runAll,
  type Target,
  typecheckTargets,
  type Workspace,
  workspaces,
} from "./typecheck.ts";

const ROOT_CONFIG = /^(tsconfig[^/]*\.json|package\.json|bun\.lock)$/;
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

// Committed, staged and unstaged changes since the merge base, plus new files.
export function changedFiles(run: (...args: string[]) => string[]): string[] {
  return [
    ...run("diff", "--name-only", ...run("merge-base", "origin/main", "HEAD")),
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
    // root and tests import the packages, so any change reaches them.
    const rest = selection.changed.size > 0 || selection.loose;
    const picked = targets.filter(
      ({ name }) =>
        selection.all ||
        selection.affected.has(name) ||
        ((name === "root" || name === "tests") && rest),
    );
    if (picked.length === 0)
      return { run: "stop", message: "no typecheck target changed" };
    return {
      run: "typecheck",
      targets: picked,
      label: `${selection.all ? "a root config changed, " : ""}${picked.length} typecheck targets`,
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

async function main(mode: string | undefined) {
  if (mode !== "typecheck" && mode !== "test") {
    console.error("usage: bun scripts/changed.ts typecheck|test");
    return 2;
  }
  let files: string[];
  try {
    files = changedFiles(git);
  } catch (error) {
    console.error(
      `cannot compare with origin/main (run \`git fetch origin main\`): ${error}`,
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
    return runAll(picked.targets, LOCAL_JOBS);
  }
  const { argv, env } = testRun(picked.filters, process.env);
  const child = Bun.spawn(argv, {
    cwd: root,
    env,
    stdio: ["inherit", "inherit", "inherit"],
  });
  return child.exited;
}

if (import.meta.main) process.exit(await main(process.argv[2]));
