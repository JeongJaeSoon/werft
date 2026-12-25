import { statfs } from "node:fs/promises";

/** Left on a disk for everything else that writes to it. */
const KEPT_BYTES = 512 * 1024 * 1024;

/** The bytes still free where `directory` is. */
export async function diskFree(directory: string): Promise<number> {
  const { bavail, bsize } = await statfs(directory);
  return bavail * bsize;
}

/** How much more may be written under `directory`; 0 or less is no more. */
export async function diskRoom(directory: string): Promise<number> {
  return (await diskFree(directory)) - KEPT_BYTES;
}
