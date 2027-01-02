import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fragmentProblems, isFragmentFile } from "./a2-fragments.ts";

const root = join(import.meta.dir, "..");

describe("A2 fragments", () => {
  test("SQL read through too many branches stops at a limit and says so", () => {
    const levels = Array.from(
      { length: 20 },
      (_, level) => `const a${level + 1} = flag ? a${level} : a${level};`,
    );
    const problems = fragmentProblems({
      "packages/db/src/surface/wide.ts": [
        'import { sql } from "drizzle-orm";',
        'import { condition } from "../sessions/index.ts";',
        "declare const flag: boolean;",
        "const a0 = sql`x`;",
        ...levels,
        "export const wide = condition(sql`${a20}`);",
      ].join("\n"),
    });
    expect(
      problems.some((problem) => problem.includes("more than 20000 steps")),
    ).toBe(true);
  });

  test("the fragment domains' files build every fragment of SQL written there, and none locks or writes", () => {
    const files: Record<string, string> = {};
    // Every file, so a fragment file's imported types are read too.
    // New files not yet added too, as M5 lists them.
    const git = Bun.spawnSync(
      [
        "git",
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "packages/db/src",
      ],
      { cwd: root },
    );
    if (git.exitCode !== 0) throw new Error(git.stderr.toString());
    const listed = git.stdout
      .toString()
      .split("\0")
      .filter((file) => file.endsWith(".ts") && existsSync(join(root, file)));
    for (const file of listed)
      files[file] = readFileSync(join(root, file), "utf8");
    expect(listed.filter(isFragmentFile).length).toBeGreaterThan(50);
    expect(fragmentProblems(files)).toEqual([]);
  }, 60_000);
});
