import { expect, test } from "bun:test";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PUSH_SPACE_BYTES, pushSpaceFromEnv } from "./push-space.ts";

test("pushes are held under the directory named, and together take no more than their share", async () => {
  const disk = await mkdtemp(join(tmpdir(), "push-space-"));
  try {
    const { tempRoot, roomOf } = pushSpaceFromEnv({ PUSH_SCRATCH_DIR: disk });
    expect(tempRoot).toBe(join(disk, "werft-session-pushes"));
    // Sparse, so that a whole share fits any disk the test runs on.
    const held = join(tempRoot, "held.pack");
    await writeFile(held, "");
    await truncate(held, PUSH_SPACE_BYTES);
    expect(await roomOf()).toBeLessThanOrEqual(0);
  } finally {
    await rm(disk, { force: true, recursive: true });
  }
});

test("with no directory named they are held with the other temporary files", () => {
  for (const PUSH_SCRATCH_DIR of [undefined, " "]) {
    expect(pushSpaceFromEnv({ PUSH_SCRATCH_DIR }).tempRoot).toBe(
      join(tmpdir(), "werft-session-pushes"),
    );
  }
});
