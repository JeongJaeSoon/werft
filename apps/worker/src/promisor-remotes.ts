import { readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Whether the repository may lack contents its history names. Git marks each
 * pack it cloned or fetched under a filter, whatever became since of the
 * remote it came from.
 */
export async function mayLackContents(gitDirectory: string): Promise<boolean> {
  const packs = await readdir(join(gitDirectory, "objects", "pack")).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  return packs.some((name) => name.endsWith(".promisor"));
}

/**
 * The config of one fetch from `url` that leaves out the contents of files.
 * `--filter` would do so too, and write the address down in the repository.
 */
export const withoutContents = (url: string): Array<[string, string]> => [
  [`remote.${url}.promisor`, "true"],
  [`remote.${url}.partialclonefilter`, "blob:none"],
];

/**
 * Has git ask origin for contents that are missing, and bring all of what is
 * new with every later fetch: only contents origin had at the clone are ever
 * missing then, so the claim's repository has them wherever the session points
 * origin. The filter is one that leaves nothing out, and not none, as git
 * would write down that of its next download in its place.
 */
export async function askOriginForMissing(
  git: (args: string[]) => Promise<void>,
): Promise<void> {
  await git(["config", "remote.origin.promisor", "true"]);
  await git([
    ...["config", "remote.origin.partialclonefilter", "blob:limit=1024g"],
  ]);
}
