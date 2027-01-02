import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OutsideError } from "@werft-ai/runtime-core";
import {
  createSpoolDirectories,
  localDiskFull,
  spoolBody,
} from "./disk-spool.ts";

const MIB = 1024 * 1024;
let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pushed-pack-"));
});
afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

/** `count` chunks of one MiB; `read` counts those asked for. */
function body(count: number) {
  const state = { read: 0 };
  async function* chunks() {
    for (let at = 0; at < count; at += 1) {
      state.read += 1;
      yield new Uint8Array(MIB).fill(at);
    }
  }
  return { state, chunks: chunks() };
}

describe("a pack is held on the disk", () => {
  test("as it came, and only as far as the disk has room for it", async () => {
    const path = join(root, "pack");
    const asked: string[] = [];
    const roomOf = async (directory: string) => {
      asked.push(directory);
      return 100 * MIB;
    };
    const { chunks } = body(20);
    expect(await spoolBody(chunks, { directory: root, path }, roomOf)).toBe(
      true,
    );
    const held = await readFile(path);
    expect(held.byteLength).toBe(20 * MIB);
    expect(held[19 * MIB]).toBe(19);
    // Asked again on the way: others write to the disk too.
    expect(asked).toEqual([root, root]);
  });

  test("and one the disk has no room for leaves nothing there, though it is read to its end", async () => {
    const path = join(root, "pack");
    let left = 3 * MIB;
    const roomOf = async () => {
      const now = left;
      left = 0;
      return now;
    };
    const { state, chunks } = body(20);
    expect(await spoolBody(chunks, { directory: root, path }, roomOf)).toBe(
      false,
    );
    expect((await stat(path)).size).toBe(0);
    expect(state.read).toBe(20);
  });
});

describe("a failure is this server's own full disk", () => {
  const full = (message: string) =>
    Object.assign(new Error(message), { code: "ENOSPC" });

  test.each([
    ["a write of ours", full("ENOSPC: no space left on device, write"), true],
    [
      "one that caused another",
      new Error("not verified", { cause: full("ENOSPC") }),
      true,
    ],
    [
      "git's",
      new OutsideError(
        "git",
        "git index-pack failed: fatal: write error: No space left on device",
      ),
      true,
    ],
    [
      "the database's",
      Object.assign(
        new Error("could not extend file: No space left on device"),
        { code: "53100" },
      ),
      false,
    ],
    ["another failure of git", new OutsideError("git", "timed out"), false],
    ["nothing thrown", undefined, false],
  ])("%s", (_, error, expected) => {
    expect(localDiskFull(error)).toBe(expected);
  });
});

describe("a push's directory", () => {
  const entries = () => readdir(root);

  test("is gone once the push has ended, however it ended", async () => {
    const withDirectory = createSpoolDirectories(root, "session-push");
    const held = withDirectory(async (path) => {
      await Bun.write(join(path, "pack"), "x");
      expect(await entries()).toHaveLength(1);
      throw new Error("cut off");
    });
    await expect(held).rejects.toThrow("cut off");
    expect(await entries()).toEqual([]);
  });

  test("one a dead server left behind is removed by the next, and no other server's is", async () => {
    await mkdir(join(root, `session-push-${process.pid}-left`));
    await mkdir(join(root, `session-push-${process.pid}1-running`));
    createSpoolDirectories(root, "session-push");
    expect(await entries()).toEqual([`session-push-${process.pid}1-running`]);
  });
});
