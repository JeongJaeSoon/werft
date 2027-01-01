import { expect, test } from "bun:test";
import { join } from "node:path";

const SCENE = "tests/support/memory-grows.scene.ts";

test.each(["in a test", "while loading", "behind a full pipe"])(
  "a run that takes memory without end %s, never yielding, is ended and names its file",
  async (grow) => {
    // The shell's pipe, whose reader starts late: a stream of this process
    // would be read right away, and the pipe never full.
    const run = Bun.spawn(
      [
        "sh",
        "-c",
        `{ "$1" test "./$2" 2>&1 >/dev/null; echo "exit=$?" >&3; } 3>&2 | { sleep "$3"; cat; }`,
        "sh",
        process.execPath,
        SCENE,
        grow === "behind a full pipe" ? "3" : "0",
      ],
      {
        cwd: join(import.meta.dir, ".."),
        env: { ...process.env, TEST_MEMORY_LIMIT_MB: "600", GROW: grow },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [output, ended] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(
      output
        .split("\n")
        .filter((line) => /stopped, the test|still running/.test(line)),
    ).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${SCENE}: stopped, the test process held \\d+ MB of memory, more than the 600 MB limit`,
        ),
      ),
    ]);
    expect(ended).toContain("exit=137");
  },
  30_000,
);
