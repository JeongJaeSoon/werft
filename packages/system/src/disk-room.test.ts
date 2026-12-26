import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diskRoom } from "./disk-room.ts";

test("the room under a directory is what its files leave of the most it may hold", async () => {
  const directory = await mkdtemp(join(tmpdir(), "disk-room-"));
  try {
    expect(await diskRoom(directory, 1_000)).toBe(1_000);
    await mkdir(join(directory, "a", "b"), { recursive: true });
    await writeFile(join(directory, "one"), Buffer.alloc(300));
    await writeFile(join(directory, "a", "b", "two"), Buffer.alloc(500));
    expect(await diskRoom(directory, 1_000)).toBe(200);
    expect(await diskRoom(directory, 700)).toBe(-100);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
