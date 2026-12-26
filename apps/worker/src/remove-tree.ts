import { chmod, lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/** Removes what an engine or its tools left at `path`, if anything is there. */
export async function removeTree(path: string): Promise<void> {
  const options = { force: true, recursive: true };
  // They may leave a directory nothing can be unlinked from (Go's module
  // cache is made of them); what the failure is called differs by runtime, so
  // any one gets a second try.
  await rm(path, options).catch(async () => {
    await openDirectories(path);
    await rm(path, options);
  });
}

/** Gives the owner back every directory under `path`; a link is not entered. */
export async function openDirectories(path: string): Promise<void> {
  const found = await lstat(path);
  if (!found.isDirectory()) return;
  if ((found.mode & 0o700) !== 0o700) await chmod(path, found.mode | 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await openDirectories(join(path, entry.name));
  }
}
