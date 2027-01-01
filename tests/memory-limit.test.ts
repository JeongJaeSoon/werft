import { expect, test } from "bun:test";
import { join } from "node:path";

const SCENE = "tests/support/memory-grows.scene.ts";

test.each([
  ["in a test", ""],
  ["while the file loads", "1"],
])(
  "a run that takes memory without end %s, never yielding, fails and names its file",
  async (_, loading) => {
    const run = Bun.spawn([process.execPath, "test", `./${SCENE}`], {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...process.env,
        TEST_MEMORY_LIMIT_MB: "1024",
        GROW_WHILE_LOADING: loading,
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    const [code, output] = await Promise.all([
      run.exited,
      new Response(run.stderr).text(),
    ]);
    expect(output).toMatch(
      new RegExp(
        `^${SCENE}: stopped, the test process held \\d+ MB of memory, more than the 1024 MB limit`,
        "m",
      ),
    );
    expect(code).not.toBe(0);
  },
  30_000,
);
