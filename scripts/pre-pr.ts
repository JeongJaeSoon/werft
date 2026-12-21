// `bun scripts/pre-pr.ts`: the checks to run before you open a pull request.
// It stops at the first one that fails, says which, and exits with 1.
//
//   1. tests of the changed packages (scripts/changed.ts)
//   2. lint
//   3. baseline ratchet, against the merge base with origin/main. It cannot see
//      the pull request's labels, which only CI has.
//   4. the integration job of each changed test file, from the `files` command
//      of .github/scripts/integration-jobs.ts
//   5. merge with origin/main, which fails on a conflict
//   6. only when the branch changes a database migration: the read-only check of
//      `db:restack --check`. It also requires a branch that already contains
//      origin/main.
//
// The full typecheck and the full test suite are left to CI. Before you run it,
// commit your work and run `git fetch origin main`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type IntegrationJob,
  readJobs,
} from "../.github/scripts/integration-jobs.ts";

export type Run = (
  argv: string[],
  options?: { capture?: boolean; env?: Record<string, string> },
) => { exitCode: number; stdout: string };

/**
 * Runs the checks in order and returns the exit code for the process.
 *
 * @param run runs one command from the repository root
 * @param jobs the integration jobs CI declares
 */
export function checkBeforePullRequest(
  run: Run,
  jobs: IntegrationJob[],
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

  // One line for each changed file that an integration job runs, shard by shard.
  const listIntegrationJobs = (changed: Set<string>) => {
    let found = false;
    for (const { domain, shards } of jobs) {
      for (let shard = 1; shard <= shards; shard++) {
        const files = exec(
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

    start("integration jobs");
    const changed = new Set(
      exec(["git", "diff", "--name-only", "origin/main...HEAD"], {
        capture: true,
      }).split("\n"),
    );
    listIntegrationJobs(changed);

    start("merge with origin/main");
    exec(["git", "merge-tree", "--write-tree", "HEAD", "origin/main"]);

    start("migration");
    if (
      [...changed].some((file) => file.startsWith("packages/db/migrations/"))
    ) {
      exec(["bun", "run", "--cwd", "packages/db", "db:restack", "--check"]);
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

if (import.meta.main) {
  const declaration = join(root, ".github/integration-domains.yml");
  const jobs = readJobs(readFileSync(declaration, "utf8"));
  process.exit(checkBeforePullRequest(spawn, jobs));
}
