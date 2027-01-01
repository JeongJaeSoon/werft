import { chmod, lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

const SLASH = Buffer.of(0x2f);

/** `name`, as the bytes a listing gave, under `directory`. */
export function childOf(directory: string | Buffer, name: Buffer): Buffer {
  const base = Buffer.isBuffer(directory) ? directory : Buffer.from(directory);
  return Buffer.concat([base, SLASH, name]);
}

/**
 * The entries of `directory` with their paths as bytes: a name that is not
 * UTF-8 does not survive a string, and the file under it could then be neither
 * moved nor removed. `name` is for comparing with names the worker knows.
 */
export async function entriesIn(
  directory: string | Buffer,
): Promise<{ name: string; raw: Buffer; path: Buffer }[]> {
  return (await readdir(directory, { encoding: "buffer" })).map((raw) => ({
    name: raw.toString(),
    raw,
    path: childOf(directory, raw),
  }));
}

export async function bytesUnder(path: string): Promise<number> {
  let total = 0;
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) total += await bytesUnder(child);
    else if (entry.isFile()) {
      total += (await lstat(child).catch(() => null))?.size ?? 0;
    }
  }
  return total;
}

/** Removes `path` and everything under it, whatever modes were left on it. */
export async function removeTree(path: string | Buffer): Promise<void> {
  const options = { force: true, recursive: true };
  // An engine may leave a directory nothing can be unlinked from; what the
  // failure is called differs by runtime, so any one gets a second try.
  await rm(path, options).catch(async () => {
    await openDirectories(path);
    await rm(path, options);
  });
}

/** Gives the owner back every directory under `path`; a link is not entered. */
export async function openDirectories(path: string | Buffer): Promise<void> {
  const found = await lstat(path);
  if (!found.isDirectory()) return;
  if ((found.mode & 0o700) !== 0o700) await chmod(path, found.mode | 0o700);
  // With the types, so that a module cache's files are not each looked at. Bun
  // has no types with byte names, which only a name that is not UTF-8 needs.
  const typed = await readdir(path, { withFileTypes: true });
  const directories = typed.some(({ name }) => name.includes("\uFFFD"))
    ? (await entriesIn(path)).map((entry) => entry.path)
    : typed
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => childOf(path, Buffer.from(name)));
  for (const directory of directories) await openDirectories(directory);
}

export function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

/** Whether `error` is the volume running out, from Node or from git's own words. */
export function isDiskFull(error: unknown): boolean {
  return /ENOSPC|EDQUOT|No space left on device|Disk quota exceeded/i.test(
    String(error),
  );
}
