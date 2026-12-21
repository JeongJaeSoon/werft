// `bun scripts/pre-pr.ts`: the checks to run before you open a pull request.
// It stops at the first one that fails, says which, and exits with 1.
//
//   1. tests of the changed packages (scripts/changed.ts)
//   2. lint
//   3. baseline ratchet, against the merge base with origin/main. It cannot see
//      the pull request's labels, which only CI has.
//   4. merge with origin/main, which fails on a conflict
//
// The full typecheck and the full test suite are left to CI. Commit your work
// and run `git fetch origin main` first.
import { join } from "node:path";

export type Run = (
  argv: string[],
  options?: { capture?: boolean; env?: Record<string, string> },
) => { exitCode: number; stdout: string };

export function checkBeforePullRequest(
  run: Run,
  log: (line: string) => void = console.log,
): number {
  let step = "";
  const start = (name: string) => {
    step = name;
    log(`\n== ${name}`);
  };
  const exec: (...args: Parameters<Run>) => string = (argv, options) => {
    const { exitCode, stdout } = run(argv, options);
    if (exitCode !== 0) throw new Error(`${argv.join(" ")}: exit ${exitCode}`);
    return stdout.trim();
  };

  try {
    start("changed tests");
    exec(["bun", "scripts/changed.ts", "test"]);

    start("lint");
    exec(["bun", "run", "lint"]);

    start("baseline ratchet");
    const base = exec(["git", "merge-base", "HEAD", "origin/main"], {
      capture: true,
    });
    exec(["bun", ".github/scripts/baseline-ratchet.ts"], {
      env: { BASE_SHA: base },
    });

    start("merge with origin/main");
    exec(["git", "merge-tree", "--write-tree", "HEAD", "origin/main"]);
  } catch (error) {
    log(`\nfailed: ${step} (${(error as Error).message})`);
    return 1;
  }
  log("\nall checks passed");
  return 0;
}

const root = join(import.meta.dir, "..");

const spawn: Run = (argv, { capture, env } = {}) => {
  const result = Bun.spawnSync(argv, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout?.toString() ?? "",
  };
};

if (import.meta.main) process.exit(checkBeforePullRequest(spawn));
