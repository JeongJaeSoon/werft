import { describe, expect, test } from "bun:test";
import { checkBeforePullRequest, type RunCommand } from "../scripts/pre-pr.ts";

const BASE = "base-commit";

// Stands in for git and bun. `replies` answers the commands it names; every
// other command succeeds and prints nothing.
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
    return { exitCode: 0, stdout: "", ...replies[command] };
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
  });

  test("checks the migration when the branch changes one", () => {
    const { commands } = check({
      [DIFF]: { stdout: "packages/db/migrations/0700_new.sql\n" },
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
  });

  test("stops at the first failing check and names it", () => {
    const { code, commands, output } = check({
      "bun run lint": { exitCode: 1 },
    });

    expect(code).toBe(1);
    expect(output).toContain("failed: lint");
    expect(commands.at(-1)).toBe("bun run lint");
  });
});
