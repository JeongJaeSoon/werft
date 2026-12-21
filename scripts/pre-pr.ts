// `bun scripts/pre-pr.ts` runs the checks to make before you open a pull
// request. It first fetches origin/main, so that every check compares with the
// same, current main. It stops at the first check that fails, names it and exits
// with 1.
//
//   1. Tests of the changed packages (scripts/changed.ts).
//   2. Lint.
//   3. The baseline ratchet, against the merge base with origin/main. CI can
//      also see the pull request's labels, so its verdict may differ.
//   4. The CI integration job that runs each changed test file.
//   5. A trial merge with origin/main, which fails on a conflict.
//   6. If the branch changes a database migration, `db:restack --check`. It
//      fails unless the branch already contains origin/main.
//
// Commit your work first. The full typecheck and the full test suite are left to
// CI.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type IntegrationJob,
  readJobs,
} from "../.github/scripts/integration-jobs.ts";

/**
 * Runs one command from the repository root and waits for it to exit.
 *
 * `capture` returns the command's standard output instead of printing it, so
 * `stdout` is empty without it. `env` adds variables to the current ones.
 */
export type RunCommand = (
  argv: string[],
  options?: { capture?: boolean; env?: Record<string, string> },
) => { exitCode: number; stdout: string };

/**
 * Runs the checks in order and returns the exit code for the process: 0 when
 * all of them pass, 1 at the first one that fails.
 *
 * @param run how to run each command
 * @param jobs the integration jobs that CI declares
 * @param log where to print the progress lines
 */
export function checkBeforePullRequest(
  run: RunCommand,
  jobs: IntegrationJob[],
  log: (line: string) => void = console.log,
): number {
  let step = "";
  const start = (name: string) => {
    step = name;
    log(`\n== ${name}`);
  };
  // Throws when the command fails, which ends the run.
  const output = (...[argv, options]: Parameters<RunCommand>) => {
    const { exitCode, stdout } = run(argv, options);
    if (exitCode !== 0) throw new Error(`${argv.join(" ")}: exit ${exitCode}`);
    return stdout.trim();
  };

  // One line for each changed file that an integration job runs, shard by shard.
  const listIntegrationJobs = (changed: Set<string>) => {
    let found = false;
    for (const { domain, shards } of jobs) {
      for (let shard = 1; shard <= shards; shard++) {
        const files = output(
          [
            "bun",
            ".github/scripts/integration-jobs.ts",
            "files",
            domain,
            String(shard),
          ],
          { capture: true },
        );
        const name = shards === 1 ? domain : `${domain} ${shard}/${shards}`;
        for (const line of files.split("\n")) {
          const file = line.replace(/^\.\//, "");
          if (!changed.has(file)) continue;
          log(`${name}: ${file}`);
          found = true;
        }
      }
    }
    if (!found) log("no changed test file runs in an integration job");
  };

  try {
    start("fetch origin/main");
    output(["git", "fetch", "--quiet", "origin", "main"]);

    start("changed tests");
    output(["bun", "scripts/changed.ts", "test"]);

    start("lint");
    output(["bun", "run", "lint"]);

    start("baseline ratchet");
    const base = output(["git", "merge-base", "HEAD", "origin/main"], {
      capture: true,
    });
    output(["bun", ".github/scripts/baseline-ratchet.ts"], {
      env: { BASE_SHA: base },
    });

    start("integration jobs");
    const changed = new Set(
      output(["git", "diff", "--name-only", "origin/main...HEAD"], {
        capture: true,
      }).split("\n"),
    );
    listIntegrationJobs(changed);

    start("merge with origin/main");
    output(["git", "merge-tree", "--write-tree", "HEAD", "origin/main"]);

    start("migration");
    if (
      [...changed].some((file) => file.startsWith("packages/db/migrations/"))
    ) {
      output(["bun", "run", "--cwd", "packages/db", "db:restack", "--check"]);
    } else {
      log("skipped: the branch changes no migration");
    }
  } catch (error) {
    log(`\nfailed: ${step} (${(error as Error).message})`);
    return 1;
  }
  log("\nall checks passed");
  return 0;
}

const root = join(import.meta.dir, "..");

const runCommand: RunCommand = (argv, { capture, env } = {}) => {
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

if (import.meta.main) {
  const declaration = join(root, ".github/integration-domains.yml");
  const jobs = readJobs(readFileSync(declaration, "utf8"));
  process.exit(checkBeforePullRequest(runCommand, jobs));
}
