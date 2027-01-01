// `bun scripts/changed.ts typecheck|test`: checks only what differs from the
// merge base with origin/main (commits, staged, unstaged and untracked files).
// Locally it is the shortcut for the whole run; a pull request's
// `typecheck (shard n/of)` jobs run `typecheck --base HEAD^1` (the merge's
// first parent), each with its `--shard` of the targets, and a main push still
// typechecks everything.
//
// typecheck takes the changed packages and those that depend on them, because a
// broken type surfaces where it is used. test takes the changed test files and
// those that import a changed file themselves; the rest is CI's.
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { discover } from "../.github/scripts/test-files.ts";
import { generateApi, generatedFrom } from "./generate-api.ts";
import {
  defaultJobs,
  runAll,
  shardOf,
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
// Each file gets a process of its own: one process over several packages ran the
// machine out of memory. Past this many files the run is left to CI.
export const MAX_TEST_FILES = 40;
// The exit code for tests that were not run. It is no pass.
export const DEFERRED = 3;

// What a test could run: everything else is prose, data or configuration.
const SOURCE = /\.(m?[jt]sx?|sh|sql|css)$/;

// Integration files are CI's: their domains need a real database.
const IGNORE_INTEGRATION = "--path-ignore-patterns=**/*.integration.test.ts";

const root = join(import.meta.dir, "..");

export function git(...args: string[]) {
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

// What the pre-push hook typechecks: the packages with a changed TypeScript
// file, and root or tests for a file of its own. The packages that depend on
// those, and what a root config changes, are left to CI: they take minutes.
export function pushTargets(
  files: string[],
  packages: Workspace[],
  targets: Target[],
): Target[] {
  const names = new Set(
    files
      .filter((file) => /\.tsx?$/.test(file))
      .map(
        (file) =>
          packages.find(({ dir }) => file.startsWith(`${dir}/`))?.dir ??
          (file.startsWith("tests/") ? "tests" : "root"),
      ),
  );
  return targets.filter(({ name }) => names.has(name));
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

// The files a module imports itself, type-only imports aside, as paths from
// `base` (a real path). A barrel is one file: what it re-exports is not here.
export function directImports(base: string, file: string): string[] {
  const path = join(base, file);
  const transpiler = new Bun.Transpiler({
    loader: file.endsWith("x") ? "tsx" : "ts",
  });
  return transpiler
    .scanImports(readFileSync(path, "utf8"))
    .flatMap(({ path: spec }) => {
      try {
        return [relative(base, Bun.resolveSync(spec, dirname(path)))];
      } catch {
        return [];
      }
    });
}

export type Plan =
  | { run: "stop"; message: string }
  | { run: "defer"; message: string }
  | { run: "typecheck"; targets: Target[]; label: string }
  | { run: "test"; files: string[] };

// What to run for the changed files; `suite` lists every test file in the repo
// and, like `imports`, is only called when tests are picked. The conditions are
// tested without git or bun.
export function plan(
  mode: "typecheck" | "test",
  files: string[],
  packages: Workspace[],
  targets: Target[],
  suite: () => string[],
  imports: (file: string) => string[] = () => [],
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

  if (selection.all)
    return {
      run: "defer",
      message: "not run, check in CI: a root config changed",
    };
  const changed = new Set(files);
  const picked = suite().filter(
    (file) =>
      !file.endsWith(".integration.test.ts") &&
      (changed.has(file) || imports(file).some((dep) => changed.has(dep))),
  );
  if (picked.length === 0) {
    // A source that only a barrel's users reach picks nothing, which is no pass.
    if (files.some((file) => SOURCE.test(file)))
      return {
        run: "defer",
        message:
          "not run, check in CI: no test file imports the changed source itself",
      };
    return { run: "stop", message: "no source or test file changed" };
  }
  if (picked.length > MAX_TEST_FILES)
    return {
      run: "defer",
      message: `not run, check in CI: ${picked.length} test files, more than the ${MAX_TEST_FILES} run here`,
    };
  return { run: "test", files: picked };
}

// Runs one file after another, each under its own name, so that a hang shows
// which file it is in. A failure does not stop the rest.
export async function runEach(
  files: string[],
  exec: (file: string) => Promise<number>,
  log: (line: string) => void = console.log,
) {
  const failed: string[] = [];
  for (const [index, file] of files.entries()) {
    log(`\n[${index + 1}/${files.length}] ${file}`);
    if ((await exec(file)) !== 0) failed.push(file);
  }
  if (failed.length === 0) return 0;
  log(`\nfailed:\n${failed.join("\n")}`);
  return 1;
}

export function testRun(
  filters: string[],
  env: Record<string, string | undefined>,
) {
  return {
    // Neither an .env file nor the caller's environment gives the tests a real
    // database: the empty URL keeps them on PGlite.
    argv: ["bun", "--no-env-file", "test", ...filters, IGNORE_INTEGRATION],
    env: { ...env, QUEUE_DATABASE_URL: "" },
  };
}

// The plan for the changed files of this repository.
export function planFor(mode: "typecheck" | "test", files: string[]): Plan {
  return plan(
    mode,
    [...files, ...generatedFrom(files)],
    workspaces(root),
    typecheckTargets(root),
    () => discover(root, ["tests", "packages", "apps"]),
    (file) => directImports(root, file),
  );
}

async function main(args: string[]) {
  const usage =
    "usage: bun scripts/changed.ts typecheck|test [--base <commit>] [--shard <n>/<of> (typecheck)]";
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args,
      options: {
        base: { type: "string" },
        shard: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch {
    console.error(usage);
    return 2;
  }
  const [mode, ...extra] = parsed.positionals;
  const base = parsed.values.base;
  const shard = parsed.values.shard as string | undefined;
  if (
    (mode !== "typecheck" && mode !== "test") ||
    (shard !== undefined && (mode !== "typecheck" || !shardOf([], shard))) ||
    extra.length > 0
  ) {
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
  const picked = planFor(mode, files);
  if (picked.run === "stop") {
    console.log(picked.message);
    return 0;
  }
  generateApi();
  if (picked.run === "typecheck") {
    console.log(picked.label);
    const targets = shardOf(picked.targets, shard) ?? [];
    if (shard)
      console.log(
        `shard ${shard}: ${targets.map(({ name }) => name).join(" ")}`,
      );
    return runAll(targets, defaultJobs());
  }
  if (picked.run === "defer") {
    console.log(picked.message);
    return DEFERRED;
  }
  return runEach(picked.files, (file) => {
    // `./` makes bun take the path as that file, not as a substring filter.
    const { argv, env } = testRun([`./${file}`], process.env);
    return Bun.spawn(argv, {
      cwd: root,
      env,
      stdio: ["inherit", "inherit", "inherit"],
    }).exited;
  });
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
