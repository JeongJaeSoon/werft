import { lstat, readdir, statfs } from "node:fs/promises";
import { join } from "node:path";

/** Left on a disk for everything else that writes to it. */
const KEPT_BYTES = 512 * 1024 * 1024;

/** The bytes still free where `directory` is. */
export async function diskFree(directory: string): Promise<number> {
  const { bavail, bsize } = await statfs(directory);
  return bavail * bsize;
}

/**
 * How much more may be written under `directory`, and never past `most` bytes
 * there; 0 or less is no more.
 */
export async function diskRoom(
  directory: string,
  most = Number.POSITIVE_INFINITY,
): Promise<number> {
  const room = (await diskFree(directory)) - KEPT_BYTES;
  return most === Number.POSITIVE_INFINITY
    ? room
    : Math.min(room, most - (await bytesUnder(directory)));
}

/** What the files under `directory` take. Some may go while they are added up. */
async function bytesUnder(directory: string): Promise<number> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    ifThere([]),
  );
  const sizes = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory()
        ? bytesUnder(path)
        : lstat(path).then(({ size }) => size, ifThere(0));
    }),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

const ifThere =
  <T>(none: T) =>
  (error: NodeJS.ErrnoException): T => {
    if (error.code === "ENOENT") return none;
    throw error;
  };
