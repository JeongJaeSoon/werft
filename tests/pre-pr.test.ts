import { describe, expect, test } from "bun:test";
import { checkBeforePullRequest, type Run } from "../scripts/pre-pr.ts";

const BASE = "base-commit";

// Stands in for git and bun. `replies` answers the commands it names; every
// other command succeeds and prints nothing.
function check(
  replies: Record<string, { exitCode?: number; stdout?: string }>,
) {
  const commands: string[] = [];
  const envs: Record<string, Record<string, string> | undefined> = {};
  const lines: string[] = [];
  const run: Run = (argv, options) => {
    const command = argv.join(" ");
    commands.push(command);
    envs[command] = options?.env;
    return { exitCode: 0, stdout: "", ...replies[command] };
  };
  const code = checkBeforePullRequest(run, (line) => lines.push(line));
  return { code, commands, envs, output: lines.join("\n") };
}

const MERGE_BASE = "git merge-base HEAD origin/main";
const MERGE_TREE = "git merge-tree --write-tree HEAD origin/main";

describe("scripts/pre-pr.ts", () => {
  test("runs the checks in order", () => {
    const { code, commands, envs } = check({
      [MERGE_BASE]: { stdout: `${BASE}\n` },
    });

    expect(code).toBe(0);
    expect(commands).toEqual([
      "bun scripts/changed.ts test",
      "bun run lint",
      MERGE_BASE,
      "bun .github/scripts/baseline-ratchet.ts",
      MERGE_TREE,
    ]);
    expect(envs["bun .github/scripts/baseline-ratchet.ts"]).toEqual({
      BASE_SHA: BASE,
    });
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
