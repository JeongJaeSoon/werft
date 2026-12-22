import { afterAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkBeforePullRequest, type RunCommand } from "../scripts/pre-pr.ts";

const BASE = "base-commit";

// Stands in for git and bun. `replies` answers the commands it names; every
// other command succeeds and prints nothing. As with a real command, `stdout`
// reaches the caller only when it asks to capture it.
function check(
  replies: Record<string, { exitCode?: number; stdout?: string }>,
) {
  const commands: string[] = [];
  const envs: Record<string, Record<string, string> | undefined> = {};
  const lines: string[] = [];
  const run: RunCommand = (argv, options) => {
    const command = argv.join(" ");
    commands.push(command);
    envs[command] = options?.env;
    const { exitCode = 0, stdout = "" } = replies[command] ?? {};
    return { exitCode, stdout: options?.capture ? stdout : "" };
  };
  const jobs = [{ domain: "db", shards: 2, paths: [], skips: [], weights: {} }];
  const code = checkBeforePullRequest(run, jobs, (line) => lines.push(line));
  return { code, commands, envs, output: lines.join("\n") };
}

const MERGE_BASE = "git merge-base HEAD origin/main";
const MERGE_TREE = "git merge-tree --write-tree HEAD origin/main";
const DIFF = "git diff --name-only origin/main...HEAD";
const FILES = "bun .github/scripts/integration-jobs.ts files db";
const RESTACK = "bun run --cwd packages/db db:restack --check";

describe("scripts/pre-pr.ts", () => {
  test("runs the checks in order and skips the migration check", () => {
    const { code, commands, envs, output } = check({
      [MERGE_BASE]: { stdout: `${BASE}\n` },
      // A database change that is not a migration.
      [DIFF]: { stdout: "packages/db/src/schema.ts\n" },
    });

    expect(code).toBe(0);
    expect(commands).toEqual([
      "git fetch --quiet origin main",
      "bun scripts/changed.ts test",
      "bun run lint",
      MERGE_BASE,
      "bun .github/scripts/baseline-ratchet.ts",
      DIFF,
      `${FILES} 1`,
      `${FILES} 2`,
      MERGE_TREE,
    ]);
    expect(envs["bun .github/scripts/baseline-ratchet.ts"]).toEqual({
      BASE_SHA: BASE,
    });
    expect(output).toContain("skipped: the branch changes no migration");
    expect(output).toContain("no changed test file runs in an integration job");
  });

  test("checks the migration when the branch changes one", () => {
    const { commands } = check({
      // A migration comes with other files, such as the schema it was made from.
      [DIFF]: {
        stdout:
          "packages/db/migrations/0700_new.sql\npackages/db/src/schema.ts\n",
      },
    });

    expect(commands.at(-1)).toBe(RESTACK);
  });

  test("names the job of each changed test file", () => {
    const { output } = check({
      [DIFF]: { stdout: "packages/db/src/new.integration.test.ts\n" },
      [`${FILES} 1`]: { stdout: "./packages/db/src/old.test.ts\n" },
      [`${FILES} 2`]: {
        stdout: "./packages/db/src/new.integration.test.ts\n",
      },
    });

    expect(output).toContain("db 2/2: packages/db/src/new.integration.test.ts");
    expect(output).not.toContain("old.test.ts");
    expect(output).not.toContain("no changed test file");
  });

  test("tests left to CI let the other checks run and are no pass", () => {
    const { code, commands, output } = check({
      "bun scripts/changed.ts test": { exitCode: 3 },
    });

    expect(code).toBe(3);
    expect(commands).toContain(MERGE_TREE);
    expect(output).toContain("the tests were not run");
    expect(output).not.toContain("all checks passed");
  });

  // Every command of a branch that changes a migration, with its step's name.
  test.each([
    ["git fetch --quiet origin main", "fetch origin/main"],
    ["bun scripts/changed.ts test", "changed tests"],
    ["bun run lint", "lint"],
    [MERGE_BASE, "baseline ratchet"],
    ["bun .github/scripts/baseline-ratchet.ts", "baseline ratchet"],
    [DIFF, "integration jobs"],
    [`${FILES} 1`, "integration jobs"],
    [`${FILES} 2`, "integration jobs"],
    [MERGE_TREE, "merge with origin/main"],
    [RESTACK, "migration"],
  ])("stops when `%s` fails and names the step", (failing, step) => {
    const replies = {
      [DIFF]: { stdout: "packages/db/migrations/0700_new.sql\n" },
    };

    const { code, commands, output } = check({
      ...replies,
      [failing]: { ...replies[failing], exitCode: 1 },
    });

    expect(code).toBe(1);
    expect(output).toContain(`failed: ${step}`);
    expect(commands.at(-1)).toBe(failing);
  });
});

// Runs the script itself, in a throwaway repository where small stand-ins take
// the place of the scripts it calls.
describe("scripts/pre-pr.ts as a command", () => {
  const repo = mkdtempSync(join(tmpdir(), "pre-pr-"));
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  // No GIT_DIR and the like from the caller, and no settings of the machine.
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: repo, env });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  };

  write("package.json", '{ "scripts": { "lint": "echo lint ran" } }');
  write(".github/integration-domains.yml", "");
  write(
    ".github/scripts/integration-jobs.ts",
    `export const readJobs = () => [{ domain: "db", shards: 1 }];
if (import.meta.main) console.log("./new.test.ts");`,
  );
  // Fails unless it gets BASE_SHA on top of the variables it already had.
  write(
    ".github/scripts/baseline-ratchet.ts",
    "process.exit(process.env.BASE_SHA && process.env.PATH ? 0 : 1);",
  );
  write(
    "scripts/changed.ts",
    'export const DEFERRED = 3;\nif (import.meta.main) console.log("changed tests ran");',
  );
  copyFileSync(
    join(import.meta.dir, "../scripts/pre-pr.ts"),
    join(repo, "scripts/pre-pr.ts"),
  );

  git("init", "--quiet", "--initial-branch=main");
  git("add", ".");
  git("commit", "--quiet", "-m", "base");
  // The repository is its own origin, so the fetch needs no second one.
  git("remote", "add", "origin", repo);
  git("switch", "--quiet", "-c", "work");
  write("new.test.ts", "");
  git("add", ".");
  git("commit", "--quiet", "-m", "work");

  // Started outside the root, which the script has to find by itself.
  const runScript = () => {
    const result = Bun.spawnSync(
      [process.execPath, join(repo, "scripts/pre-pr.ts")],
      { cwd: join(repo, "scripts"), env },
    );
    return { code: result.exitCode, output: result.stdout.toString() };
  };

  test("runs real commands and exits with 0", () => {
    const { code, output } = runScript();

    expect(output).toContain("changed tests ran");
    expect(output).toContain("db: new.test.ts");
    expect(output).toContain("all checks passed");
    expect(code).toBe(0);
  });

  test("exits with 1 when a command fails", () => {
    write(
      "scripts/changed.ts",
      "export const DEFERRED = 3;\nif (import.meta.main) process.exit(2);",
    );

    const { code, output } = runScript();

    expect(output).toContain("failed: changed tests");
    expect(output).toContain("exit 2");
    expect(code).toBe(1);
  });
});
