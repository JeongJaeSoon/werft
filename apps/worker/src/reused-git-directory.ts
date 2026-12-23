import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** As `git init --template=` leaves a repository a restore fills. */
const FRESH_CONFIG = `[core]
\trepositoryformatversion = 0
\tfilemode = true
\tbare = false
\tlogallrefupdates = true
`;

/** Read or written through by the steps below, so none may be a link. */
const OWN_DIRECTORIES = [
  "",
  "hooks",
  "info",
  "objects",
  "objects/info",
  "refs",
];
const OWN_FILES = ["config", "packed-refs"];

/** Entries a restore never makes, under which git reads other than what is here. */
const NEVER_RESTORED = [
  "commondir",
  "info/grafts",
  "modules",
  "objects/info/alternates",
  "objects/info/http-alternates",
  "refs/replace",
  "shallow",
];

export const PREVIOUS_CONFIG = "config.previous";

/** Removed: a restore makes none of them. */
const DROPPED = ["config.worktree", "hooks", "info/attributes"];

/**
 * Brings the `.git` a previous engine left to what a restore would have set
 * up, by file operations alone, before any git command reads it. The reason
 * it cannot, in which case the workspace is restored instead.
 */
export async function settleReusedGitDirectory(
  root: string,
): Promise<string | undefined> {
  const directory = join(root, ".git");
  const found = (path: string) =>
    lstat(join(directory, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });

  for (const path of OWN_DIRECTORIES) {
    const entry = await found(path);
    if (entry === undefined ? path === "" : !entry.isDirectory()) {
      return `.git/${path} is not a directory`;
    }
  }
  for (const path of OWN_FILES) {
    const entry = await found(path);
    if (entry !== undefined && !entry.isFile()) {
      return `.git/${path} is not a file`;
    }
  }
  for (const path of NEVER_RESTORED) {
    if ((await found(path)) !== undefined) return `.git/${path} is there`;
  }
  if ((await found("packed-refs")) !== undefined) {
    const packed = await readFile(join(directory, "packed-refs"), "utf8");
    if (packed.includes(" refs/replace/")) return "packed refs replace objects";
  }

  for (const path of DROPPED) {
    await rm(join(directory, path), { force: true, recursive: true });
  }
  // Kept aside for the upstreams it names, read as a file and then removed.
  const previous = join(directory, PREVIOUS_CONFIG);
  await rm(previous, { force: true, recursive: true });
  if ((await found("config")) !== undefined) {
    await rename(join(directory, "config"), previous);
  }
  // Renamed into place, so a config that is half written is never read.
  const next = join(directory, `config.${randomUUID()}`);
  await writeFile(next, FRESH_CONFIG, { flag: "wx" });
  await rename(next, join(directory, "config"));
  return undefined;
}
