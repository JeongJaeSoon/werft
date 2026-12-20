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

async function main(mode: string | undefined) {
  if (mode !== "typecheck" && mode !== "test") {
    console.error("usage: bun scripts/changed.ts typecheck|test");
    return 2;
  }
  const base = git("merge-base", "origin/main", "HEAD")[0];
  const files = [
    ...git("diff", "--name-only", base ?? "origin/main"),
    ...git("ls-files", "--others", "--exclude-standard"),
  ];
  const selection = select(files, workspaces(root));

  if (mode === "typecheck") {
    // root and tests import the packages, so any change reaches them.
    const rest = selection.changed.size > 0 || selection.loose;
    const targets = typecheckTargets(root).filter(
      ({ name }) =>
        selection.all ||
        selection.affected.has(name) ||
        ((name === "root" || name === "tests") && rest),
    );
    if (targets.length === 0) {
      console.log("no typecheck target changed");
      return 0;
    }
    console.log(
      `${selection.all ? "a root config changed, " : ""}${targets.length} typecheck targets`,
    );
    return runAll(targets, LOCAL_JOBS);
  }

  const filters = selection.all
    ? ["tests", "packages", "apps", "examples"]
    : [
        ...[...selection.changed].map((dir) => `${dir}/`),
        ...TEST_ROOTS.filter((dir) =>
          files.some((file) => file.startsWith(`${dir}/`)),
        ).map((dir) => `${dir}/`),
      ];
  if (discover(root, filters).length === 0) {
    console.log("no test file in the changed packages");
    return 0;
  }
  // The empty URL keeps the tests on PGlite instead of a real database.
  const child = Bun.spawn(["bun", "test", ...filters, IGNORE_INTEGRATION], {
    cwd: root,
    env: { ...process.env, QUEUE_DATABASE_URL: "" },
    stdio: ["inherit", "inherit", "inherit"],
  });
  return child.exited;
}

if (import.meta.main) process.exit(await main(process.argv[2]));
