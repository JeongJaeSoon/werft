import { readdirSync, rmSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { OutsideError } from "@werft-ai/runtime-core";
import { diskRoom } from "@werft-ai/system";

/** Written between two looks at the disk, which others write to as well. */
const ROOM_ASKED_BYTES = 16 * 1024 * 1024;

/**
 * Whether a failure, or what caused it, is this server's own disk without
 * room: a write of ours, or one of the git it runs. Another service's full
 * disk, such as the database's, is not.
 */
export function localDiskFull(error: unknown): boolean {
  for (let at = error; at instanceof Error; at = at.cause) {
    if ((at as NodeJS.ErrnoException).code === "ENOSPC") return true;
    if (at instanceof OutsideError && at.source === "git") {
      if (/no space left on device/i.test(at.message)) return true;
    }
  }
  return false;
}

/**
 * Directories for one body each, gone once its work has ended. A server that
 * died under one left it behind, which the next one of the same process id (a
 * container's restarts) removes as it starts.
 */
export function createSpoolDirectories(root: string, name: string) {
  const prefix = `${name}-${process.pid}-`;
  for (const name of readdirSync(root)) {
    if (name.startsWith(prefix)) {
      rmSync(join(root, name), { force: true, recursive: true });
    }
  }
  return async function withDirectory<T>(
    work: (path: string) => Promise<T>,
  ): Promise<T> {
    const directory = await mkdtemp(join(root, prefix));
    try {
      return await work(directory);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  };
}

/**
 * Writes a body to `path` as it arrives; false when the disk has no room for
 * it. It is read to its end all the same: a client is told why only after it
 * has sent everything.
 */
export async function spoolBody(
  body: AsyncIterable<Uint8Array>,
  { directory, path }: { directory: string; path: string },
  roomOf: (directory: string) => Promise<number> = diskRoom,
): Promise<boolean> {
  const file = await open(path, "wx", 0o600);
  try {
    let room = 0;
    let fits = true;
    for await (const chunk of body) {
      if (!fits) continue;
      if (room < chunk.byteLength) {
        room = Math.min(
          await roomOf(directory),
          Math.max(ROOM_ASKED_BYTES, chunk.byteLength),
        );
      }
      fits = room >= chunk.byteLength && (await written(file, chunk));
      room -= chunk.byteLength;
      if (!fits) await file.truncate(0);
    }
    return fits;
  } finally {
    await file.close();
  }
}

/** False when another writer took the last of the disk first. */
async function written(
  file: Awaited<ReturnType<typeof open>>,
  chunk: Uint8Array,
): Promise<boolean> {
  try {
    await file.appendFile(chunk);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") return false;
    throw error;
  }
}

/** Reads what is left of a body, so that its sender goes on to the answer. */
export async function readToEnd(body: AsyncIterable<Uint8Array>) {
  for await (const _ of body);
}
